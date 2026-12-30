// Regression test for the mass-assignment holes in backend/routes/subscriptions.js:
// POST / and PATCH /:subscriptionId must build the data passed to
// subscriptionService from an explicit whitelist of req.body fields, never from
// the raw request body. Without the whitelist, a signed-in user could set
// fields they should not control (userId, status, pricing, billing dates).
//
// The backend jest suite needs a live PostgreSQL, so this test drives the real
// route handlers directly: the route file's dependencies (express,
// express-validator, jsonwebtoken, the subscription service, the database)
// are stubbed via module hooks, and the recorded handlers are invoked with
// fake req/res objects.

import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

// --- Stubs shared with the route file through globalThis.__testStubs ---

const routes = [];
const routerStub = {
  get: (path, ...handlers) => routes.push({ method: 'get', path, handlers }),
  post: (path, ...handlers) => routes.push({ method: 'post', path, handlers }),
  patch: (path, ...handlers) => routes.push({ method: 'patch', path, handlers }),
  delete: (path, ...handlers) => routes.push({ method: 'delete', path, handlers })
};

// express-validator chain: every method returns the same chainable proxy.
const makeChain = () => {
  const fn = () => proxy;
  const proxy = new Proxy(fn, { get: () => proxy });
  return proxy;
};

const serviceCalls = [];
const serviceStub = {
  createUserSubscription: (data, userId) => {
    serviceCalls.push({ fn: 'createUserSubscription', data, userId });
    return Promise.resolve({ id: 'sub-1' });
  },
  updateSubscription: (subscriptionId, data, userId) => {
    serviceCalls.push({ fn: 'updateSubscription', subscriptionId, data, userId });
    return Promise.resolve({ id: subscriptionId });
  }
};

globalThis.__testStubs = {
  router: routerStub,
  service: serviceStub,
  validator: {
    body: () => makeChain(),
    param: () => makeChain(),
    query: () => makeChain(),
    validationResult: () => ({ isEmpty: () => true, array: () => [] })
  }
};

const stubSources = {
  express: 'module.exports = { Router: () => globalThis.__testStubs.router };',
  'express-validator':
    'module.exports = globalThis.__testStubs.validator;',
  jsonwebtoken: 'module.exports = { verify: () => {} };',
  subscriptionService: 'module.exports = globalThis.__testStubs.service;',
  database: 'module.exports = { query: async () => ({ rows: [] }) };'
};

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (['express', 'express-validator', 'jsonwebtoken'].includes(specifier)) {
      return { url: `stub:${specifier}`, shortCircuit: true };
    }
    if (specifier.endsWith('/subscriptionService')) {
      return { url: 'stub:subscriptionService', shortCircuit: true };
    }
    if (specifier.endsWith('/config/database')) {
      return { url: 'stub:database', shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith('stub:')) {
      return {
        format: 'commonjs',
        source: stubSources[url.slice(5)],
        shortCircuit: true
      };
    }
    return nextLoad(url, context);
  }
});

// Load the real route file (with stubbed dependencies) and grab its router.
require('../backend/routes/subscriptions.js');

function findRoute(method, path) {
  const route = routes.find((r) => r.method === method && r.path === path);
  assert.ok(route, `route ${method} ${path} not registered`);
  // handlers: [middleware..., validatorArray, finalHandler]
  return route.handlers[route.handlers.length - 1];
}

function fakeRes() {
  return {
    statusCode: 200,
    body: undefined,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; }
  };
}

const UUID_A = '11111111-1111-4111-8111-111111111111';
const UUID_B = '22222222-2222-4222-8222-222222222222';
const UUID_C = '33333333-3333-4333-8333-333333333333';

test('POST / passes only whitelisted fields to createUserSubscription', async () => {
  serviceCalls.length = 0;
  const handler = findRoute('post', '/');
  const req = {
    user: { userId: UUID_A },
    body: {
      planId: UUID_B,
      productId: UUID_C,
      variantId: UUID_C,
      // Fields a signed-in user must not be able to control:
      status: 'CANCELLED',
      userId: UUID_C,
      price: 0.01,
      discountPercentage: 100,
      nextOrderDate: '2020-01-01T00:00:00.000Z',
      isAdmin: true
    }
  };
  const res = fakeRes();

  await handler(req, res);

  assert.equal(serviceCalls.length, 1);
  const { data, userId } = serviceCalls[0];
  assert.deepEqual(Object.keys(data).sort(), ['planId', 'productId', 'variantId']);
  assert.equal(data.planId, UUID_B);
  assert.equal(data.productId, UUID_C);
  assert.equal(data.variantId, UUID_C);
  // The authenticated user id must come from the token, not the body.
  assert.equal(userId, UUID_A);
  assert.equal(res.statusCode, 201);
});

test('POST / keeps shippingAddress when provided', async () => {
  serviceCalls.length = 0;
  const handler = findRoute('post', '/');
  const shippingAddress = {
    full_name: 'Jane Doe',
    address_line1: '1 High Street',
    city: 'London',
    postal_code: 'E1 6AN',
    country: 'GB'
  };
  const req = {
    user: { userId: UUID_A },
    body: {
      planId: UUID_B,
      productId: UUID_C,
      variantId: UUID_C,
      shippingAddress,
      status: 'PAUSED'
    }
  };
  const res = fakeRes();

  await handler(req, res);

  const { data } = serviceCalls[serviceCalls.length - 1];
  assert.deepEqual(Object.keys(data).sort(), ['planId', 'productId', 'shippingAddress', 'variantId']);
  assert.deepEqual(data.shippingAddress, shippingAddress);
  assert.equal(data.status, undefined);
});

test('PATCH /:subscriptionId passes only permitted fields to updateSubscription', async () => {
  serviceCalls.length = 0;
  const handler = findRoute('patch', '/:subscriptionId');
  const req = {
    user: { userId: UUID_A },
    params: { subscriptionId: UUID_B },
    body: {
      // status must NOT be patchable here: it may only change through the
      // dedicated pause/resume/cancel routes.
      status: 'PAUSED',
      shippingAddress: {
        full_name: 'Jane Doe',
        address_line1: '1 High Street',
        city: 'London',
        postal_code: 'E1 6AN',
        country: 'GB'
      },
      // Fields a signed-in user must not be able to patch:
      userId: UUID_C,
      price: 0.01,
      cancelled_at: '2020-01-01T00:00:00.000Z',
      isAdmin: true
    }
  };
  const res = fakeRes();

  await handler(req, res);

  assert.equal(serviceCalls.length, 1);
  const { data, subscriptionId, userId } = serviceCalls[0];
  assert.deepEqual(Object.keys(data).sort(), ['shippingAddress']);
  assert.equal(data.status, undefined);
  assert.equal(subscriptionId, UUID_B);
  assert.equal(userId, UUID_A);
  assert.equal(res.statusCode, 200);
});
