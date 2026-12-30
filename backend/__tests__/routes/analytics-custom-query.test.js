const express = require('express');
const request = require('supertest');

// Mock the analytics service so this suite never touches the database:
// it tests the route's input validation, not the queries.
jest.mock('../../services/analyticsService', () => ({
  runCustomQuery: jest.fn().mockResolvedValue({ ok: true })
}));

// Mock JWT verification so we can act as an authenticated admin without a
// real login — the route's own authenticateToken/requireAdmin still run.
jest.mock('jsonwebtoken', () => ({
  verify: jest.fn((token, secret, options, callback) => {
    callback(null, { id: 1, isAdmin: true });
  })
}));

const analyticsService = require('../../services/analyticsService');
const analyticsRouter = require('../../routes/analytics');

const app = express();
app.use(express.json());
app.use('/api/analytics', analyticsRouter);

describe('POST /api/analytics/custom validation', () => {
  beforeAll(() => {
    process.env.JWT_SECRET = 'test_jwt_secret_for_testing_only';
  });

  beforeEach(() => {
    analyticsService.runCustomQuery.mockClear();
  });

  test('rejects a body queryType outside the whitelist even when the query string carries a valid one (bypass attempt)', async () => {
    // The old validator checked query('queryType'), so an attacker could put
    // a valid value in the query string to satisfy validation while sending
    // an arbitrary queryType in the body. The body must be validated instead.
    const response = await request(app)
      .post('/api/analytics/custom?queryType=user_cohort_analysis')
      .set('Authorization', 'Bearer fake-admin-token')
      .send({ queryType: 'drop_everything', parameters: {} })
      .expect(400);

    expect(response.body).toHaveProperty('errors');
    expect(analyticsService.runCustomQuery).not.toHaveBeenCalled();
  });

  test('rejects a missing body queryType with 400', async () => {
    const response = await request(app)
      .post('/api/analytics/custom')
      .set('Authorization', 'Bearer fake-admin-token')
      .send({ parameters: {} })
      .expect(400);

    expect(response.body).toHaveProperty('errors');
    expect(analyticsService.runCustomQuery).not.toHaveBeenCalled();
  });

  test('rejects a non-object body parameters with 400', async () => {
    const response = await request(app)
      .post('/api/analytics/custom')
      .set('Authorization', 'Bearer fake-admin-token')
      .send({ queryType: 'seasonal_trends', parameters: 'not-an-object' })
      .expect(400);

    expect(response.body).toHaveProperty('errors');
    expect(analyticsService.runCustomQuery).not.toHaveBeenCalled();
  });

  test('still runs a whitelisted query from the body (positive control)', async () => {
    const response = await request(app)
      .post('/api/analytics/custom')
      .set('Authorization', 'Bearer fake-admin-token')
      .send({ queryType: 'seasonal_trends', parameters: { months: 6 } })
      .expect(200);

    expect(analyticsService.runCustomQuery).toHaveBeenCalledWith('seasonal_trends', { months: 6 });
    expect(response.body).toHaveProperty('result');
  });

  test('still runs a whitelisted query with no parameters (defaults to {})', async () => {
    const response = await request(app)
      .post('/api/analytics/custom')
      .set('Authorization', 'Bearer fake-admin-token')
      .send({ queryType: 'geographic_sales' })
      .expect(200);

    expect(analyticsService.runCustomQuery).toHaveBeenCalledWith('geographic_sales', {});
    expect(response.body).toHaveProperty('result');
  });
});
