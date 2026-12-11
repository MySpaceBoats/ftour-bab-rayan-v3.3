import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { authSnapshot } from './auth-hash.mjs';

const tmp = () => mkdtempSync(join(tmpdir(), 'wa-auth-'));

test('empty dir has no creds', () => {
  const d = tmp();
  assert.equal(authSnapshot(d).hasCreds, false);
  rmSync(d, { recursive: true });
});
test('creds.json -> hasCreds, stable hash; changed key file -> new hash', () => {
  const d = tmp();
  writeFileSync(join(d, 'creds.json'), '{"a":1}');
  const a = authSnapshot(d);
  assert.equal(a.hasCreds, true);
  assert.equal(authSnapshot(d).hash, a.hash);
  writeFileSync(join(d, 'pre-key-1.json'), 'k1');
  const b = authSnapshot(d);
  writeFileSync(join(d, 'pre-key-1.json'), 'k2');
  assert.notEqual(authSnapshot(d).hash, b.hash);
  assert.notEqual(b.hash, a.hash);
  rmSync(d, { recursive: true });
});
test('missing dir does not throw', () => {
  assert.equal(authSnapshot(join(tmpdir(), 'wa-nope-' + Date.now())).hasCreds, false);
});
