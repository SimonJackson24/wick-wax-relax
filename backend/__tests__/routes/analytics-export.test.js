const express = require('express');
const request = require('supertest');

// Mock the analytics service so this suite never touches the database:
// it tests the route's input validation, not the queries.
jest.mock('../../services/analyticsService', () => ({
  exportAnalyticsData: jest.fn().mockResolvedValue({ trends: [] })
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
app.use('/api/analytics', analyticsRouter);

describe('GET /api/analytics/export/:dataType validation', () => {
  beforeAll(() => {
    process.env.JWT_SECRET = 'test_jwt_secret_for_testing_only';
  });

  test('rejects a data type outside the whitelist with 400 and never calls the export service', async () => {
    const response = await request(app)
      .get('/api/analytics/export/secrets')
      .set('Authorization', 'Bearer fake-admin-token')
      .expect(400);

    expect(response.body).toHaveProperty('errors');
    expect(analyticsService.exportAnalyticsData).not.toHaveBeenCalled();
  });

  test('rejects a header-injection attempt in dataType with 400', async () => {
    // 'sales"; filename="pwned' URL-encoded — must be rejected before it
    // can reach the Content-Disposition header.
    const response = await request(app)
      .get('/api/analytics/export/sales%22%3B%20filename%3D%22pwned')
      .set('Authorization', 'Bearer fake-admin-token')
      .expect(400);

    expect(response.body).toHaveProperty('errors');
    expect(analyticsService.exportAnalyticsData).not.toHaveBeenCalled();
  });

  test('still exports a whitelisted data type (positive control)', async () => {
    const response = await request(app)
      .get('/api/analytics/export/sales?format=csv')
      .set('Authorization', 'Bearer fake-admin-token')
      .expect(200);

    expect(analyticsService.exportAnalyticsData).toHaveBeenCalledWith(
      'sales', 'csv', undefined, undefined
    );
    expect(response.headers['content-disposition']).toContain('sales_analytics_');
  });
});
