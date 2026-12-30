const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const settingsRouter = require('../../routes/settings');
const settingsService = require('../../services/settingsService');

// Mount the settings router directly (without the server's adminMfaGate/CSRF
// layers) so these tests exercise the router's own auth and masking.
// The service methods are mocked, so none of these tests touch the database.
const app = express();
app.use(express.json());
app.use('/api/admin/settings', settingsRouter);

const SECRET = 'plaintext-secret-value-should-never-leave-server';

describe('Settings endpoint masks sensitive values', () => {
  let adminAuth;

  beforeAll(() => {
    // Signed with the test JWT_SECRET configured by jest.setup.js.
    adminAuth = 'Bearer ' + jwt.sign(
      { userId: 1, email: 'admin@test.com', isAdmin: true },
      process.env.JWT_SECRET,
      { algorithm: 'HS256', expiresIn: '15m' }
    );
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('GET / never returns plaintext secrets, only mask + isSet', async () => {
    jest.spyOn(settingsService, 'getAllSettings').mockResolvedValue({
      api: {
        amazon_api_key: { key: 'amazon_api_key', value: SECRET, encrypted: true },
        etsy_api_key: { key: 'etsy_api_key', value: '', encrypted: true }
      },
      general: {
        siteName: { key: 'siteName', value: 'Wick Wax Relax', encrypted: false }
      }
    });

    const response = await request(app)
      .get('/api/admin/settings')
      .set('Authorization', adminAuth)
      .expect(200);

    expect(JSON.stringify(response.body)).not.toContain(SECRET);
    expect(response.body.api.amazon_api_key.value).toBe('********');
    expect(response.body.api.amazon_api_key.isSet).toBe(true);
    expect(response.body.api.etsy_api_key.value).toBe('********');
    expect(response.body.api.etsy_api_key.isSet).toBe(false);
    // Non-sensitive settings pass through untouched.
    expect(response.body.general.siteName.value).toBe('Wick Wax Relax');
  });

  test('GET /category/api never returns plaintext secrets', async () => {
    jest.spyOn(settingsService, 'getSettingsByCategory').mockResolvedValue([
      { key: 'revolut_webhook_secret', value: SECRET, encrypted: true }
    ]);

    const response = await request(app)
      .get('/api/admin/settings/category/api')
      .set('Authorization', adminAuth)
      .expect(200);

    expect(JSON.stringify(response.body)).not.toContain(SECRET);
    expect(response.body[0].value).toBe('********');
    expect(response.body[0].isSet).toBe(true);
  });

  test('GET /:category/:key never returns a plaintext secret', async () => {
    jest.spyOn(settingsService, 'getSetting').mockResolvedValue({
      id: 'setting-1',
      key: 'amazon_client_secret',
      value: SECRET,
      encrypted: true
    });

    const response = await request(app)
      .get('/api/admin/settings/api/amazon_client_secret')
      .set('Authorization', adminAuth)
      .expect(200);

    expect(JSON.stringify(response.body)).not.toContain(SECRET);
    expect(response.body.value).toBe('********');
    expect(response.body.isSet).toBe(true);
  });

  test('GET /export/all never returns plaintext secrets in the downloaded file', async () => {
    jest.spyOn(settingsService, 'exportSettings').mockResolvedValue([
      { key: 'amazon_api_key', value: SECRET, encrypted: true },
      { key: 'smtp_password', value: SECRET, encrypted: true },
      { key: 'siteName', value: 'Wick Wax Relax', encrypted: false }
    ]);

    const response = await request(app)
      .get('/api/admin/settings/export/all')
      .set('Authorization', adminAuth)
      .expect(200);

    expect(JSON.stringify(response.body)).not.toContain(SECRET);
    expect(response.body[0].value).toBe('********');
    expect(response.body[0].isSet).toBe(true);
    expect(response.body[1].value).toBe('********');
    // Non-sensitive settings pass through untouched.
    expect(response.body[2].value).toBe('Wick Wax Relax');
  });

  test('PUT with the mask placeholder does not overwrite the stored secret', async () => {
    const setSetting = jest.spyOn(settingsService, 'setSetting').mockResolvedValue({});
    jest.spyOn(settingsService, 'getSetting').mockResolvedValue(null);

    await request(app)
      .put('/api/admin/settings/api/amazon_api_key')
      .set('Authorization', adminAuth)
      .send({ value: '********' })
      .expect(200);

    expect(setSetting).not.toHaveBeenCalled();
  });

  test('PUT with a real value still updates the setting', async () => {
    const setSetting = jest.spyOn(settingsService, 'setSetting').mockResolvedValue({});
    jest.spyOn(settingsService, 'getSetting').mockResolvedValue(null);

    await request(app)
      .put('/api/admin/settings/api/amazon_api_key')
      .set('Authorization', adminAuth)
      .send({ value: 'NEWKEY1234567890ABCD' })
      .expect(200);

    expect(setSetting).toHaveBeenCalled();
    expect(setSetting.mock.calls[0].slice(0, 3)).toEqual(
      ['api', 'amazon_api_key', 'NEWKEY1234567890ABCD']
    );
  });

  test('POST /bulk drops unchanged masked entries and only saves changed ones', async () => {
    const bulkUpdateSettings = jest.spyOn(settingsService, 'bulkUpdateSettings').mockResolvedValue([]);
    jest.spyOn(settingsService, 'getSetting').mockResolvedValue(null);

    await request(app)
      .post('/api/admin/settings/bulk')
      .set('Authorization', adminAuth)
      .send({
        settings: [
          { category: 'api', key: 'etsy_api_key', value: '********' },
          { category: 'api', key: 'etsy_shared_secret', value: 'newsecret123' }
        ]
      })
      .expect(200);

    expect(bulkUpdateSettings).toHaveBeenCalledTimes(1);
    const saved = bulkUpdateSettings.mock.calls[0][0];
    expect(saved).toHaveLength(1);
    expect(saved[0]).toEqual({ category: 'api', key: 'etsy_shared_secret', value: 'newsecret123' });
  });

  test('POST /bulk with only masked entries saves nothing', async () => {
    const bulkUpdateSettings = jest.spyOn(settingsService, 'bulkUpdateSettings').mockResolvedValue([]);

    const response = await request(app)
      .post('/api/admin/settings/bulk')
      .set('Authorization', adminAuth)
      .send({
        settings: [
          { category: 'api', key: 'etsy_api_key', value: '********' }
        ]
      })
      .expect(200);

    expect(bulkUpdateSettings).not.toHaveBeenCalled();
    expect(response.body.updated).toBe(0);
  });
});
