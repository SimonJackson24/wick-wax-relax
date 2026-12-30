const request = require('supertest');
const { query } = require('../../config/database');
const app = require('../../server');
const searchService = require('../../services/searchService');

// Test fixture credentials come from backend/.env.test (loaded by
// jest.setup.js) — never hardcoded in source.
const USER_EMAIL = 'search-analytics@test.com';
const USER_PASSWORD = process.env.TEST_USER_PASSWORD;

if (!USER_PASSWORD) {
  throw new Error('TEST_USER_PASSWORD must be set (see backend/.env.test)');
}

describe('Search analytics log attribution security', () => {
  let userCookie;
  let userCsrf;
  let userId;
  let logSpy;

  beforeAll(async () => {
    const bcrypt = require('bcryptjs');
    const hash = bcrypt.hashSync(USER_PASSWORD, 12);
    await query(
      'INSERT INTO users (email, password_hash, first_name, last_name, is_admin) VALUES (?, ?, ?, ?, ?) ON CONFLICT (email) DO NOTHING',
      [USER_EMAIL, hash, 'Search', 'Analytics', false]
    );

    userCookie = await getAuthCookie(USER_EMAIL);
    userCsrf = await getCsrfTokens(userCookie);

    const user = await query('SELECT id FROM users WHERE email = ?', [USER_EMAIL]);
    userId = user.rows[0].id;
  });

  afterAll(async () => {
    await query('DELETE FROM users WHERE email = ?', [USER_EMAIL]);
  });

  // Re-spy per test: jest config sets clearMocks/restoreMocks, so spies
  // created in beforeAll would be wiped before each test runs.
  beforeEach(() => {
    logSpy = jest
      .spyOn(searchService, 'logSearch')
      .mockResolvedValue();
  });

  test('anonymous caller cannot attribute the log to an arbitrary userId', async () => {
    // Regression: this route read userId straight from the request body,
    // so any unauthenticated caller could write search logs attributed to
    // an arbitrary user. The logged userId must come from the session.
    const anonymousCsrf = await getCsrfTokens(null);
    await request(app)
      .post('/api/search/analytics/log')
      .set('Cookie', [anonymousCsrf.cookie])
      .set('X-CSRF-Token', anonymousCsrf.header)
      .send({ query: 'wax melts', resultsCount: 5, userId })
      .expect(200);

    expect(logSpy).toHaveBeenCalledTimes(1);
    const [searchTerm, resultsCount, filters, loggedUserId] = logSpy.mock.calls[0];
    expect(searchTerm).toBe('wax melts');
    expect(resultsCount).toBe(5);
    expect(filters).toEqual({});
    expect(loggedUserId).toBeUndefined();
  });

  test('signed-in caller is attributed to their own session, ignoring body.userId', async () => {
    // The forged body.userId names a UUID that is not the caller's; the
    // log must be attributed to the authenticated user instead.
    await request(app)
      .post('/api/search/analytics/log')
      .set('Cookie', [userCookie, userCsrf.cookie])
      .set('X-CSRF-Token', userCsrf.header)
      .send({
        query: 'soy candle',
        resultsCount: 3,
        userId: '00000000-0000-0000-0000-000000000000'
      })
      .expect(200);

    expect(logSpy).toHaveBeenCalledTimes(1);
    const loggedUserId = logSpy.mock.calls[0][3];
    expect(loggedUserId).toBe(userId);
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
