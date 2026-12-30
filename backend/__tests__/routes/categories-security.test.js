const request = require('supertest');
const { query } = require('../../config/database');
const app = require('../../server');
const hierarchicalCategoriesService = require('../../services/hierarchicalCategories');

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
// never used anywhere real). Same dance as admin-security.test.js.
const ADMIN_TEST_TOTP_SECRET = 'JBSWY3DPEHPK3PXP';

// Every mutating category route that must be admin-only. Without the
// authenticateToken + requireAdmin middleware these all reach the handler
// for anonymous callers.
const MUTATING_ROUTES = [
  { method: 'post', path: '/api/categories/hierarchical' },
  { method: 'put', path: '/api/categories/hierarchical/00000000-0000-0000-0000-000000000001' },
  { method: 'delete', path: '/api/categories/hierarchical/00000000-0000-0000-0000-000000000001' },
  { method: 'post', path: '/api/categories/hierarchical/00000000-0000-0000-0000-000000000002/category/00000000-0000-0000-0000-000000000003' },
  { method: 'delete', path: '/api/categories/hierarchical/00000000-0000-0000-0000-000000000002/category/00000000-0000-0000-0000-000000000003' },
  { method: 'put', path: '/api/categories/hierarchical/00000000-0000-0000-0000-000000000002/categories' },
  { method: 'post', path: '/api/categories/hierarchical/migrate' },
  { method: 'post', path: '/api/categories' },
  { method: 'put', path: '/api/categories/00000000-0000-0000-0000-000000000001' },
  { method: 'delete', path: '/api/categories/00000000-0000-0000-0000-000000000001' },
];

describe('Category route security', () => {
  let adminToken;
  let userToken;
  let csrf; // { cookie, header } for the double-submit CSRF middleware

  beforeAll(async () => {
    await createTestUsers();
    adminToken = await getAuthToken(ADMIN_EMAIL, ADMIN_PASSWORD);
    userToken = await getAuthToken('user@test.com', USER_PASSWORD);
    csrf = await getCsrfTokens(adminToken);
  });

  afterAll(async () => {
    await cleanupTestUsers();
  });

  describe('Authentication gate', () => {
    test.each(MUTATING_ROUTES)(
      '$0 $1 rejects an unauthenticated caller with 401',
      async ({ method, path }) => {
        // The CSRF double-submit check runs before the route, so a valid
        // CSRF pair is supplied; the request must still fail on auth.
        const response = await request(app)
          [method](path)
          .set('Cookie', [csrf.cookie])
          .set('X-CSRF-Token', csrf.header)
          .send({ name: 'Should not be created' })
          .expect(401);

        expect(response.body).toHaveProperty('error');
      }
    );

    test.each(MUTATING_ROUTES)(
      '$0 $1 rejects a signed-in non-admin with 403',
      async ({ method, path }) => {
        const userCsrf = await getCsrfTokens(userToken);
        const response = await request(app)
          [method](path)
          .set('Cookie', [userToken, userCsrf.cookie])
          .set('X-CSRF-Token', userCsrf.header)
          .send({ name: 'Should not be created' })
          .expect(403);

        expect(response.body).toHaveProperty('error');
      }
    );
  });

  describe('Field allow-list', () => {
    test('create only passes allow-listed fields to the service', async () => {
      // Spy instead of writing: the point is which fields reach the
      // service, not the DB write itself.
      const spy = jest
        .spyOn(hierarchicalCategoriesService, 'createCategory')
        .mockResolvedValue({ id: 'spy-id', name: 'Candles' });

      const response = await request(app)
        .post('/api/categories/hierarchical')
        .set('Cookie', [adminToken, csrf.cookie])
        .set('X-CSRF-Token', csrf.header)
        .send({
          name: 'Candles',
          slug: 'candles',
          // Fields the endpoint must not accept:
          id: 'forged-id',
          is_active: false,
          created_at: '1999-01-01',
        })
        .expect(201);

      expect(response.body.category).toHaveProperty('id', 'spy-id');
      expect(spy).toHaveBeenCalledTimes(1);
      const passed = spy.mock.calls[0][0];
      expect(passed).toHaveProperty('name', 'Candles');
      expect(passed).toHaveProperty('slug', 'candles');
      expect(passed).not.toHaveProperty('id');
      expect(passed).not.toHaveProperty('is_active');
      expect(passed).not.toHaveProperty('created_at');
    });

    test('legacy create only passes allow-listed fields to the service', async () => {
      const productService = require('../../services/product');
      const spy = jest
        .spyOn(productService, 'createCategory')
        .mockResolvedValue({ id: 'spy-id', name: 'Wax' });

      await request(app)
        .post('/api/categories')
        .set('Cookie', [adminToken, csrf.cookie])
        .set('X-CSRF-Token', csrf.header)
        .send({ name: 'Wax', slug: 'wax', id: 'forged-id', is_admin: true })
        .expect(201);

      expect(spy).toHaveBeenCalledTimes(1);
      const passed = spy.mock.calls[0][0];
      expect(passed).toHaveProperty('name', 'Wax');
      expect(passed).not.toHaveProperty('id');
      expect(passed).not.toHaveProperty('is_admin');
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
