const request = require('supertest');
const { query } = require('../../config/database');
const app = require('../../server');
const pushService = require('../../services/pushService');

// Test fixture credentials come from backend/.env.test (loaded by
// jest.setup.js) — never hardcoded in source.
const OWNER_EMAIL = 'push-owner@test.com';
const INTRUDER_EMAIL = 'push-intruder@test.com';
const USER_PASSWORD = process.env.TEST_USER_PASSWORD;

if (!USER_PASSWORD) {
  throw new Error('TEST_USER_PASSWORD must be set (see backend/.env.test)');
}

const ORDER_EXTERNAL_ID = 'push-security-order-1';

describe('Push notification route security', () => {
  let ownerCookie;
  let intruderCookie;
  let ownerCsrf;
  let intruderCsrf;
  let orderId;
  let ownerUserId;
  let intruderUserId;
  let orderStatusSpy;
  let productSpy;

  beforeAll(async () => {
    const bcrypt = require('bcryptjs');
    const hash = bcrypt.hashSync(USER_PASSWORD, 12);
    await query(
      'INSERT INTO users (email, password_hash, first_name, last_name, is_admin) VALUES (?, ?, ?, ?, ?) ON CONFLICT (email) DO NOTHING',
      [OWNER_EMAIL, hash, 'Push', 'Owner', false]
    );
    await query(
      'INSERT INTO users (email, password_hash, first_name, last_name, is_admin) VALUES (?, ?, ?, ?, ?) ON CONFLICT (email) DO NOTHING',
      [INTRUDER_EMAIL, hash, 'Push', 'Intruder', false]
    );

    ownerCookie = await getAuthCookie(OWNER_EMAIL);
    intruderCookie = await getAuthCookie(INTRUDER_EMAIL);
    ownerCsrf = await getCsrfTokens(ownerCookie);
    intruderCsrf = await getCsrfTokens(intruderCookie);

    const owner = await query('SELECT id FROM users WHERE email = ?', [OWNER_EMAIL]);
    const intruder = await query('SELECT id FROM users WHERE email = ?', [INTRUDER_EMAIL]);
    ownerUserId = owner.rows[0].id;
    intruderUserId = intruder.rows[0].id;

    // The test DB is initialised with the real migrations, which seed the
    // PWA channel. Orders require a channel_id FK.
    const channel = await query('SELECT id FROM channels WHERE name = ?', ['PWA']);
    const channelId = channel.rows[0].id;

    const inserted = await query(
      `INSERT INTO orders (channel_id, external_id, status, total, user_id)
       VALUES (?, ?, 'PENDING', 10.00, ?) RETURNING id`,
      [channelId, ORDER_EXTERNAL_ID, ownerUserId]
    );
    orderId = inserted.rows[0].id;
  });

  afterAll(async () => {
    await query('DELETE FROM orders WHERE external_id = ?', [ORDER_EXTERNAL_ID]);
    await query('DELETE FROM users WHERE email IN (?, ?)', [OWNER_EMAIL, INTRUDER_EMAIL]);
  });

  // Re-spy per test: jest config sets clearMocks/restoreMocks, so spies
  // created in beforeAll would be wiped before each test runs.
  beforeEach(() => {
    orderStatusSpy = jest
      .spyOn(pushService, 'sendOrderStatusUpdate')
      .mockResolvedValue();
    productSpy = jest
      .spyOn(pushService, 'sendProductAvailableNotification')
      .mockResolvedValue();
  });

  describe('POST /api/push/order-status', () => {
    test('rejects an unauthenticated caller with 401 and sends nothing', async () => {
      // Regression: this route had no authenticateToken, so any anonymous
      // caller could trigger an order-status push for an arbitrary
      // userId/orderId taken straight from the request body.
      const anonymousCsrf = await getCsrfTokens(null);
      const response = await request(app)
        .post('/api/push/order-status')
        .set('Cookie', [anonymousCsrf.cookie])
        .set('X-CSRF-Token', anonymousCsrf.header)
        .send({ userId: intruderUserId, orderId, status: 'SHIPPED' })
        .expect(401);

      expect(response.body).toHaveProperty('error');
      expect(orderStatusSpy).not.toHaveBeenCalled();
    });

    test('rejects an authenticated non-owner with 403 and sends nothing', async () => {
      // The intruder is signed in but does not own the order, and the
      // forged body.userId must not redirect the notification.
      const response = await request(app)
        .post('/api/push/order-status')
        .set('Cookie', [intruderCookie, intruderCsrf.cookie])
        .set('X-CSRF-Token', intruderCsrf.header)
        .send({ userId: ownerUserId, orderId, status: 'SHIPPED' })
        .expect(403);

      expect(response.body).toHaveProperty('error');
      expect(orderStatusSpy).not.toHaveBeenCalled();
    });

    test('lets the order owner trigger the push, ignoring body.userId', async () => {
      // The target user must come from the authenticated session, never
      // from the body: the forged userId here names the intruder.
      await request(app)
        .post('/api/push/order-status')
        .set('Cookie', [ownerCookie, ownerCsrf.cookie])
        .set('X-CSRF-Token', ownerCsrf.header)
        .send({ userId: intruderUserId, orderId, status: 'SHIPPED' })
        .expect(200);

      expect(orderStatusSpy).toHaveBeenCalledWith(ownerUserId, orderId, 'SHIPPED');
    });
  });

  describe('POST /api/push/product-available', () => {
    test('rejects an unauthenticated caller with 401 and sends nothing', async () => {
      // Regression: this route was unauthenticated and trusted body.userId,
      // letting anyone target arbitrary accounts with a notification.
      const anonymousCsrf = await getCsrfTokens(null);
      const response = await request(app)
        .post('/api/push/product-available')
        .set('Cookie', [anonymousCsrf.cookie])
        .set('X-CSRF-Token', anonymousCsrf.header)
        .send({ userId: intruderUserId, productName: 'Soy Candle' })
        .expect(401);

      expect(response.body).toHaveProperty('error');
      expect(productSpy).not.toHaveBeenCalled();
    });

    test('sends only to the authenticated caller, ignoring body.userId', async () => {
      await request(app)
        .post('/api/push/product-available')
        .set('Cookie', [ownerCookie, ownerCsrf.cookie])
        .set('X-CSRF-Token', ownerCsrf.header)
        .send({ userId: intruderUserId, productName: 'Soy Candle' })
        .expect(200);

      expect(productSpy).toHaveBeenCalledWith(ownerUserId, 'Soy Candle');
    });
  });
});

async function getAuthCookie(email) {
  const login = await request(app)
    .post('/api/auth/login')
    .send({ email, password: USER_PASSWORD });

  const cookies = login.headers['set-cookie'];
  return cookies.find(cookie => cookie.includes('accessToken'));
}

async function getCsrfTokens(authCookie) {
  const response = await request(app)
    .get('/api/products')
    .set('Cookie', authCookie ? [authCookie] : []);

  const cookie = (response.headers['set-cookie'] || [])
    .find(c => c.includes('csrfToken'));
  const header = decodeURIComponent(cookie.split('csrfToken=')[1].split(';')[0]);
  return { cookie, header };
}
