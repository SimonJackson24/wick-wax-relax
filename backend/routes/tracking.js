const express = require('express');
const { body, param, validationResult } = require('express-validator');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const orderService = require('../services/order');
const { query } = require('../config/database');

const router = express.Router();

// Middleware to authenticate JWT token
function authenticateToken(req, res, next) {
  // Try header first
  const authHeader = req.headers['authorization'];
  let token = authHeader && authHeader.split(' ')[1];

  // If no header token, try cookie
  if (!token) {
    token = req.cookies.accessToken;
  }

  if (!token) {
    return res.status(401).json({ error: 'Access token required' });
  }

  // SECURITY: Fail if JWT_SECRET is not configured
  if (!process.env.JWT_SECRET) {
    console.error('SECURITY ERROR: JWT_SECRET environment variable is not configured');
    return res.status(500).json({ error: 'Server configuration error' });
  }

  jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] }, (err, user) => {
    if (err) {
      return res.status(403).json({ error: 'Invalid or expired token' });
    }
    req.user = user;
    next();
  });
}

// Admin middleware
function requireAdmin(req, res, next) {
  if (!req.user || !req.user.isAdmin) {
    return res.status(403).json({ error: 'Admin access required' });
  }
  next();
}

// SECURITY: IDOR guard — verify the order exists and belongs to the caller
// (or that they are an admin) before reading or mutating its tracking data.
// Same pattern as routes/orders.js. Returns null when access is allowed.
async function checkOrderAccess(req, orderId) {
  const owner = await query('SELECT user_id FROM orders WHERE id = ?', [orderId]);
  if (owner.rows.length === 0) {
    return { status: 404, body: { error: 'Order not found' } };
  }
  if (owner.rows[0].user_id !== req.user.userId && !req.user.isAdmin) {
    return { status: 403, body: { error: 'Access denied to this order' } };
  }
  return null;
}

// Get tracking information for an order
router.get('/:orderId', authenticateToken, [
  param('orderId').isUUID()
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { orderId } = req.params;

    // SECURITY: IDOR check — the order must belong to the caller (or they
    // must be an admin) before their tracking details are returned.
    const denied = await checkOrderAccess(req, orderId);
    if (denied) {
      return res.status(denied.status).json(denied.body);
    }

    const trackingInfo = await orderService.getTrackingInfo(orderId);

    res.json(trackingInfo);
  } catch (error) {
    console.error('Error fetching tracking info:', error);
    res.status(500).json({ error: error.message || 'Failed to fetch tracking information' });
  }
});

// Set tracking number for an order (Admin only)
router.post('/:orderId/tracking', authenticateToken, requireAdmin, [
  param('orderId').isUUID(),
  body('trackingNumber').isString().notEmpty(),
  body('carrier').optional().isIn(['ROYAL_MAIL', 'DHL', 'UPS', 'FEDEX'])
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { orderId } = req.params;
    const { trackingNumber, carrier = 'ROYAL_MAIL' } = req.body;

    const result = await orderService.setTrackingNumber(orderId, trackingNumber, carrier);

    res.json(result);
  } catch (error) {
    console.error('Error setting tracking number:', error);
    res.status(500).json({ error: error.message || 'Failed to set tracking number' });
  }
});

// Refresh tracking data for an order
router.post('/:orderId/refresh', authenticateToken, [
  param('orderId').isUUID()
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { orderId } = req.params;

    // SECURITY: IDOR check — verify ownership before performing the write
    // (which costs us a Royal Mail API call).
    const denied = await checkOrderAccess(req, orderId);
    if (denied) {
      return res.status(denied.status).json(denied.body);
    }

    const trackingData = await orderService.refreshTrackingData(orderId);

    res.json({
      success: true,
      message: 'Tracking data refreshed successfully',
      trackingData
    });
  } catch (error) {
    console.error('Error refreshing tracking data:', error);
    res.status(500).json({ error: error.message || 'Failed to refresh tracking data' });
  }
});

// Update tracking status (Admin only or webhook)
router.patch('/:orderId/status', authenticateToken, requireAdmin, [
  param('orderId').isUUID(),
  body('status').isIn(['ACCEPTED', 'IN_TRANSIT', 'OUT_FOR_DELIVERY', 'DELIVERED', 'EXCEPTION', 'RETURNED']),
  body('reason').optional().isString()
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { orderId } = req.params;
    const { status, reason = '' } = req.body;

    const result = await orderService.updateTrackingStatus(orderId, status, reason);

    res.json(result);
  } catch (error) {
    console.error('Error updating tracking status:', error);
    res.status(500).json({ error: error.message || 'Failed to update tracking status' });
  }
});

// Get tracking history for an order
router.get('/:orderId/history', authenticateToken, [
  param('orderId').isUUID()
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { orderId } = req.params;

    // SECURITY: IDOR check — only the order owner (or an admin) may read
    // the tracking history.
    const denied = await checkOrderAccess(req, orderId);
    if (denied) {
      return res.status(denied.status).json(denied.body);
    }

    // Get tracking history from database.
    // SECURITY: no joined user columns — the history belongs to the order,
    // not to the staff member who happened to change a status, and their
    // name must not leak to the customer.
    const historyResult = await query(
      `SELECT
        th.status,
        th.status_description,
        th.location,
        th.timestamp,
        th.carrier_data
       FROM tracking_history th
       WHERE th.order_id = ?
       ORDER BY th.timestamp DESC`,
      [orderId]
    );

    res.json({
      orderId,
      history: historyResult.rows
    });
  } catch (error) {
    console.error('Error fetching tracking history:', error);
    res.status(500).json({ error: error.message || 'Failed to fetch tracking history' });
  }
});

// Webhook endpoint for Royal Mail tracking updates.
//
// The carrier cannot hold a user session, so this route is unauthenticated
// by design — but it is NOT untrusted: every request must carry a valid
// HMAC-SHA256 signature (hex) over the raw request body, keyed with
// ROYAL_MAIL_WEBHOOK_SECRET, the shared secret agreed with the carrier.
// The route fails closed when the secret is not configured, and every
// payload field is validated before it touches the database.
const ALLOWED_WEBHOOK_STATUSES = ['ACCEPTED', 'IN_TRANSIT', 'OUT_FOR_DELIVERY', 'DELIVERED', 'EXCEPTION', 'RETURNED'];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function verifyWebhookSignature(secret, rawBody, signature) {
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest();
  const provided = Buffer.from(String(signature), 'hex');
  if (provided.length !== expected.length) {
    return false;
  }
  return crypto.timingSafeEqual(provided, expected);
}

router.post('/webhook/royal-mail', async (req, res) => {
  try {
    // Fail closed: without a configured secret the carrier cannot be
    // authenticated, so refuse to process anything.
    const secret = process.env.ROYAL_MAIL_WEBHOOK_SECRET;
    if (!secret) {
      console.error('SECURITY ERROR: ROYAL_MAIL_WEBHOOK_SECRET is not configured');
      return res.status(503).json({ error: 'Webhook receiver not configured' });
    }

    // The raw body parser (mounted in server.js for this path) gives us the
    // unparsed bytes the signature was computed over.
    const rawBody = req.body;
    if (!Buffer.isBuffer(rawBody)) {
      console.error('Royal Mail webhook: req.body is not a Buffer — raw body parser likely did not run');
      return res.status(500).json({ error: 'Webhook misconfigured' });
    }

    // Verify the carrier's HMAC signature over the raw bytes BEFORE trusting
    // any field of the payload.
    const signature = req.headers['x-royal-mail-signature'];
    if (!signature || !verifyWebhookSignature(secret, rawBody, signature)) {
      return res.status(401).json({ error: 'Invalid webhook signature' });
    }

    // Only after the signature has been verified do we parse the payload.
    let payload;
    try {
      payload = JSON.parse(rawBody.toString('utf8'));
    } catch {
      return res.status(400).json({ error: 'Malformed webhook payload' });
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return res.status(400).json({ error: 'Malformed webhook payload' });
    }

    const { trackingNumber, status, location, timestamp, orderId } = payload;

    // Validate every field before it is written to the database or passed
    // to the order service.
    if (typeof status !== 'string' || !ALLOWED_WEBHOOK_STATUSES.includes(status)) {
      return res.status(400).json({ error: 'Invalid or missing status' });
    }
    if (orderId !== undefined && (typeof orderId !== 'string' || !UUID_RE.test(orderId))) {
      return res.status(400).json({ error: 'Invalid orderId' });
    }
    if (trackingNumber !== undefined && (typeof trackingNumber !== 'string' || trackingNumber.length < 1 || trackingNumber.length > 64)) {
      return res.status(400).json({ error: 'Invalid trackingNumber' });
    }
    if (location !== undefined && (typeof location !== 'string' || location.length > 200)) {
      return res.status(400).json({ error: 'Invalid location' });
    }
    if (timestamp !== undefined && (typeof timestamp !== 'string' || timestamp.length > 64 || Number.isNaN(Date.parse(timestamp)))) {
      return res.status(400).json({ error: 'Invalid timestamp' });
    }
    if (!orderId && !trackingNumber) {
      return res.status(400).json({ error: 'orderId or trackingNumber is required' });
    }

    // Log webhook receipt with sanitized info
    console.log('Royal Mail webhook received for tracking:', trackingNumber ? 'yes' : 'no', ', orderId:', orderId ? 'yes' : 'no');

    // Find order by tracking number if orderId not provided
    let targetOrderId = orderId;
    if (!targetOrderId && trackingNumber) {
      const orderResult = await query(
        'SELECT id FROM orders WHERE tracking_number = ?',
        [trackingNumber]
      );
      if (orderResult.rows.length > 0) {
        targetOrderId = orderResult.rows[0].id;
      }
    }

    if (targetOrderId) {
      // Update tracking status
      await orderService.updateTrackingStatus(targetOrderId, status, `Webhook update: ${location}`);

      // Log the webhook event
      await query(
        `INSERT INTO tracking_history
         (order_id, tracking_number, status, status_description, location, timestamp, carrier_data)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          targetOrderId,
          trackingNumber,
          status,
          `Status update from webhook`,
          location,
          timestamp || new Date().toISOString(),
          JSON.stringify(payload)
        ]
      );
    }

    res.json({ success: true, message: 'Webhook processed successfully' });
  } catch (error) {
    console.error('Error processing Royal Mail webhook:', error);
    res.status(500).json({ error: 'Failed to process webhook' });
  }
});

module.exports = router;