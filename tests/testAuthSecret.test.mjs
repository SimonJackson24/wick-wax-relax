import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const scriptPath = path.join(__dirname, '..', 'backend', 'test-auth.js');

/**
 * Regression test: backend/test-auth.js must never print the JWT signing
 * secret to standard output. If it does, anyone who can read the console or
 * captured logs can forge valid tokens for any user.
 */
test('test-auth.js does not log the JWT signing secret', () => {
  const source = readFileSync(scriptPath, 'utf8');

  // No console.log call may reference the secret value. \bsecret\b is
  // case-sensitive and word-bounded, so it matches the bare `secret`
  // variable (and the old 'Using secret:' label) but not JWT_SECRET.
  const loggingCalls = source.match(/console\.log\([^)]*\)/g) || [];
  for (const call of loggingCalls) {
    assert.ok(
      !/\bsecret\b/i.test(call),
      `test-auth.js logs the JWT secret: ${call}`
    );
  }

  // The safe behaviour must remain: the script still reports whether the
  // secret is configured, as a boolean only.
  assert.match(source, /JWT_SECRET from env/);
});
