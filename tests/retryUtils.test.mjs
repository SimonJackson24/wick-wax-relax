import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const RetryUtils = require('../backend/utils/retryUtils.js');

test('withRetry returns the result once the function succeeds', async () => {
  let calls = 0;
  const result = await RetryUtils.withRetry(
    async () => {
      calls += 1;
      if (calls < 3) throw new Error('transient');
      return 'ok';
    },
    { maxRetries: 5, baseDelay: 1 }
  );
  assert.equal(result, 'ok');
  assert.equal(calls, 3);
});

test('withRetry throws after exhausting maxRetries', async () => {
  let calls = 0;
  await assert.rejects(
    RetryUtils.withRetry(
      async () => {
        calls += 1;
        throw new Error('always fails');
      },
      { maxRetries: 2, baseDelay: 1 }
    ),
    /always fails/
  );
  // initial attempt + 2 retries = 3 calls
  assert.equal(calls, 3);
});

test('withRetry does not retry when retryCondition rejects the error', async () => {
  let calls = 0;
  await assert.rejects(
    RetryUtils.withRetry(
      async () => {
        calls += 1;
        const err = new Error('fatal');
        err.fatal = true;
        throw err;
      },
      {
        maxRetries: 5,
        baseDelay: 1,
        retryCondition: (error) => !error.fatal,
      }
    ),
    /fatal/
  );
  assert.equal(calls, 1);
});

test('isRetryableError classifies network, 5xx and 429 errors as retryable', () => {
  assert.equal(RetryUtils.isRetryableError({ code: 'ECONNRESET' }), true);
  assert.equal(RetryUtils.isRetryableError({ code: 'ETIMEDOUT' }), true);
  assert.equal(RetryUtils.isRetryableError({ response: { status: 503 } }), true);
  assert.equal(RetryUtils.isRetryableError({ response: { status: 429 } }), true);
  assert.equal(RetryUtils.isRetryableError({ response: { status: 400 } }), false);
  assert.equal(RetryUtils.isRetryableError(new Error('plain')), false);
});

test('circuit breaker opens after the failure threshold and fails fast', async () => {
  let calls = 0;
  const breaker = RetryUtils.createCircuitBreaker(
    async () => {
      calls += 1;
      throw new Error('down');
    },
    { failureThreshold: 2, recoveryTimeout: 60000 }
  );

  await assert.rejects(breaker(), /down/);
  await assert.rejects(breaker(), /down/);
  // Circuit is now OPEN: the wrapped function must not be called again.
  await assert.rejects(breaker(), /Circuit breaker is OPEN/);
  assert.equal(calls, 2);
});

test('circuit breaker passes results through while closed', async () => {
  const breaker = RetryUtils.createCircuitBreaker(async (x) => x * 2, {
    failureThreshold: 5,
  });
  assert.equal(await breaker(21), 42);
});
