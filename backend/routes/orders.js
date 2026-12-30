const express = require('express');
const { query } = require('../config/database');
const { body, param, validationResult } = require('express-validator');
const rateLimit = require('express-rate-limit');
const orderService = require('../services/order');
const revolutService = require('../services/revolut');
const { authenticateToken, optionalAuth, requireAdminMfa } = require('../middleware/auth');
const { logAdminAccess } = require('../middleware/adminAudit');

const router = express.Router();

// Rate limiter for order creation to prevent payment fraud
const orderCreationLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 5, // 5 orders per minute per user
  message: { error: 'Too many orders, please try again later' },
  keyGenerator: (req) => req.user?.userId || req.ip,
  skip: (req) => !req.user // Skip if not authenticated (will fail anyway)
});

// Create new order (authenticated)
router.post('/', authenticateToken, orderCreationLimiter, [
  body('items').isArray({ min: 1 }),
  body('items.*.variantId').isUUID(),
  body('items.*.quantity').isInt({ min: 1 }),
  body('shippingAddress').isObject(),
  body('paymentMethod').isIn(['APPLE_PAY', 'GOOGLE_PAY', 'KLARNA', 'CLEARPAY']),
  body('shippingMethod').optional().isString()
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { items, shippingAddress, paymentMethod, shippingMethod: chosenShipping } = req.body;
    const userId = req.user.userId;

    const result = await orderService.createOrder(
      { items, shippingAddress, paymentMethod, shippingMethod: chosenShipping },
      userId
    );

    res.status(201).json(result);

  } catch (error) {
    console.error('Order creation error:', error);
    res.status(500).json({ error: error.message || 'Failed to create order' });
  }
});

// Guest checkout (no auth required — order is created with user_id = NULL)
router.post('/guest', [
  body('items').isArray({ min: 1 }),
  body('items.*.variantId').isUUID(),
  body('items.*.quantity').isInt({ min: 1 }),
  body('shippingAddress').isObject(),
  body('shippingAddress.email').isEmail(),
  body('shippingAddress.fullName').isString().isLength({ min: 1 }),
  body('shippingAddress.addressLine1').isString().isLength({ min: 1 }),
  body('shippingAddress.city').isString().isLength({ min: 1 }),
  body('shippingAddress.postalCode').isString().isLength({ min: 1 }),
  body('shippingAddress.country').optional().isString(),
  body('paymentMethod').isIn(['APPLE_PAY', 'GOOGLE_PAY', 'KLARNA', 'CLEARPAY']),
  body('shippingMethod').optional().isString()
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { items, shippingAddress, paymentMethod, shippingMethod: chosenShipping } = req.body;

    const result = await orderService.createOrder(
      { items, shippingAddress, paymentMethod, shippingMethod: chosenShipping },
      null // guest — no user_id
    );

    res.status(201).json(result);
  } catch (error) {
    console.error('Guest order creation error:', error);
    res.status(500).json({ error: error.message || 'Failed to create order' });
  }
});

// Get orders.
//  - Non-admin users: always scoped to their own userId.
//  - Admin users: see every order, with an optional ?userId= filter.
// SECURITY (H-17/H-18): we pass userId through to the service so the
// SQL layer also enforces the scope (defense in depth).
router.get('/', authenticateToken, async (req, res) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 20;
    const status = req.query.status;

    let userId;
    if (req.user.isAdmin) {
      // Admins can scope to one user via ?userId=, or see everyone by
      // omitting the param. Validate it is a non-empty string when given.
      const q = typeof req.query.userId === 'string' ? req.query.userId.trim() : '';
      userId = q.length > 0 ? q : undefined;
    } else {
      // Non-admins are unconditionally locked to their own id.
      userId = req.user.userId;
    }

    const result = await orderService.getOrders(
      { status, userId },
      page,
      limit
    );

    res.json(result);
  } catch (error) {
    console.error('Error fetching orders:', error);
    res.status(500).json({ error: 'Failed to fetch orders' });
  }
});

// Get single order by ID with IDOR protection
router.get('/:id', authenticateToken, logAdminAccess('order'), [
  param('id').isUUID()
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { id } = req.params;
    const order = await orderService.getOrderDetails(id);

    if (!order) {
      return res.status(404).json({ error: 'Order not found' });
    }

    // SECURITY: IDOR Protection - Verify order belongs to authenticated user or user is admin
    if (order.user_id !== req.user.userId && !req.user.isAdmin) {
      return res.status(403).json({ error: 'Access denied to this order' });
    }

    // Make the order owner visible to the audit middleware so it can be logged
    // when an admin accesses another user's order.
    res.locals.resourceOwnerId = order.user_id;
    res.json(order);
  } catch (error) {
    console.error('Error fetching order:', error);
    res.status(500).json({ error: 'Failed to fetch order' });
  }
});

// Update order status (Admin only)
router.patch('/:id/status', authenticateToken, requireAdminMfa, [
  param('id').isUUID(),
  body('status').isIn(['PENDING', 'PROCESSING', 'SHIPPED', 'DELIVERED', 'CANCELLED', 'REFUNDED']),
  body('reason').optional().isString()
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { id } = req.params;
    const { status, reason } = req.body;
    const changedBy = req.user.userId;

    const result = await orderService.updateOrderStatus(id, status, changedBy, reason);

    res.json(result);
  } catch (error) {
    console.error('Error updating order status:', error);
    res.status(500).json({ error: error.message || 'Failed to update order status' });
  }
});

// Confirm payment.
//
// Two ways to prove the caller owns this order:
//   1. the confirmToken issued at order creation (works for guest checkout)
//   2. an authenticated session belonging to the order's user
// A payment intent id alone is NOT enough — it must match the intent we
// stored for THIS order.
router.post('/:id/confirm-payment', optionalAuth, [
  param('id').isUUID(),
  body('paymentIntentId').isString(),
  body('confirmToken').optional().isString()
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { id } = req.params;
    const { paymentIntentId, confirmToken } = req.body;

    const authorisedByToken = orderService.verifyConfirmToken(confirmToken, id);
    let authorisedBySession = false;
    if (!authorisedByToken && req.user) {
      const owner = await query('SELECT user_id FROM orders WHERE id = ?', [id]);
      authorisedBySession = owner.rows.length > 0 &&
        owner.rows[0].user_id === req.user.userId;
    }
    if (!authorisedByToken && !authorisedBySession) {
      return res.status(403).json({ error: 'Not authorised to confirm payment for this order' });
    }

    // The payment intent must be the one we created for this order.
    const intent = await query(
      'SELECT id FROM payments WHERE order_id = ? AND revolut_payment_id = ?',
      [id, paymentIntentId]
    );
    if (intent.rows.length === 0) {
      return res.status(400).json({ error: 'Payment intent does not match this order' });
    }

    // Confirm payment with Revolut
    const paymentResult = await revolutService.confirmPayment(paymentIntentId, null);

    // Update payment status
    await query(
      'UPDATE payments SET status = ? WHERE order_id = ? AND revolut_payment_id = ?',
      [paymentResult.status, id, paymentIntentId]
    );

    // Update order status if payment succeeded
    if (paymentResult.status === 'succeeded') {
      await orderService.updateOrderStatus(id, 'PROCESSING', null, 'Payment confirmed');
    }

    res.json({ status: paymentResult.status });
  } catch (error) {
    console.error('Payment confirmation error:', error);
    res.status(500).json({ error: error.message || 'Failed to confirm payment' });
  }
});

// Get order statistics (Admin only)
router.get('/admin/stats', authenticateToken, requireAdminMfa, async (req, res) => {
  try {
    const { dateFrom, dateTo } = req.query;
    const stats = await orderService.getOrderStats(dateFrom, dateTo);
    res.json(stats);
  } catch (error) {
    console.error('Error fetching order stats:', error);
    res.status(500).json({ error: 'Failed to fetch order statistics' });
  }
});

// Set tracking number for an order (Admin only)
router.post('/:id/tracking', authenticateToken, requireAdminMfa, [
  param('id').isUUID(),
  body('trackingNumber').isString().isLength({ min: 1 }),
  body('carrier').optional().isString()
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { id } = req.params;
    const { trackingNumber, carrier = 'ROYAL_MAIL' } = req.body;

    const result = await orderService.setTrackingNumber(id, trackingNumber, carrier);

    res.json({
      success: true,
      message: `Tracking number ${trackingNumber} set for order ${id}`,
      result
    });
  } catch (error) {
    console.error('Error setting tracking number:', error);
    res.status(500).json({ error: error.message || 'Failed to set tracking number' });
  }
});

// Get tracking information for an order
router.get('/:id/tracking', authenticateToken, [
  param('id').isUUID()
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { id } = req.params;

    // SECURITY: IDOR check — verify the order belongs to the caller (or they
    // are an admin) before returning tracking data. Same pattern as
    // GET /:id and POST /:id/tracking/refresh.
    const owner = await query('SELECT user_id FROM orders WHERE id = ?', [id]);
    if (owner.rows.length === 0) {
      return res.status(404).json({ error: 'Order not found' });
    }
    if (owner.rows[0].user_id !== req.user.userId && !req.user.isAdmin) {
      return res.status(403).json({ error: 'Access denied to this order' });
    }

    const trackingInfo = await orderService.getTrackingInfo(id);

    res.json(trackingInfo);
  } catch (error) {
    console.error('Error getting tracking info:', error);
    res.status(500).json({ error: error.message || 'Failed to get tracking information' });
  }
});

// Refresh tracking data for an order
router.post('/:id/tracking/refresh', authenticateToken, logAdminAccess('order_tracking_refresh'), [
  param('id').isUUID()
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { id } = req.params;

    // SECURITY: IDOR check — verify ownership before performing the write
    // (which costs us a Royal Mail API call) and the audit log entry.
    const owner = await query('SELECT user_id FROM orders WHERE id = ?', [id]);
    if (owner.rows.length === 0) {
      return res.status(404).json({ error: 'Order not found' });
    }
    if (owner.rows[0].user_id !== req.user.userId && !req.user.isAdmin) {
      return res.status(403).json({ error: 'Access denied to this order' });
    }
    res.locals.resourceOwnerId = owner.rows[0].user_id;

    const trackingData = await orderService.refreshTrackingData(id);

    res.json({
      success: true,
      message: 'Tracking data refreshed successfully',
      trackingData
    });
  } catch (error) {
    console.error('Error refreshing tracking data:', error);
    res.status(500).json({ error: 'Failed to refresh tracking data' });
  }
});

// Bulk update order status (Admin only)
router.post('/bulk/status', authenticateToken, requireAdminMfa, [
  body('orderIds').isArray(),
  body('status').isIn(['PENDING', 'PROCESSING', 'SHIPPED', 'DELIVERED', 'CANCELLED', 'REFUNDED']),
  body('reason').optional().isString()
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { orderIds, status, reason } = req.body;
    const changedBy = req.user.userId;

    const results = [];
    for (const orderId of orderIds) {
      try {
        const result = await orderService.updateOrderStatus(orderId, status, changedBy, reason);
        results.push({ orderId, success: true, result });
      } catch (error) {
        results.push({ orderId, success: false, error: error.message });
      }
    }

    const successCount = results.filter(r => r.success).length;
    const failureCount = results.filter(r => !r.success).length;

    res.json({
      success: true,
      message: `Updated ${successCount} orders successfully, ${failureCount} failed`,
      results
    });
  } catch (error) {
    console.error('Error in bulk status update:', error);
    res.status(500).json({ error: error.message || 'Failed to update order statuses' });
  }
});

// Get order analytics (Admin only)
router.get('/admin/analytics', authenticateToken, requireAdminMfa, async (req, res) => {
  try {
    const { period = '30' } = req.query;
    const days = parseInt(period);

    // Get comprehensive analytics
    const analytics = await orderService.getOrderAnalytics(days);

    res.json(analytics);
  } catch (error) {
    console.error('Error fetching order analytics:', error);
    res.status(500).json({ error: 'Failed to fetch order analytics' });
  }
});

// Send order notification (Admin only)
router.post('/:id/notify', authenticateToken, requireAdminMfa, [
  param('id').isUUID(),
  body('type').isIn(['status_update', 'shipping_update', 'delay_notification']),
  body('message').optional().isString()
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { id } = req.params;
    const { type, message } = req.body;

    const result = await orderService.sendOrderNotification(id, type, message);

    res.json({
      success: true,
      message: 'Order notification sent successfully',
      result
    });
  } catch (error) {
    console.error('Error sending order notification:', error);
    res.status(500).json({ error: error.message || 'Failed to send order notification' });
  }
});

// Get orders by status for dashboard (Admin only)
router.get('/admin/dashboard/:status', authenticateToken, requireAdminMfa, async (req, res) => {
  try {
    const { status } = req.params;
    const { limit = 10 } = req.query;

    const result = await orderService.getOrdersByStatus(status, parseInt(limit));

    res.json(result);
  } catch (error) {
    console.error('Error fetching orders by status:', error);
    res.status(500).json({ error: 'Failed to fetch orders by status' });
  }
});

module.exports = router;
module.exports = router;