const request = require('supertest');
const { query } = require('../../config/database');
const app = require('../../server');
const orderService = require('../../services/order');

// Test fixture credentials come from backend/.env.test (loaded by
// jest.setup.js) — never hardcoded in source.
const OWNER_EMAIL = 'tracking-owner@test.com';
const INTRUDER_EMAIL = 'tracking-intruder@test.com';
const USER_PASSWORD = process.env.TEST_USER_PASSWORD;

if (!USER_PASSWORD) {
  throw new Error('TEST_USER_PASSWORD must be set (see backend/.env.test)');
}

const ORDER_EXTERNAL_ID = 'tracking-idor-regression-1';

describe('GET /api/orders/:id/tracking IDOR protection', () => {
  let ownerCookie;
  let intruderCookie;
  let orderId;
  let trackingSpy;

  beforeAll(async () => {
    const bcrypt = require('bcryptjs');
    const hash = bcrypt.hashSync(USER_PASSWORD, 12);
    await query(
      'INSERT INTO users (email, password_hash, first_name, last_name, is_admin) VALUES (?, ?, ?, ?, ?) ON CONFLICT (email) DO NOTHING',
      [OWNER_EMAIL, hash, 'Track', 'Owner', false]
    );
    await query(
      'INSERT INTO users (email, password_hash, first_name, last_name, is_admin) VALUES (?, ?, ?, ?, ?) ON CONFLICT (email) DO NOTHING',
      [INTRUDER_EMAIL, hash, 'Sneaky', 'Intruder', false]
    );

    ownerCookie = await getAuthCookie(OWNER_EMAIL);
    intruderCookie = await getAuthCookie(INTRUDER_EMAIL);

    // The test DB is initialised with the real migrations, which seed the
    // PWA channel. Orders require a channel_id FK.
    const channel = await query('SELECT id FROM channels WHERE name = ?', ['PWA']);
    const channelId = channel.rows[0].id;

    const owner = await query('SELECT id FROM users WHERE email = ?', [OWNER_EMAIL]);
    const inserted = await query(
      `INSERT INTO orders (channel_id, external_id, status, total, user_id)
       VALUES (?, ?, 'PENDING', 10.00, ?) RETURNING id`,
      [channelId, ORDER_EXTERNAL_ID, owner.rows[0].id]
    );
    orderId = inserted.rows[0].id;

    // Never hit the external Royal Mail API from a test.
    trackingSpy = jest.spyOn(orderService, 'getTrackingInfo').mockResolvedValue({ tracking: 'stub' });
  });

  afterAll(async () => {
    if (trackingSpy) trackingSpy.mockRestore();
    await query('DELETE FROM orders WHERE external_id = ?', [ORDER_EXTERNAL_ID]);
    await query('DELETE FROM users WHERE email IN (?, ?)', [OWNER_EMAIL, INTRUDER_EMAIL]);
  });

  test('rejects an authenticated non-owner with 403 and never reads tracking data', async () => {
    // Regression: without the ownership check this returned 200 with the
    // victim's tracking data — any signed-in user could read any order's
    // tracking by changing the :id in the path.
    const response = await request(app)
      .get(`/api/orders/${orderId}/tracking`)
      .set('Cookie', [intruderCookie])
      .expect(403);

    expect(response.body).toHaveProperty('error');
    expect(trackingSpy).not.toHaveBeenCalled();
  });

  test('allows the order owner', async () => {
    await request(app)
      .get(`/api/orders/${orderId}/tracking`)
      .set('Cookie', [ownerCookie])
      .expect(200);

    expect(trackingSpy).toHaveBeenCalledWith(orderId);
  });

  test('returns 404 for an unknown order id', async () => {
    await request(app)
      .get('/api/orders/00000000-0000-0000-0000-000000000000/tracking')
      .set('Cookie', [ownerCookie])
      .expect(404);
  });
});

async function getAuthCookie(email) {
  const login = await request(app)
    .post('/api/auth/login')
    .send({ email, password: USER_PASSWORD });

  const cookies = login.headers['set-cookie'];
  return cookies.find(cookie => cookie.includes('accessToken'));
}
