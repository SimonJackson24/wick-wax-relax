const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');

// SECURITY regression tests for backend/routes/sync.js.
//
// The `channels` body parameter used to be validated only with isArray(),
// so attacker-supplied strings (e.g. 'constructor', '__proto__') were used
// unchecked as property keys into syncService.channels, letting a caller
// select arbitrary/prototype properties instead of a real channel service.
// The fix whitelists each element (isIn(['AMAZON','ETSY'])) and guards the
// lookup with Object.prototype.hasOwnProperty.call.

// The route's authenticateToken reads JWT_SECRET at request time.
const JWT_SECRET = 'sync_security_test_secret';
process.env.JWT_SECRET = JWT_SECRET;

// Mock the database so these tests exercise validation and the channel
// lookup without a live DB. The route requires it inline; syncService and
// the other services require the same module, so one mock covers all.
jest.mock('../../config/database', () => ({
  query: jest.fn(async () => ({ rows: [] })),
  getClient: jest.fn(),
}));

const { query } = require('../../config/database');
const syncService = require('../../services/syncService');
const syncRouter = require('../../routes/sync');

const app = express();
app.use(express.json());
app.use('/api/sync', syncRouter);

function adminToken() {
  return jwt.sign(
    { id: 1, email: 'admin@test.com', isAdmin: true },
    JWT_SECRET,
    { algorithm: 'HS256' }
  );
}

describe('Sync route channel whitelist', () => {
  test('rejects prototype-pollution channel names on /product/:variantId', async () => {
    const res = await request(app)
      .post('/api/sync/product/variant-1')
      .set('Authorization', `Bearer ${adminToken()}`)
      .send({ channels: ['constructor'] })
      .expect(400);

    expect(res.body.errors).toBeDefined();
    // The DB must never be touched for a rejected channel list.
    expect(query).not.toHaveBeenCalled();
  });

  test('rejects __proto__ channel name on /inventory', async () => {
    const res = await request(app)
      .post('/api/sync/inventory')
      .set('Authorization', `Bearer ${adminToken()}`)
      .send({ channels: ['__proto__'] })
      .expect(400);

    expect(res.body.errors).toBeDefined();
  });

  test('rejects unknown channel name on /orders', async () => {
    const res = await request(app)
      .post('/api/sync/orders')
      .set('Authorization', `Bearer ${adminToken()}`)
      .send({ channels: ['toString'] })
      .expect(400);

    expect(res.body.errors).toBeDefined();
  });

  test('still accepts whitelisted channels on /inventory', async () => {
    // Positive control: the whitelist must not break the working path.
    const spy = jest
      .spyOn(syncService, 'syncInventory')
      .mockResolvedValue({ discrepancies: [] });

    await request(app)
      .post('/api/sync/inventory')
      .set('Authorization', `Bearer ${adminToken()}`)
      .send({ channels: ['AMAZON', 'ETSY'] })
      .expect(200);

    expect(spy).toHaveBeenCalledWith({
      autoSync: false,
      channels: ['AMAZON', 'ETSY'],
    });
  });

  test('still syncs whitelisted channels on /product/:variantId', async () => {
    // Positive control: a real channel still resolves its service and syncs.
    query.mockResolvedValueOnce({
      rows: [{ name: 'Soy Candle', sku: 'SKU-1', inventory_quantity: 5 }],
    });
    const spy = jest
      .spyOn(syncService, 'syncProductQuantity')
      .mockResolvedValue();

    const res = await request(app)
      .post('/api/sync/product/variant-1')
      .set('Authorization', `Bearer ${adminToken()}`)
      .send({ channels: ['AMAZON'] })
      .expect(200);

    expect(spy).toHaveBeenCalledTimes(1);
    expect(res.body.results[0]).toMatchObject({
      channel: 'AMAZON',
      success: true,
    });
  });
});
