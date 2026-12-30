const request = require('supertest');
const { query } = require('../../config/database');
const app = require('../../server');
const revolutService = require('../../services/revolut');

// Test fixture credentials come from backend/.env.test (loaded by
// jest.setup.js) — never hardcoded in source.
const ADMIN_EMAIL = 'admin@test.com';
const ADMIN_PASSWORD = process.env.TEST_ADMIN_PASSWORD;
const USER_PASSWORD = process.env.TEST_USER_PASSWORD;

if (!ADMIN_PASSWORD || !USER_PASSWORD) {
  throw new Error(
    'TEST_ADMIN_PASSWORD / TEST_USER_PASSWORD must be set (see backend/.env.test)'
  );
}

// Valid base32 TOTP secret for the admin test fixture (classic test vector,
// never used anywhere real). Same dance as security.test.js: admin login
// always goes through the MFA challenge.
const ADMIN_TEST_TOTP_SECRET = 'JBSWY3DPEHPK3PXP';

describe('Admin security regressions', () => {
  let adminToken;
  let csrf; // { cookie, header } for the double-submit CSRF middleware

  beforeAll(async () => {
    await createTestUsers();
    adminToken = await getAuthToken(ADMIN_EMAIL, ADMIN_PASSWORD);
    csrf = await getCsrfTokens(adminToken);
  });

  afterAll(async () => {
    await cleanupTestUsers();
  });

  describe('Webhook replay signature gate', () => {
    test('refuses to replay a delivery whose signature failed verification', async () => {
      // A delivery stored after a failed signature check: routes/webhooks.js
      // records every inbound webhook BEFORE verification, then marks it
      // signature_valid = false / REJECTED. Its payload is untrusted.
      const inserted = await query(
        `INSERT INTO webhook_deliveries (source, event_type, payload, status, signature_valid, error)
         VALUES ($1, $2, $3::jsonb, $4, $5, $6) RETURNING id`,
        ['revolut', 'payment_intent.succeeded', JSON.stringify({ type: 'payment_intent.succeeded', forged: true }), 'REJECTED', false, 'Invalid signature']
      );
      const deliveryId = inserted.rows[0].id;

      // If the route ever reaches the dispatcher, this spy records it.
      const spy = jest.spyOn(revolutService, 'handleWebhookEvent').mockResolvedValue();

      try {
        const response = await request(app)
          .post(`/api/admin/webhooks/${deliveryId}/replay`)
          .set('Cookie', [adminToken, csrf.cookie])
          .set('X-CSRF-Token', csrf.header)
          .expect(400);

        expect(response.body).toHaveProperty('error');
        // The unverified payload must never be executed as business logic...
        expect(spy).not.toHaveBeenCalled();
        // ...and no replay audit row may be written claiming it was processed.
        const replayRows = await query(
          'SELECT id FROM webhook_deliveries WHERE event_type = $1',
          [`payment_intent.succeeded (replay of ${deliveryId})`]
        );
        expect(replayRows.rows).toHaveLength(0);
      } finally {
        await query('DELETE FROM webhook_deliveries WHERE id = $1', [deliveryId]);
      }
    });

    test('still replays a delivery whose signature was verified', async () => {
      // Positive control: the gate must not break the working path. An
      // unhandled event type keeps the dispatcher side-effect free.
      const inserted = await query(
        `INSERT INTO webhook_deliveries (source, event_type, payload, status, signature_valid)
         VALUES ($1, $2, $3::jsonb, $4, $5) RETURNING id`,
        ['revolut', 'test.unhandled.event', JSON.stringify({ type: 'test.unhandled.event' }), 'PROCESSED', true]
      );
      const deliveryId = inserted.rows[0].id;

      const spy = jest.spyOn(revolutService, 'handleWebhookEvent').mockResolvedValue();

      try {
        const response = await request(app)
          .post(`/api/admin/webhooks/${deliveryId}/replay`)
          .set('Cookie', [adminToken, csrf.cookie])
          .set('X-CSRF-Token', csrf.header)
          .expect(200);

        expect(response.body).toHaveProperty('success', true);
        expect(response.body).toHaveProperty('replayed', deliveryId);
        expect(spy).toHaveBeenCalledWith('test.unhandled.event', { type: 'test.unhandled.event' });

        // The replay audit row carries the original verification result.
        const replayRows = await query(
          'SELECT signature_valid FROM webhook_deliveries WHERE event_type = $1',
          [`test.unhandled.event (replay of ${deliveryId})`]
        );
        expect(replayRows.rows).toHaveLength(1);
        expect(replayRows.rows[0].signature_valid).toBe(true);
      } finally {
        await query(
          'DELETE FROM webhook_deliveries WHERE event_type LIKE $1 OR id = $2',
          [`% (replay of ${deliveryId})`, deliveryId]
        );
      }
    });
  });

  describe('User update input validation', () => {
    let targetUserId;

    beforeAll(async () => {
      const result = await query(
        'INSERT INTO users (email, password_hash, first_name, last_name, is_admin) VALUES (?, ?, ?, ?, ?) RETURNING id',
        ['patch-target@test.com', 'hashedpass', 'Patch', 'Target', false]
      );
      targetUserId = result.rows[0].id;
    });

    afterAll(async () => {
      await query('DELETE FROM users WHERE email = ?', ['patch-target@test.com']);
    });

    test('rejects a non-string name with 400, not a 500', async () => {
      // Without the validator, name.split(...) throws a TypeError on a
      // non-string and the route answers 500.
      const response = await request(app)
        .patch(`/api/admin/users/${targetUserId}`)
        .set('Cookie', [adminToken, csrf.cookie])
        .set('X-CSRF-Token', csrf.header)
        .send({ name: { toString: 'not a string' }, isAdmin: false })
        .expect(400);

      expect(response.body).toHaveProperty('errors');
    });

    test('rejects a non-boolean isAdmin with 400', async () => {
      // Without the validator, any truthy/falsy value is written straight
      // into the is_admin column.
      const response = await request(app)
        .patch(`/api/admin/users/${targetUserId}`)
        .set('Cookie', [adminToken, csrf.cookie])
        .set('X-CSRF-Token', csrf.header)
        .send({ name: 'Patch Target', isAdmin: 'yes' })
        .expect(400);

      expect(response.body).toHaveProperty('errors');

      // And nothing was written.
      const unchanged = await query('SELECT is_admin FROM users WHERE id = ?', [targetUserId]);
      expect(unchanged.rows[0].is_admin).toBe(false);
    });
  });
});

async function createTestUsers() {
  try {
    const bcrypt = require('bcryptjs');
    const adminPassword = bcrypt.hashSync(ADMIN_PASSWORD, 12);
    await query(
      `INSERT INTO users (email, password_hash, first_name, last_name, is_admin, mfa_secret, mfa_enabled)
       VALUES (?, ?, ?, ?, ?, ?, TRUE)
       ON CONFLICT (email) DO NOTHING`,
      [ADMIN_EMAIL, adminPassword, 'Admin', 'User', true, ADMIN_TEST_TOTP_SECRET]
    );
    await query(
      'UPDATE users SET mfa_secret = ?, mfa_enabled = TRUE WHERE email = ?',
      [ADMIN_TEST_TOTP_SECRET, ADMIN_EMAIL]
    );

    const userPassword = bcrypt.hashSync(USER_PASSWORD, 12);
    await query(
      'INSERT INTO users (email, password_hash, first_name, last_name, is_admin) VALUES (?, ?, ?, ?, ?) ON CONFLICT (email) DO NOTHING',
      ['user@test.com', userPassword, 'Regular', 'User', false]
    );
  } catch (error) {
    console.error('Error creating test users:', error);
  }
}

async function cleanupTestUsers() {
  try {
    await query('DELETE FROM users WHERE email IN (?, ?)', [ADMIN_EMAIL, 'user@test.com']);
  } catch (error) {
    console.error('Error cleaning up test users:', error);
  }
}

async function getAuthToken(email, password) {
  const login = await request(app)
    .post('/api/auth/login')
    .send({ email, password });

  if (login.body.requiresMfa) {
    const { authenticator } = require('otplib');
    const code = authenticator.generate(ADMIN_TEST_TOTP_SECRET);
    const verify = await request(app)
      .post('/api/auth/mfa/verify')
      .send({ mfaToken: login.body.mfaToken, code });

    const verifyCookies = verify.headers['set-cookie'] || [];
    return verifyCookies.find(cookie => cookie.includes('accessToken'));
  }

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
