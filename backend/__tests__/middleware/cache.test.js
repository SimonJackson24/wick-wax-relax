/**
 * Security tests for the response cache middleware.
 *
 * The cache key must be scoped to the caller's identity: a response produced
 * for one authenticated user must never be served to a different user who
 * requests the same URL. These tests fail against the old URL-only default
 * key and the old `req.user?.id` key generators (the JWT payload carries
 * `userId`, so `id` was always undefined and every user collapsed onto the
 * shared 'anonymous' key).
 */

jest.mock('../../services/cacheService', () => ({
  get: jest.fn(),
  set: jest.fn(),
  del: jest.fn(),
  clearPattern: jest.fn()
}));

const express = require('express');
const request = require('supertest');
const cacheService = require('../../services/cacheService');
const { cacheMiddleware, cacheKeys } = require('../../middleware/cache');

describe('cache middleware identity scoping', () => {
  let app;

  beforeEach(() => {
    cacheService.get.mockReset().mockResolvedValue(null);
    cacheService.set.mockReset().mockResolvedValue(undefined);
    app = express();
    // Echo the authenticated identity so we can prove which user's data
    // comes back from a cache hit.
    app.get('/account/me', cacheMiddleware(), (req, res) => {
      res.json({ userId: req.user ? req.user.userId : null });
    });
  });

  const keysUsed = () => cacheService.get.mock.calls.map((call) => call[0]);

  it('does not use a URL-only default cache key', async () => {
    await request(app).get('/account/me').expect(200);
    expect(keysUsed()).not.toContain('api:/account/me');
  });

  it('scopes the default key to the authenticated user id', async () => {
    // Simulate authentication the way middleware/auth.js does: attach
    // req.user before the cache middleware runs.
    const authedApp = express();
    authedApp.get('/account/me', (req, res, next) => {
      if (req.headers['x-test-user']) {
        req.user = { userId: req.headers['x-test-user'], email: `${req.headers['x-test-user']}@example.com` };
      }
      next();
    }, cacheMiddleware(), (req, res) => {
      res.json({ userId: req.user ? req.user.userId : null });
    });

    await request(authedApp).get('/account/me').set('x-test-user', 'user-a').expect(200);
    await request(authedApp).get('/account/me').set('x-test-user', 'user-b').expect(200);

    const keys = keysUsed();
    expect(keys.some((k) => k.includes('user-a'))).toBe(true);
    expect(keys.some((k) => k.includes('user-b'))).toBe(true);
    // The two users must not share a key.
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('never serves user A\'s cached response to user B', async () => {
    // Only user A's key has a cached entry.
    cacheService.get.mockImplementation(async (key) => {
      if (key.includes('user-a')) return { userId: 'user-a' };
      return null;
    });

    const authedApp = express();
    authedApp.get('/account/me', (req, res, next) => {
      if (req.headers['x-test-user']) {
        req.user = { userId: req.headers['x-test-user'] };
      }
      next();
    }, cacheMiddleware(), (req, res) => {
      res.json({ userId: req.user ? req.user.userId : null });
    });

    const resA = await request(authedApp).get('/account/me').set('x-test-user', 'user-a').expect(200);
    const resB = await request(authedApp).get('/account/me').set('x-test-user', 'user-b').expect(200);

    expect(resA.body.userId).toBe('user-a');
    // User B must NOT receive user A's cached data.
    expect(resB.body.userId).toBe('user-b');
  });

  it('scopes anonymous requests separately from authenticated ones', async () => {
    await request(app).get('/account/me').expect(200);
    const keys = keysUsed();
    expect(keys.some((k) => k.includes('anon'))).toBe(true);
    expect(keys.some((k) => k.includes('user-'))).toBe(false);
  });

  it('includes the admin role scope in the default key', async () => {
    const adminApp = express();
    adminApp.get('/account/me', (req, res, next) => {
      req.user = { userId: 'admin-1', isAdmin: true };
      next();
    }, cacheMiddleware(), (req, res) => {
      res.json({ ok: true });
    });

    await request(adminApp).get('/account/me').expect(200);
    expect(keysUsed().some((k) => k.includes(':admin'))).toBe(true);
  });
});

describe('cacheKeys identity scoping', () => {
  it('userProfile key uses the JWT userId, not the nonexistent req.user.id', () => {
    const req = { user: { userId: 'u-123', email: 'u@example.com' } };
    const key = cacheKeys.userProfile(req);
    expect(key).toBe('user:u-123:profile');
    // Regression guard: the old code produced 'user:anonymous:profile' for
    // every authenticated user because it read req.user.id.
    expect(key).not.toBe('user:anonymous:profile');
  });

  it('orders key uses the JWT userId, not the nonexistent req.user.id', () => {
    const req = { user: { userId: 'u-123' }, query: { status: 'paid', page: 2, limit: 10 } };
    const key = cacheKeys.orders(req);
    expect(key).toContain('u-123');
    expect(key).not.toContain('anonymous');
  });

  it('two different users get different userProfile and orders keys', () => {
    const a = { user: { userId: 'a' }, query: {} };
    const b = { user: { userId: 'b' }, query: {} };
    expect(cacheKeys.userProfile(a)).not.toBe(cacheKeys.userProfile(b));
    expect(cacheKeys.orders(a)).not.toBe(cacheKeys.orders(b));
  });
});
