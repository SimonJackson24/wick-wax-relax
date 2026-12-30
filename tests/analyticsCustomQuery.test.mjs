import test from 'node:test';
import assert from 'node:assert/strict';
import Module from 'node:module';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

// Regression: POST /api/analytics/custom validated query('queryType') and
// query('parameters') against the query string, but the handler reads both
// from req.body. An attacker could put a valid value in the query string to
// satisfy the whitelist while sending an arbitrary queryType in the body.
// The route must validate the body fields instead.
//
// express / express-validator / jsonwebtoken / the service are not installed
// or needed here, so they are stubbed BEFORE the route file is loaded. The
// express-validator stub records which source (body/query/param) each field
// is validated against and enforces the recorded rules per request, so the
// test fails if the validator ever stops checking the body.

const customQueryCalls = [];

// The route's authenticateToken fails closed when JWT_SECRET is unset.
process.env.JWT_SECRET = 'test_jwt_secret_for_testing_only';
const fakeAnalyticsService = {
  runCustomQuery: async (queryType, parameters = {}) => {
    customQueryCalls.push({ queryType, parameters });
    return { ok: true };
  },
};

const fakeJwt = {
  verify: (token, secret, options, callback) => callback(null, { id: 1, isAdmin: true }),
};

// Capture the routes registered on the router.
const registered = [];
let pendingRules = [];
function register(method, path, args) {
  const handler = args[args.length - 1];
  registered.push({
    method,
    path,
    middleware: args.slice(0, -1),
    handler,
    rules: pendingRules,
  });
  pendingRules = [];
}

const fakeRouter = {
  get: (path, ...args) => register('GET', path, args),
  post: (path, ...args) => register('POST', path, args),
};

const fakeExpress = () => ({});
fakeExpress.Router = () => fakeRouter;

// express-validator stub: chains record their rules; validationResult reads
// the errors computed for the request currently being run. Unknown chain
// methods (isISO8601, isInt, ...) are no-ops that keep the chain going.
let currentErrors = [];

function makeChain(source, field) {
  const state = { optional: false };
  const chain = new Proxy(function () {}, {
    get(_target, prop) {
      if (prop === 'optional') {
        return () => { state.optional = true; return chain; };
      }
      if (prop === 'isIn') {
        return (list) => {
          pendingRules.push({ source, field, check: 'isIn', list, optional: state.optional });
          return chain;
        };
      }
      if (prop === 'isObject') {
        return () => {
          pendingRules.push({ source, field, check: 'isObject', optional: state.optional });
          return chain;
        };
      }
      if (prop === Symbol.toPrimitive) return () => '';
      return () => chain;
    },
  });
  return chain;
}

const fakeValidator = {
  body: (field) => makeChain('body', field),
  query: (field) => makeChain('query', field),
  param: (field) => makeChain('param', field),
  validationResult: () => ({
    isEmpty: () => currentErrors.length === 0,
    array: () => currentErrors,
  }),
};

const stubs = {
  express: fakeExpress,
  'express-validator': fakeValidator,
  jsonwebtoken: fakeJwt,
  '../services/analyticsService': fakeAnalyticsService,
};

const originalLoad = Module._load;
Module._load = function (request, ...rest) {
  if (Object.prototype.hasOwnProperty.call(stubs, request)) return stubs[request];
  return originalLoad.call(this, request, ...rest);
};

require('../backend/routes/analytics.js');
Module._load = originalLoad;

const customRoute = registered.find((r) => r.method === 'POST' && r.path === '/custom');
assert.ok(customRoute, 'POST /custom route must be registered');

// Apply the route's recorded validation rules to a request, the way
// express-validator + validationResult would.
function applyRules(rules, req) {
  const errors = [];
  const sources = {
    body: req.body || {},
    query: req.query || {},
    param: req.params || {},
  };
  for (const rule of rules) {
    const value = sources[rule.source][rule.field];
    if (value === undefined) {
      if (!rule.optional) errors.push({ msg: `Missing ${rule.field}` });
      continue;
    }
    if (rule.check === 'isIn' && !rule.list.includes(value)) {
      errors.push({ msg: `Invalid ${rule.field}` });
    }
    if (rule.check === 'isObject' &&
        (typeof value !== 'object' || value === null || Array.isArray(value))) {
      errors.push({ msg: `${rule.field} must be an object` });
    }
  }
  return errors;
}

function makeReq(overrides = {}) {
  return {
    headers: { authorization: 'Bearer fake-admin-token' },
    query: {},
    params: {},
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

// Run the route through its middleware chain (auth, admin gate, then the
// handler), the way express would. Validator arrays are skipped: their rules
// were applied to `req` up front to compute currentErrors.
async function runCustomRequest(req) {
  currentErrors = applyRules(customRoute.rules, req);
  const res = makeRes();
  let blocked = false;
  for (const mw of customRoute.middleware) {
    if (Array.isArray(mw)) continue; // validator array — already applied
    let nextCalled = false;
    await mw(req, res, () => { nextCalled = true; });
    if (!nextCalled) { blocked = true; break; }
  }
  if (!blocked) {
    await customRoute.handler(req, res, () => {});
  }
  return res;
}

test('the /custom validator checks the body, not the query string', () => {
  const sources = customRoute.rules.map((r) => `${r.source}(${r.field})`);
  assert.ok(
    sources.includes('body(queryType)'),
    'queryType must be validated from the request body'
  );
  assert.ok(
    sources.includes('body(parameters)'),
    'parameters must be validated from the request body'
  );
  assert.ok(
    !sources.includes('query(queryType)'),
    'queryType must not be validated from the query string'
  );
  assert.ok(
    !sources.includes('query(parameters)'),
    'parameters must not be validated from the query string'
  );
});

test('body queryType outside the whitelist is rejected even when the query string carries a valid one', async () => {
  customQueryCalls.length = 0;
  const res = await runCustomRequest(makeReq({
    query: { queryType: 'user_cohort_analysis' },
    body: { queryType: 'drop_everything', parameters: {} },
  }));

  assert.equal(res.statusCode, 400);
  assert.ok(res.body.errors, 'response must carry validation errors');
  assert.equal(customQueryCalls.length, 0, 'the service must never be called with an unvalidated queryType');
});

test('missing body queryType is rejected', async () => {
  customQueryCalls.length = 0;
  const res = await runCustomRequest(makeReq({
    body: { parameters: {} },
  }));

  assert.equal(res.statusCode, 400);
  assert.equal(customQueryCalls.length, 0);
});

test('non-object body parameters is rejected', async () => {
  customQueryCalls.length = 0;
  const res = await runCustomRequest(makeReq({
    body: { queryType: 'seasonal_trends', parameters: 'not-an-object' },
  }));

  assert.equal(res.statusCode, 400);
  assert.equal(customQueryCalls.length, 0);
});

test('a whitelisted body query still runs (positive control)', async () => {
  customQueryCalls.length = 0;
  const res = await runCustomRequest(makeReq({
    body: { queryType: 'seasonal_trends', parameters: { months: 6 } },
  }));

  assert.equal(res.statusCode, 200);
  assert.equal(customQueryCalls.length, 1);
  assert.equal(customQueryCalls[0].queryType, 'seasonal_trends');
  assert.deepEqual(customQueryCalls[0].parameters, { months: 6 });
});

test('a whitelisted body query with no parameters defaults to {} (positive control)', async () => {
  customQueryCalls.length = 0;
  const res = await runCustomRequest(makeReq({
    body: { queryType: 'geographic_sales' },
  }));

  assert.equal(res.statusCode, 200);
  assert.equal(customQueryCalls.length, 1);
  assert.deepEqual(customQueryCalls[0].parameters, {});
});
