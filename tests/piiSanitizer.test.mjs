import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { sanitize, redactString, REDACTED } = require('../backend/middleware/piiSanitizer.js');

test('sanitize redacts known PII keys but keeps other fields', () => {
  const out = sanitize({
    email: 'shop@example.com',
    password: 'hunter2',
    card_number: '4111111111111111',
    note: 'hello',
  });
  assert.equal(out.password, REDACTED);
  assert.equal(out.card_number, REDACTED);
  // Email addresses inside string values are redacted, domain preserved.
  assert.equal(out.email, '[REDACTED]@example.com');
  assert.equal(out.note, 'hello');
});

test('sanitize recurses into nested objects and arrays', () => {
  const out = sanitize({
    user: { profile: { refresh_token: 'abc', city: 'Leeds' } },
    items: [{ cvv: '123' }],
  });
  assert.equal(out.user.profile.refresh_token, REDACTED);
  assert.equal(out.user.profile.city, 'Leeds');
  assert.equal(out.items[0].cvv, REDACTED);
});

test('sanitize stops at the depth limit', () => {
  let deep = { leaf: 'x' };
  for (let i = 0; i < 12; i += 1) deep = { nested: deep };
  const out = sanitize(deep);
  // Walk down: at some point the value becomes the depth-limit marker.
  let node = out;
  let hitLimit = false;
  while (node && typeof node === 'object') {
    if (node.nested === '[depth-limit]') {
      hitLimit = true;
      break;
    }
    node = node.nested;
  }
  assert.equal(hitLimit, true);
});

test('redactString masks emails but preserves the domain', () => {
  const out = redactString('contact john.doe@example.com please');
  assert.equal(out, 'contact [REDACTED]@example.com please');
});

test('redactString masks JWT-shaped tokens', () => {
  const jwt =
    'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc123def456ghi789jkl';
  const out = redactString(`token: ${jwt} end`);
  assert.ok(!out.includes('eyJhbGci'));
  assert.ok(out.includes(REDACTED));
});

test('redactString masks bearer tokens', () => {
  const out = redactString('Authorization: Bearer abcdefghijklmnopqrst');
  assert.equal(out, 'Authorization: Bearer [REDACTED]');
});

test('redactString masks long digit runs (card-like numbers)', () => {
  const out = redactString('paid with 4111 1111 1111 1111 today');
  assert.ok(!out.includes('4111'));
  assert.ok(out.includes(REDACTED));
});

test('redactString leaves ordinary text and short numbers alone', () => {
  const input = 'Order #1234 shipped to Leeds on 12/05';
  assert.equal(redactString(input), input);
});

test('sanitize passes through numbers, booleans and null', () => {
  assert.equal(sanitize(42), 42);
  assert.equal(sanitize(true), true);
  assert.equal(sanitize(null), null);
  assert.equal(sanitize(undefined), undefined);
});
