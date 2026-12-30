import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

// The backend deps (ioredis, winston) are not needed for this test and may
// not be installed in every checkout, so stub the two modules
// idempotency.js requires BEFORE loading it. idempotency.js destructures
// them at load time, so the stubs must be in the require cache first.
function stubModule(relativePath, exports) {
  const full = require.resolve(relativePath);
  require.cache[full] = { id: full, filename: full, loaded: true, exports, children: [], paths: [] };
}

const store = new Map();
const fakeRedis = {
  set: async (key, value, ...args) => {
    if (args.includes('NX') && store.has(key)) return null;
    store.set(key, value);
    return 'OK';
  },
  get: async (key) => (store.has(key) ? store.get(key) : null),
};

stubModule('../backend/config/redis.js', { getRedis: () => fakeRedis, isReady: () => true });
stubModule('../backend/services/logger.js', {
  logger: { error: () => {}, warn: () => {}, info: () => {}, debug: () => {} },
});

const { idempotency, fingerprint } = require('../backend/middleware/idempotency.js');

function makeReq(overrides = {}) {
  return {
    headers: {},
    body: undefined,
    method: 'POST',
    path: '/revolut',
    baseUrl: '/api/webhooks',
    originalUrl: '/api/webhooks/revolut',
    ...overrides,
  };
}

function makeRes() {
  return {
    statusCode: 200,
    headers: {},
    body: undefined,
    setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

// Run one request through the middleware; if it passes through, simulate the
// route handler responding, then let the best-effort cache write settle.
async function runRequest(mw, req) {
  const res = makeRes();
  let nextCalled = false;
  await mw(req, res, () => { nextCalled = true; });
  if (nextCalled) {
    res.status(200).json({ received: true });
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  return { res, nextCalled };
}

test('a genuine retry with the same body is replayed from cache', async () => {
  store.clear();
  const mw = idempotency({ scope: 'revolut' });
  const body = Buffer.from(JSON.stringify({ type: 'payment', data: {} }));

  const first = await runRequest(mw, makeReq({ body }));
  assert.equal(first.nextCalled, true);

  const retry = await runRequest(mw, makeReq({ body }));
  assert.equal(retry.nextCalled, false, 'retry must be short-circuited');
  assert.equal(retry.res.headers['X-Idempotent-Replay'], 'true');
  assert.deepEqual(retry.res.body, { received: true });
});

test('supplying another caller\'s idempotency key does not serve their cached response', async () => {
  store.clear();
  const mw = idempotency({ scope: 'revolut' });

  // Caller A: provider event id in the body, no header.
  const a = await runRequest(mw, makeReq({ body: { event_id: 'evt-1', amount: 100 } }));
  assert.equal(a.nextCalled, true);

  // Attacker B: replays A's event id via the header but with a different body.
  const b = await runRequest(mw, makeReq({
    headers: { 'x-idempotency-key': 'evt-1' },
    body: { event_id: 'evt-1', amount: 999999 },
  }));
  assert.equal(b.nextCalled, true, 'attacker must not be short-circuited into A\'s cache');
  assert.equal(b.res.headers['X-Idempotent-Replay'], undefined);
});

test('the cache key is bound to the authenticated user', async () => {
  store.clear();
  const mw = idempotency({ scope: 'webhook' });
  const req = (user) => {
    const r = makeReq({ headers: { 'x-idempotency-key': 'shared-key' }, body: { id: 'x' } });
    if (user) r.user = { userId: user };
    return r;
  };

  const alice = await runRequest(mw, req('alice'));
  assert.equal(alice.nextCalled, true);

  // Same key and body, different authenticated user — must NOT be replayed.
  const bob = await runRequest(mw, req('bob'));
  assert.equal(bob.nextCalled, true, 'different user must not hit another user\'s cache entry');
  assert.equal(bob.res.headers['X-Idempotent-Replay'], undefined);

  // Sanity: alice's own retry IS replayed.
  const aliceRetry = await runRequest(mw, req('alice'));
  assert.equal(aliceRetry.nextCalled, false);
  assert.equal(aliceRetry.res.headers['X-Idempotent-Replay'], 'true');
});

test('the cache key is bound to the HTTP method and route', async () => {
  store.clear();
  const mw = idempotency({ scope: 'webhook' });
  const req = (overrides) => makeReq({ headers: { 'x-idempotency-key': 'shared-key' }, body: { id: 'x' }, ...overrides });

  const post = await runRequest(mw, req({ method: 'POST', path: '/a', baseUrl: '/api', originalUrl: '/api/a' }));
  assert.equal(post.nextCalled, true);

  // Same key + body on a different route — must NOT be replayed.
  const otherRoute = await runRequest(mw, req({ method: 'POST', path: '/b', baseUrl: '/api', originalUrl: '/api/b' }));
  assert.equal(otherRoute.nextCalled, true, 'different route must not hit another route\'s cache entry');

  // Same key + body on a different method — must NOT be replayed.
  const otherMethod = await runRequest(mw, req({ method: 'GET', path: '/a', baseUrl: '/api', originalUrl: '/api/a' }));
  assert.equal(otherMethod.nextCalled, true, 'different method must not hit another method\'s cache entry');
});

test('fingerprint mixes in the body digest, not just the client-supplied id', () => {
  const base = { headers: { 'x-idempotency-key': 'k' }, body: { event_id: 'e', n: 1 } };
  const other = { headers: { 'x-idempotency-key': 'k' }, body: { event_id: 'e', n: 2 } };
  assert.notEqual(fingerprint(base), fingerprint(other));
  // Identical requests still fingerprint identically (dedupe must work).
  assert.equal(
    fingerprint({ headers: {}, body: { event_id: 'e' } }),
    fingerprint({ headers: {}, body: { event_id: 'e' } })
  );
});
