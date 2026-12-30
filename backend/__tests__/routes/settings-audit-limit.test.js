const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const settingsRouter = require('../../routes/settings');
const settingsService = require('../../services/settingsService');

// Mount the settings router directly (without the server's adminMfaGate/CSRF
// layers) so these tests exercise the router's own validation and auth.
// The service methods are mocked, so none of these tests touch the database.
const app = express();
app.use(express.json());
app.use('/api/admin/settings', settingsRouter);

describe('Settings audit trail limit validation', () => {
  let adminAuth;

  beforeAll(() => {
    // Signed with the test JWT_SECRET configured by jest.setup.js.
    adminAuth = 'Bearer ' + jwt.sign(
      { userId: 1, email: 'admin@test.com', isAdmin: true },
      process.env.JWT_SECRET,
      { algorithm: 'HS256', expiresIn: '15m' }
    );
  });

  beforeEach(() => {
    jest.spyOn(settingsService, 'getSetting').mockResolvedValue({ id: 'setting-1' });
    jest.spyOn(settingsService, 'getSettingAuditTrail').mockResolvedValue([]);
  });

  test('rejects an arbitrarily large limit with 400 before calling the service', async () => {
    // Without the query validator, limit=1000000 reached
    // getSettingAuditTrail and the audit trail was dumped in full.
    const response = await request(app)
      .get('/api/admin/settings/general/siteName/audit?limit=1000000')
      .set('Authorization', adminAuth)
      .expect(400);

    expect(response.body).toHaveProperty('errors');
    expect(settingsService.getSettingAuditTrail).not.toHaveBeenCalled();
  });

  test('rejects a non-integer limit (NaN) with 400', async () => {
    const response = await request(app)
      .get('/api/admin/settings/general/siteName/audit?limit=abc')
      .set('Authorization', adminAuth)
      .expect(400);

    expect(response.body).toHaveProperty('errors');
    expect(settingsService.getSettingAuditTrail).not.toHaveBeenCalled();
  });

  test('rejects a limit below 1 with 400', async () => {
    await request(app)
      .get('/api/admin/settings/general/siteName/audit?limit=0')
      .set('Authorization', adminAuth)
      .expect(400);

    expect(settingsService.getSettingAuditTrail).not.toHaveBeenCalled();
  });

  test('accepts the maximum allowed limit of 500', async () => {
    await request(app)
      .get('/api/admin/settings/general/siteName/audit?limit=500')
      .set('Authorization', adminAuth)
      .expect(200);

    expect(settingsService.getSettingAuditTrail).toHaveBeenCalledWith('setting-1', 500);
  });

  test('still works without a limit, using the default of 50', async () => {
    await request(app)
      .get('/api/admin/settings/general/siteName/audit')
      .set('Authorization', adminAuth)
      .expect(200);

    expect(settingsService.getSettingAuditTrail).toHaveBeenCalledWith('setting-1', 50);
  });
});
