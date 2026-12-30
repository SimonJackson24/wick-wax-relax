import test from 'node:test';
import assert from 'node:assert/strict';
import Module from 'node:module';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

// Regression: POST /api/search/analytics/log used to read userId straight
// from the request body, so any unauthenticated caller could write search
// logs attributed to an arbitrary user. The handler must derive userId from
// the authenticated session (req.user, attached by optionalAuth) instead.
//
// express / express-validator / the service / the auth middleware are not
// installed or needed here, so they are stubbed BEFORE the route file is
// loaded. The stubbed optionalAuth mimics the real one: it attaches
// req.user from a valid bearer token and never blocks the request.

const logCalls = [];

const fakeSearchService = {
  logSearch: async (searchTerm, resultsCount, filters, userId, sessionId) => {
    logCalls.push({ searchTerm, resultsCount, filters, userId, sessionId });
  },
};

const fakeAuth = {
  authenticateToken: (req, res, next) => next(),
  optionalAuth: (req, res, next) => {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];
    if (token) req.user = { userId: token };
    next();
  },
  requireAdmin: (req, res, next) => next(),
};

// Capture the handlers registered on the router so the test can invoke the
// /analytics/log handler directly.
const registered = [];
function register(method, path, args) {
  const handler = args[args.length - 1];
  registered.push({ method, path, handler });
}

const fakeRouter = {
  get: (path, ...args) => register('GET', path, args),
  post: (path, ...args) => register('POST', path, args),
};

const fakeExpress = () => ({});
fakeExpress.Router = () => fakeRouter;

// Chainable no-op validator: every call returns the same proxy, so any
// .optional().trim().isLength(...) chain works.
const chain = new Proxy(function () {}, {
  get: (_target, prop) => {
    if (prop === Symbol.toPrimitive) return () => '';
    return chain;
  },
  apply: () => chain,
});

const fakeValidator = {
  body: () => chain,
  param: () => chain,
  query: () => chain,
  validationResult: () => ({ isEmpty: () => true, array: () => [] }),
};

const stubs = {
  express: fakeExpress,
  'express-validator': fakeValidator,
  '../services/searchService': fakeSearchService,
  '../middleware/auth': fakeAuth,
};

const originalLoad = Module._load;
Module._load = function (request, ...rest) {
  if (Object.prototype.hasOwnProperty.call(stubs, request)) return stubs[request];
  return originalLoad.call(this, request, ...rest);
};

require('../backend/routes/search.js');
Module._load = originalLoad;

const logRoute = registered.find((r) => r.method === 'POST' && r.path === '/analytics/log');
assert.ok(logRoute, 'POST /analytics/log route must be registered');

function makeReq(overrides = {}) {
  return {
    headers: {},
    body: {},
    ...overrides,
  };
}

function makeRes() {
  return {
    statusCode: 200,
    body: undefined,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

// Run the route through its middleware chain (optionalAuth first, then the
// handler), the way express would.
async function runLogRequest(req) {
  const res = makeRes();
  let nextCalled = false;
  await fakeAuth.optionalAuth(req, res, () => { nextCalled = true; });
  assert.equal(nextCalled, true, 'optionalAuth must never block the request');
  await logRoute.handler(req, res, () => {});
  return res;
}

test('anonymous caller cannot attribute the log to a body-supplied userId', async () => {
  logCalls.length = 0;
  const res = await runLogRequest(makeReq({
    body: { query: 'wax melts', resultsCount: 5, userId: 'victim-user-id' },
  }));

  assert.equal(res.statusCode, 200);
  assert.equal(logCalls.length, 1);
  assert.equal(logCalls[0].searchTerm, 'wax melts');
  assert.equal(logCalls[0].resultsCount, 5);
  assert.equal(
    logCalls[0].userId,
    undefined,
    'anonymous log must not be attributed to the body-supplied userId'
  );
});

test('signed-in caller is attributed to their own session, ignoring body.userId', async () => {
  logCalls.length = 0;
  const res = await runLogRequest(makeReq({
    headers: { authorization: 'Bearer real-user-id' },
    body: { query: 'soy candle', resultsCount: 3, userId: 'victim-user-id' },
  }));

  assert.equal(res.statusCode, 200);
  assert.equal(logCalls.length, 1);
  assert.equal(
    logCalls[0].userId,
    'real-user-id',
    'the log must be attributed to the authenticated user, never the body'
  );
});
