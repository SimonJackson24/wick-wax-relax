const request = require('supertest');
const crypto = require('crypto');
const { query } = require('../../config/database');
const app = require('../../server');
const orderService = require('../../services/order');

// Test fixture credentials come from backend/.env.test (loaded by
// jest.setup.js) — never hardcoded in source.
const OWNER_EMAIL = 'tracking-api-owner@test.com';
const INTRUDER_EMAIL = 'tracking-api-intruder@test.com';
const USER_PASSWORD = process.env.TEST_USER_PASSWORD;

if (!USER_PASSWORD) {
  throw new Error('TEST_USER_PASSWORD must be set (see backend/.env.test)');
}

const ORDER_EXTERNAL_ID = 'tracking-api-idor-regression-1';
const WEBHOOK_SECRET = 'test-royal-mail-webhook-secret';

describe('Tracking API security (routes/tracking.js)', () => {
  let ownerCookie;
  let intruderCookie;
  let intruderCsrf;
  let orderId;
  let trackingSpy;
  let prevWebhookSecret;

  beforeAll(async () => {
    prevWebhookSecret = process.env.ROYAL_MAIL_WEBHOOK_SECRET;
    process.env.ROYAL_MAIL_WEBHOOK_SECRET = WEBHOOK_SECRET;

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

    ownerCookie = await getAuthCookie(OWNER_EMAIL);
    intruderCookie = await getAuthCookie(INTRUDER_EMAIL);
    intruderCsrf = await getCsrfTokens(intruderCookie);

    // A history row so the owner's history request has something to return.
    await query(
      `INSERT INTO tracking_history
         (id, order_id, tracking_number, status, status_description, location, timestamp, carrier_data)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [crypto.randomUUID(), orderId, 'RM123456789GB', 'DELIVERED', 'Delivered', 'London', new Date().toISOString(), '{}']
    );
  });

  // Re-spy per test: jest config sets clearMocks/restoreMocks, so spies
  // created in beforeAll would be wiped before each test runs.
  beforeEach(() => {
    // Never hit the external Royal Mail API from a test.
    trackingSpy = jest.spyOn(orderService, 'getTrackingInfo').mockResolvedValue({ tracking: 'stub' });
  });

  afterAll(async () => {
    if (trackingSpy) trackingSpy.mockRestore();
    if (prevWebhookSecret === undefined) {
      delete process.env.ROYAL_MAIL_WEBHOOK_SECRET;
    } else {
      process.env.ROYAL_MAIL_WEBHOOK_SECRET = prevWebhookSecret;
    }
    await query('DELETE FROM tracking_history WHERE order_id = ?', [orderId]);
    await query('DELETE FROM orders WHERE external_id = ?', [ORDER_EXTERNAL_ID]);
    await query('DELETE FROM users WHERE email IN (?, ?)', [OWNER_EMAIL, INTRUDER_EMAIL]);
  });

  describe('GET /api/tracking/:orderId', () => {
    test('rejects an authenticated non-owner with 403 and never reads tracking data', async () => {
      // Regression: without the ownership check this returned 200 with the
      // victim's tracking data — any signed-in user could read any order's
      // tracking by changing the :orderId in the path.
      const response = await request(app)
        .get(`/api/tracking/${orderId}`)
        .set('Cookie', [intruderCookie])
        .expect(403);

      expect(response.body).toHaveProperty('error');
      expect(trackingSpy).not.toHaveBeenCalled();
    });

    test('allows the order owner', async () => {
      await request(app)
        .get(`/api/tracking/${orderId}`)
        .set('Cookie', [ownerCookie])
        .expect(200);

      expect(trackingSpy).toHaveBeenCalledWith(orderId);
    });

    test('returns 404 for an unknown order id', async () => {
      await request(app)
        .get('/api/tracking/00000000-0000-0000-0000-000000000000')
        .set('Cookie', [ownerCookie])
        .expect(404);
    });
  });

  describe('POST /api/tracking/:orderId/refresh', () => {
    test('rejects an authenticated non-owner with 403', async () => {
      // Regression: without the ownership check any signed-in user could
      // trigger a carrier API refresh for an arbitrary order id. The CSRF
      // token is supplied so the 403 comes from the IDOR guard, not from
      // the CSRF middleware.
      await request(app)
        .post(`/api/tracking/${orderId}/refresh`)
        .set('Cookie', [intruderCookie, intruderCsrf.cookie])
        .set('X-CSRF-Token', intruderCsrf.header)
        .expect(403);
    });
  });

  describe('GET /api/tracking/:orderId/history', () => {
    test('rejects an authenticated non-owner with 403', async () => {
      await request(app)
        .get(`/api/tracking/${orderId}/history`)
        .set('Cookie', [intruderCookie])
        .expect(403);
    });

    test('returns history to the owner without staff name columns', async () => {
      const response = await request(app)
        .get(`/api/tracking/${orderId}/history`)
        .set('Cookie', [ownerCookie])
        .expect(200);

      expect(response.body.history.length).toBeGreaterThan(0);
      for (const row of response.body.history) {
        expect(row).not.toHaveProperty('first_name');
        expect(row).not.toHaveProperty('last_name');
      }
    });
  });

  describe('POST /api/tracking/webhook/royal-mail', () => {
    function sign(body) {
      const raw = JSON.stringify(body);
      return {
        raw,
        signature: crypto.createHmac('sha256', WEBHOOK_SECRET).update(raw).digest('hex'),
      };
    }

    test('fails closed when the shared secret is not configured', async () => {
      delete process.env.ROYAL_MAIL_WEBHOOK_SECRET;
      try {
        const { raw, signature } = sign({ status: 'DELIVERED', orderId });
        await request(app)
          .post('/api/tracking/webhook/royal-mail')
          .set('Content-Type', 'application/json')
          .set('x-royal-mail-signature', signature)
          .send(raw)
          .expect(503);
      } finally {
        process.env.ROYAL_MAIL_WEBHOOK_SECRET = WEBHOOK_SECRET;
      }
    });

    test('rejects an unsigned payload with 401', async () => {
      // Regression: without signature verification anyone could post
      // tracking updates for any order.
      await request(app)
        .post('/api/tracking/webhook/royal-mail')
        .send({ status: 'DELIVERED', orderId })
        .expect(401);
    });

    test('rejects a payload with an invalid signature with 401', async () => {
      const { raw } = sign({ status: 'DELIVERED', orderId });
      await request(app)
        .post('/api/tracking/webhook/royal-mail')
        .set('Content-Type', 'application/json')
        .set('x-royal-mail-signature', 'deadbeef')
        .send(raw)
        .expect(401);
    });

    test('rejects a signed payload with a status outside the allowed enum', async () => {
      const { raw, signature } = sign({ status: 'HACKED', orderId });
      await request(app)
        .post('/api/tracking/webhook/royal-mail')
        .set('Content-Type', 'application/json')
        .set('x-royal-mail-signature', signature)
        .send(raw)
        .expect(400);
    });

    test('rejects a signed payload with a non-UUID orderId', async () => {
      const { raw, signature } = sign({ status: 'DELIVERED', orderId: 'not-a-uuid' });
      await request(app)
        .post('/api/tracking/webhook/royal-mail')
        .set('Content-Type', 'application/json')
        .set('x-royal-mail-signature', signature)
        .send(raw)
        .expect(400);
    });

    test('processes a valid signed payload for an unknown tracking number', async () => {
      const { raw, signature } = sign({ status: 'DELIVERED', trackingNumber: 'UNKNOWN-TRACKING-999' });
      const response = await request(app)
        .post('/api/tracking/webhook/royal-mail')
        .set('Content-Type', 'application/json')
        .set('x-royal-mail-signature', signature)
        .send(raw)
        .expect(200);

      expect(response.body.success).toBe(true);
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
