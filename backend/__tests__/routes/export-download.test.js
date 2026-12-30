const express = require('express');
const request = require('supertest');
const fs = require('fs');
const path = require('path');

// Mock the database so this suite never touches PostgreSQL: the route's
// ownership check is tested against a stubbed query result.
const mockQuery = jest.fn();
jest.mock('../../config/database', () => ({
  query: (...args) => mockQuery(...args)
}));

// Mock the file services — the route only uses their cleanup helpers here.
jest.mock('../../services/pdfService', () => ({ cleanup: jest.fn() }));
jest.mock('../../services/csvService', () => ({ cleanup: jest.fn() }));

// Mock JWT verification so we can act as different authenticated users
// without a real login — the route's own authenticateToken still runs.
let currentUser = { userId: 42, isAdmin: false };
jest.mock('jsonwebtoken', () => ({
  verify: jest.fn((token, secret, options, callback) => {
    callback(null, currentUser);
  })
}));

const exportRouter = require('../../routes/export');

const app = express();
app.use('/api/export', exportRouter);

const tempDir = path.join(__dirname, '../../temp');

describe('GET /api/export/download/:fileName access control', () => {
  beforeAll(() => {
    process.env.JWT_SECRET = 'test_jwt_secret_for_testing_only';
    if (!fs.existsSync(tempDir)) {
      fs.mkdirSync(tempDir, { recursive: true });
    }
  });

  beforeEach(() => {
    currentUser = { userId: 42, isAdmin: false };
    mockQuery.mockReset();
  });

  afterEach(() => {
    for (const f of [
      'invoice-123-4567890-1234567.pdf',
      'orders-export-1700000000000.csv',
      'secret.txt'
    ]) {
      const p = path.join(tempDir, f);
      if (fs.existsSync(p)) {
        fs.unlinkSync(p);
      }
    }
  });

  test('rejects a non-owner downloading another user\'s invoice PDF with 403', async () => {
    fs.writeFileSync(path.join(tempDir, 'invoice-123-4567890-1234567.pdf'), 'pdf');
    mockQuery.mockResolvedValue({ rows: [{ user_id: 99 }] });

    const response = await request(app)
      .get('/api/export/download/invoice-123-4567890-1234567.pdf')
      .set('Authorization', 'Bearer fake-user-token')
      .expect(403);

    expect(response.body.error).toBe('Access denied');
  });

  test('rejects a non-admin downloading a CSV export with 403', async () => {
    fs.writeFileSync(path.join(tempDir, 'orders-export-1700000000000.csv'), 'csv');

    const response = await request(app)
      .get('/api/export/download/orders-export-1700000000000.csv')
      .set('Authorization', 'Bearer fake-user-token')
      .expect(403);

    expect(response.body.error).toBe('Access denied');
    expect(mockQuery).not.toHaveBeenCalled();
  });

  test('validates the filename against the allowlist before touching the filesystem', async () => {
    // A file that exists on disk but is not on the allowlist must be
    // rejected without ever being stat'd.
    const secretPath = path.join(tempDir, 'secret.txt');
    fs.writeFileSync(secretPath, 'secret');
    const existsSpy = jest.spyOn(fs, 'existsSync');

    try {
      const response = await request(app)
        .get('/api/export/download/secret.txt')
        .set('Authorization', 'Bearer fake-user-token')
        .expect(403);

      expect(response.body.error).toBe('Invalid file name');
      expect(existsSpy).not.toHaveBeenCalledWith(secretPath);
    } finally {
      existsSpy.mockRestore();
    }
  });

  test('allows the order owner to download their own invoice PDF (positive control)', async () => {
    fs.writeFileSync(path.join(tempDir, 'invoice-123-4567890-1234567.pdf'), 'pdf');
    mockQuery.mockResolvedValue({ rows: [{ user_id: 42 }] });

    const response = await request(app)
      .get('/api/export/download/invoice-123-4567890-1234567.pdf')
      .set('Authorization', 'Bearer fake-user-token')
      .expect(200);

    expect(response.headers['content-type']).toBe('application/pdf');
  });

  test('allows an admin to download any export file (positive control)', async () => {
    currentUser = { userId: 1, isAdmin: true };
    fs.writeFileSync(path.join(tempDir, 'orders-export-1700000000000.csv'), 'csv');

    const response = await request(app)
      .get('/api/export/download/orders-export-1700000000000.csv')
      .set('Authorization', 'Bearer fake-admin-token')
      .expect(200);

    expect(response.headers['content-type']).toBe('text/csv');
  });
});
