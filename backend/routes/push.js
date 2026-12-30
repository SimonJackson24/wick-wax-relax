const express = require('express');
const router = express.Router();
const rateLimit = require('express-rate-limit');
const pushService = require('../services/pushService');
const { body, validationResult } = require('express-validator');
const { authenticateToken, requireAdminMfa } = require('../middleware/auth');
const { query } = require('../config/database');

// Per-IP rate limit on subscription endpoints. Without this, a single client
// can spam thousands of fake push endpoints and bloat the database.
const subscribeLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many subscription requests. Please try again later.' },
});

// Subscribe to push notifications
router.post('/subscribe', subscribeLimiter, [
  body('endpoint').isURL({ protocols: ['https'], require_tld: true }),
  body('keys').exists(),
  body('keys.auth').isString().isLength({ min: 10, max: 100 }),
  body('keys.p256dh').isString().isLength({ min: 10, max: 200 })
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { endpoint, keys } = req.body;
    const subscription = { endpoint, keys };

    // In production, get user ID from authentication
    const userId = req.user?.id || 'anonymous';

    await pushService.storeSubscription(userId, subscription);

    res.json({ success: true, message: 'Subscription stored successfully' });
  } catch (error) {
    console.error('Error storing subscription:', error);
    res.status(500).json({ error: 'Failed to store subscription' });
  }
});

// Unsubscribe from push notifications
router.post('/unsubscribe', async (req, res) => {
  try {
    const userId = req.user?.id || 'anonymous';

    // In production, remove from database
    console.log('Unsubscribed user:', userId);

    res.json({ success: true, message: 'Unsubscribed successfully' });
  } catch (error) {
    console.error('Error unsubscribing:', error);
    res.status(500).json({ error: 'Failed to unsubscribe' });
  }
});

// Send test notification (admin only)
router.post('/test', authenticateToken, requireAdminMfa, [
  body('userId').optional().isString(),
  body('title').isString().isLength({ min: 1, max: 200 }),
  body('body').isString().isLength({ min: 1, max: 1000 })
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { userId, title, body } = req.body;

    if (userId) {
      await pushService.sendNotificationToUser(userId, { title, body });
    } else {
      await pushService.sendNotificationToAll({ title, body });
    }

    res.json({ success: true, message: 'Test notification sent' });
  } catch (error) {
    console.error('Error sending test notification:', error);
    res.status(500).json({ error: 'Failed to send test notification' });
  }
});

// Send order status update notification
// SECURITY: the target user is the authenticated caller, never req.body.userId.
// An unauthenticated or non-owner caller must not be able to trigger a push
// for an arbitrary userId/orderId.
router.post('/order-status', authenticateToken, [
  body('orderId').isUUID(),
  body('status').isString()
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { orderId, status } = req.body;
    const userId = req.user.userId;

    // Ownership check: only the order's owner (or an admin) may trigger a
    // status push for it. Parameterised query — same pattern as orders.js.
    const order = await query('SELECT user_id FROM orders WHERE id = ? LIMIT 1', [orderId]);
    if (order.rows.length === 0) {
      return res.status(404).json({ error: 'Order not found' });
    }
    if (order.rows[0].user_id !== userId && !req.user.isAdmin) {
      return res.status(403).json({ error: 'Access denied to this order' });
    }

    await pushService.sendOrderStatusUpdate(userId, orderId, status);

    res.json({ success: true, message: 'Order status notification sent' });
  } catch (error) {
    console.error('Error sending order status notification:', error);
    res.status(500).json({ error: 'Failed to send order status notification' });
  }
});

// Send product availability notification
// SECURITY: notifications go only to the authenticated caller's own id —
// body.userId is no longer trusted, so nobody can target arbitrary accounts.
router.post('/product-available', authenticateToken, [
  body('productName').isString()
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { productName } = req.body;
    const userId = req.user.userId;

    await pushService.sendProductAvailableNotification(userId, productName);

    res.json({ success: true, message: 'Product availability notification sent' });
  } catch (error) {
    console.error('Error sending product availability notification:', error);
    res.status(500).json({ error: 'Failed to send product availability notification' });
  }
});

// Send promotional notification to all users
router.post('/promotion', authenticateToken, requireAdminMfa, [
  body('title').isString().isLength({ min: 1, max: 200 }),
  body('body').isString().isLength({ min: 1, max: 1000 }),
  body('url').optional().isURL({ protocols: ['https'] })
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { title, body, url } = req.body;

    await pushService.sendPromotionalNotification(title, body, url);

    res.json({ success: true, message: 'Promotional notification sent to all users' });
  } catch (error) {
    console.error('Error sending promotional notification:', error);
    res.status(500).json({ error: 'Failed to send promotional notification' });
  }
});

// Get VAPID public key
router.get('/vapid-public-key', (req, res) => {
  try {
    const publicKey = pushService.getVapidPublicKey();
    res.json({ publicKey });
  } catch (error) {
    console.error('Error getting VAPID public key:', error);
    res.status(500).json({ error: 'Failed to get VAPID public key' });
  }
});

module.exports = router;