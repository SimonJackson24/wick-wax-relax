const request = require('supertest');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { query } = require('../../config/database');
const app = require('../../server');

// Regression tests for two security holes in backend/routes/auth.js:
//
// 1. The login rate limiter used to key its buckets on the raw,
//    attacker-supplied `email` body field (read before validation runs), so
//    an attacker could send a different email on every request and get a
//    fresh 5-attempt allowance each time — unlimited password guessing
//    against any account from a single IP. The limiter must key on the
//    client IP alone.
//
// 2. POST /refresh used to sign the new access token with
//    `mfaCompleted: true` unconditionally, so any holder of a valid refresh
//    token — including a session that never passed TOTP — received a token
//    asserting completed MFA and full admin privileges. The claim must be
//    derived from the presented refresh token's claim and the user's
//    mfa_enabled flag.

const TEST_EMAIL = 'refresh-mfa-test@example.com';
const TEST_PASSWORD = 'TestPassword123!';

// Mirrors hashToken() in routes/auth.js so the test can plant a refresh
// token the rotation query will accept.
function hashToken(token) {
  const secret = process.env.TOKEN_HASH_SECRET || process.env.JWT_REFRESH_SECRET;
  return crypto.createHmac('sha256', secret).update(token).digest('hex');
}

function getCookieValue(setCookieHeaders, name) {
  const cookie = (setCookieHeaders || []).find((c) => c.startsWith(`${name}=`));
  if (!cookie) return undefined;
  return cookie.split(';')[0].slice(name.length + 1);
}

describe('auth.js security regressions', () => {
  describe('login rate limiter is keyed on IP, not the raw email body', () => {
    it('blocks the 6th attempt from one IP even when every request uses a different email', async () => {
      // Five failed logins with distinct emails exhaust the 5-per-window
      // budget for this IP.
      for (let i = 0; i < 5; i += 1) {
        const response = await request(app)
          .post('/api/auth/login')
          .send({ email: `attacker${i}@example.com`, password: 'WrongPassword123!' });
        expect(response.status).toBe(401);
      }

      // The 6th attempt must be blocked regardless of the email value.
      // Without the fix the limiter keyed on req.body.email, so this fresh
      // email got a fresh bucket and the request reached the handler (401).
      const blocked = await request(app)
        .post('/api/auth/login')
        .send({ email: 'attacker5@example.com', password: 'WrongPassword123!' })
        .expect(429);

      expect(blocked.body.error).toContain('Too many authentication attempts');
    });
  });

  describe('POST /refresh derives mfaCompleted instead of asserting it', () => {
    beforeEach(async () => {
      await query('DELETE FROM users WHERE email = ?', [TEST_EMAIL]);
    });

    afterAll(async () => {
      await query('DELETE FROM users WHERE email = ?', [TEST_EMAIL]);
    });

    // Creates the user, then plants a refresh token (with the given payload)
    // as the user's currently-stored token, exactly as login/mfa-verify do.
    async function plantRefreshToken(payload, { isAdmin, mfaEnabled }) {
      const bcrypt = require('bcryptjs');
      const passwordHash = bcrypt.hashSync(TEST_PASSWORD, 12);
      await query(
        `INSERT INTO users (email, password_hash, first_name, last_name, is_admin, mfa_enabled)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (email) DO NOTHING`,
        [TEST_EMAIL, passwordHash, 'Mfa', 'Test', isAdmin, mfaEnabled]
      );
      await query('UPDATE users SET is_admin = ?, mfa_enabled = ? WHERE email = ?', [isAdmin, mfaEnabled, TEST_EMAIL]);

      const { rows } = await query('SELECT id FROM users WHERE email = ?', [TEST_EMAIL]);
      const userId = rows[0].id;

      const refreshToken = jwt.sign(
        { ...payload, userId, email: TEST_EMAIL },
        process.env.JWT_REFRESH_SECRET,
        { expiresIn: '7d', algorithm: 'HS256' }
      );
      await query('UPDATE users SET refresh_token = ? WHERE email = ?', [hashToken(refreshToken), TEST_EMAIL]);
      return refreshToken;
    }

    async function refreshAndGetAccessToken(refreshToken) {
      const response = await request(app)
        .post('/api/auth/refresh')
        .set('Cookie', [`refreshToken=${refreshToken}`])
        .expect(200);

      const accessToken = getCookieValue(response.headers['set-cookie'], 'accessToken');
      expect(accessToken).toBeDefined();
      return jwt.verify(accessToken, process.env.JWT_SECRET, { algorithms: ['HS256'] });
    }

    it('does not grant mfaCompleted to an MFA-enabled user whose refresh token never proved TOTP', async () => {
      // Admin account with MFA enabled, holding a refresh token that carries
      // no mfaCompleted claim — e.g. issued before MFA enforcement existed,
      // or by a session that never passed TOTP.
      const refreshToken = await plantRefreshToken(
        { generation: Date.now() },
        { isAdmin: true, mfaEnabled: true }
      );

      const decoded = await refreshAndGetAccessToken(refreshToken);

      expect(decoded.isAdmin).toBe(true);
      // Without the fix this was hardcoded true — full admin privileges
      // without ever proving a TOTP code.
      expect(decoded.mfaCompleted).toBe(false);
    });

    it('still grants mfaCompleted when the refresh token carries the claim (admin re-MFA flow)', async () => {
      // Keeps today's working behaviour: a session that DID pass TOTP holds a
      // refresh token with the claim, and refreshing must not force it to
      // re-enter TOTP every 15 minutes.
      const refreshToken = await plantRefreshToken(
        { mfaCompleted: true },
        { isAdmin: true, mfaEnabled: true }
      );

      const decoded = await refreshAndGetAccessToken(refreshToken);

      expect(decoded.isAdmin).toBe(true);
      expect(decoded.mfaCompleted).toBe(true);
    });

    it('still grants mfaCompleted to a non-MFA user (non-admin login flow)', async () => {
      // Non-admins never had to do MFA; their refresh token carries no claim
      // and mfa_enabled is false, so mfaCompleted must stay true.
      const refreshToken = await plantRefreshToken(
        { generation: Date.now() },
        { isAdmin: false, mfaEnabled: false }
      );

      const decoded = await refreshAndGetAccessToken(refreshToken);

      expect(decoded.isAdmin).toBe(false);
      expect(decoded.mfaCompleted).toBe(true);
    });
  });
});
