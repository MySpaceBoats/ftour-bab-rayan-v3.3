import test from 'node:test';
import assert from 'node:assert/strict';
import { hasTag, pushContext, takeContext } from './context.mjs';

test('12 untagged then tagged: last 10 untagged, without the tagged one', () => {
  const b = new Map();
  for (let i = 1; i <= 12; i++) pushContext(b, 'g', `m${i}`);
  const ctx = takeContext(b, 'g');
  assert.deepEqual(ctx, ['m3', 'm4', 'm5', 'm6', 'm7', 'm8', 'm9', 'm10', 'm11', 'm12']);
  assert.ok(!ctx.includes('#mrjar go'));
});
test('groups are isolated', () => {
  const b = new Map();
  pushContext(b, 'a', 'x'); pushContext(b, 'b', 'y');
  assert.deepEqual(takeContext(b, 'a'), ['x']);
  assert.deepEqual(takeContext(b, 'b'), ['y']);
  assert.deepEqual(takeContext(b, 'none'), []);
});
test('2000-char text truncated to 500', () => {
  const b = new Map();
  pushContext(b, 'g', 'x'.repeat(2000));
  assert.equal(takeContext(b, 'g')[0].length, 500);
});
test('takeContext returns a copy', () => {
  const b = new Map();
  pushContext(b, 'g', 'x');
  takeContext(b, 'g').push('evil');
  assert.deepEqual(takeContext(b, 'g'), ['x']);
});
test('21st group evicts the oldest', () => {
  const b = new Map();
  for (let i = 1; i <= 21; i++) pushContext(b, `g${i}`, 't');
  assert.equal(b.size, 20);
  assert.deepEqual(takeContext(b, 'g1'), []);
  assert.deepEqual(takeContext(b, 'g21'), ['t']);
});
test('hasTag', () => {
  for (const t of ['#MrJar', '  #mrjar ok', 'salut\n#mrjar x']) assert.ok(hasTag(t), t);
  for (const t of ['#mrjarvis', 'x#mrjar', 'mrjar']) assert.ok(!hasTag(t), t);
});
