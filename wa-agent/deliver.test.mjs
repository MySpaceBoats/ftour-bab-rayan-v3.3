import test from 'node:test';
import assert from 'node:assert/strict';
import { deliverBatch } from './deliver.mjs';

const mk = (over = {}) => {
  const calls = { sent: [], reports: [] };
  return { calls, deps: { send: async (m) => { calls.sent.push(m.id); }, report: async (b) => { calls.reports.push(b); }, sleep: async () => {}, ...over } };
};

test('send ok, /sent fails twice then succeeds: one send, never ok:false', async () => {
  let n = 0;
  const { calls, deps } = mk({ report: async (b) => { calls.reports.push(b); if (++n <= 2) throw new Error('500'); } });
  await deliverBatch(deps, [{ id: 1 }]);
  assert.deepEqual(calls.sent, [1]);
  assert.equal(calls.reports.length, 3);
  assert.ok(calls.reports.every((r) => r.ok === true));
});
test('/sent always fails: gives up after 5 tries, still no ok:false', async () => {
  const reports = [];
  await deliverBatch({ send: async () => {}, report: async (b) => { reports.push(b); throw new Error('x'); }, sleep: async () => {} }, [{ id: 1 }]);
  assert.equal(reports.length, 5);
  assert.ok(reports.every((r) => r.ok === true));
});
test('403 reports forbidden and returns the rest as pause', async () => {
  const { calls, deps } = mk({ send: async (m) => { if (m.id === 1) throw Object.assign(new Error('forbidden'), { output: { statusCode: 403 } }); } });
  await deliverBatch(deps, [{ id: 1 }, { id: 2 }, { id: 3 }]);
  assert.deepEqual(calls.reports, [
    { id: 1, ok: false, error: 'forbidden', forbidden: true },
    { id: 2, ok: false, error: 'pause' },
    { id: 3, ok: false, error: 'pause' },
  ]);
});
test('other send error: ok:false without forbidden, batch continues', async () => {
  const { calls, deps } = mk({ send: async (m) => { if (m.id === 1) throw new Error('boom'); } });
  await deliverBatch(deps, [{ id: 1 }, { id: 2 }]);
  assert.deepEqual(calls.reports, [{ id: 1, ok: false, error: 'boom' }, { id: 2, ok: true }]);
});
