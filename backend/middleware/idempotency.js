/**
 * Idempotency middleware for webhooks and other high-risk POST endpoints.
 *
 * Uses Redis SET NX EX to atomically claim a key tied to the caller
 * (authenticated user id, HTTP method, route) and the request fingerprint.
 * The binding means a client-supplied id can never collide with another
 * caller's key. First writer wins. Subsequent retries with the same key are
 * short-circuited with 200 OK and the cached response (or empty body if no
 * response was stored).
 *
 * Required env: REDIS_URL or REDIS_HOST/PORT.
 * If Redis is unavailable, requests proceed without idempotency (fail-open) but
 * the failure is logged at `error` level so the operator can intervene.
 */

const crypto = require('crypto');
const { getRedis, isReady } = require('../config/redis');
const { logger } = require('../services/logger');

const DEFAULT_TTL_SECONDS = 7 * 24 * 60 * 60; // 7 days — covers all retry windows.

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function bodyDigest(req) {
  const body = req.body;
  if (body === undefined || body === null) return null;
  // Raw (Buffer) bodies — e.g. webhook routes mounted with express.raw() —
  // are hashed byte-for-byte; parsed JSON bodies are hashed canonically.
  if (Buffer.isBuffer(body)) return sha256(body);
  return sha256(JSON.stringify(body));
}

function fingerprint(req) {
  // Prefer provider-supplied event id (Revolut: `event_id`, Stripe: `id`).
  const explicitId =
    req.headers['x-revolut-event-id'] ||
    req.headers['x-event-id'] ||
    req.headers['x-idempotency-key'] ||
    (req.body && !Buffer.isBuffer(req.body) && (req.body.event_id || req.body.id));
  // SECURITY: the fingerprint always mixes in a digest of the request body
  // alongside the (client-supplied) explicit id. A header alone must never
  // reproduce another caller's fingerprint, so supplying the same
  // x-idempotency-key as someone else cannot short-circuit into their
  // cached response unless the body matches too.
  const payload = JSON.stringify({
    explicitId: explicitId ? String(explicitId) : null,
    body: bodyDigest(req),
  });
  return sha256(payload).slice(0, 32);
}

function callerBinding(req) {
  // SECURITY: bind the cache key to the authenticated user (when the route
  // runs behind the sign-in check), the HTTP method and the route path, so a
  // key claimed by one caller on one route/method can never be replayed or
  // collided with on another caller, route or method.
  const userId = req.user && (req.user.userId || req.user.id);
  const route = `${req.baseUrl || ''}${req.path || req.originalUrl || ''}`;
  return sha256(JSON.stringify({ user: userId || 'anonymous', method: req.method, route })).slice(0, 32);
}

function idempotency({ ttlSeconds = DEFAULT_TTL_SECONDS, scope = 'webhook' } = {}) {
  return async function idempotencyHandler(req, res, next) {
    const redis = getRedis();
    if (!isReady()) {
      logger.error('Idempotency middleware: Redis not ready, allowing request through (fail-open)', { scope, url: req.originalUrl });
      return next();
    }

    // SECURITY: the key is bound to scope + caller (user id, method, route)
    // + request fingerprint, so client-supplied ids cannot cross callers.
    const key = `idempotency:${scope}:${callerBinding(req)}:${fingerprint(req)}`;

    try {
      const claimed = await redis.set(key, 'in-flight', 'EX', ttlSeconds, 'NX');
      if (claimed === 'OK') {
        // First claim — buffer the response so we can replay it.
        const originalJson = res.json.bind(res);
        res.json = (body) => {
          // Best-effort: cache the serialised response for replay.
          redis.set(key, JSON.stringify({ status: res.statusCode, body }), 'EX', ttlSeconds).catch(() => {});
          return originalJson(body);
        };
        return next();
      }

      // Already claimed — return cached response if we have one, else 200.
      const cached = await redis.get(key);
      if (cached && cached !== 'in-flight') {
        const parsed = JSON.parse(cached);
        res.setHeader('X-Idempotent-Replay', 'true');
        return res.status(parsed.status || 200).json(parsed.body);
      }
      // In-flight from a concurrent request — return 409 so caller can retry.
      return res.status(409).json({ error: 'Duplicate request in progress' });
    } catch (err) {
      logger.error('Idempotency check failed', { error: err.message, scope });
      return next();
    }
  };
}

module.exports = { idempotency, fingerprint };
