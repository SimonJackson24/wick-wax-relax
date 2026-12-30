const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');

// The performance products router is not mounted on the main app, so this
// test mounts it on a bare express app — exactly the routes under test.
// Without the authenticateToken + requireAdmin middleware on the mutating
// routes, an anonymous caller reaches the handler (201/200) instead of 401.
const productsPerformanceRouter = require('../../routes/products.performance');

const app = express();
app.use(express.json());
app.use('/api/products-perf', productsPerformanceRouter);

// Every mutating route in products.performance.js that must be admin-only.
const MUTATING_ROUTES = [
  { method: 'post', path: '/api/products-perf' },
  { method: 'put', path: '/api/products-perf/00000000-0000-0000-0000-000000000001' },
];

describe('Products performance route security', () => {
  describe('Authentication gate', () => {
    test.each(MUTATING_ROUTES)(
      '$0 $1 rejects an unauthenticated caller with 401',
      async ({ method, path }) => {
        const response = await request(app)
          [method](path)
          .send({ name: 'Should not be created' })
          .expect(401);

        expect(response.body).toHaveProperty('error');
      }
    );

    test.each(MUTATING_ROUTES)(
      '$0 $1 rejects a signed-in non-admin with 403',
      async ({ method, path }) => {
        const token = jwt.sign(
          { userId: 'non-admin-id', email: 'user@test.com', isAdmin: false },
          process.env.JWT_SECRET,
          { algorithm: 'HS256', expiresIn: '15m' }
        );

        const response = await request(app)
          [method](path)
          .set('Authorization', `Bearer ${token}`)
          .send({ name: 'Should not be created' })
          .expect(403);

        expect(response.body).toHaveProperty('error');
      }
    );
  });
});
