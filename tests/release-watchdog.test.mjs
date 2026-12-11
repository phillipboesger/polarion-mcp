import assert from 'node:assert/strict';
import test from 'node:test';
import { decide, isRecent, RELEASE_WORKFLOWS } from '../scripts/lib/release-watchdog.mjs';

let id = 0;
const run = (name, conclusion, extra = {}) => ({
  id: ++id, name, status: conclusion ? 'completed' : 'in_progress', conclusion: conclusion ?? null, run_attempt: 1, run_number: id, ...extra,
});
const all = (conclusion) => RELEASE_WORKFLOWS.map((n) => run(n, conclusion));

test('all green is healthy and does nothing', () => {
  const v = decide(all('success'));
  assert.deepEqual([v.healthy, v.rerun, v.alert, v.pending], [true, [], false, false]);
});

test('a first failure is rerun without an alert', () => {
  const runs = all('success');
  runs[0] = run('Release', 'failure');
  const v = decide(runs);
  assert.deepEqual([v.rerun, v.alert, v.failed], [[runs[0].id], false, ['Release']]);
});

test('a failed rerun alerts and keeps retrying until the attempts are used up', () => {
  const failing = run('Python package', 'failure', { run_attempt: 2 });
  const v = decide([...all('success').slice(0, 2), failing]);
  assert.equal(v.alert, true);
  assert.deepEqual(v.rerun, [failing.id]);
  const last = run('Python package', 'failure', { run_attempt: 8 });
  const w = decide([last]);
  assert.deepEqual([w.alert, w.rerun], [true, []]);
});

test('MCP Registry waits for a successful Release', () => {
  const rel = run('Release', 'failure');
  const reg = run('MCP Registry', 'failure');
  assert.deepEqual(decide([rel, reg]).rerun, [rel.id]);
  const ok = run('Release', 'success');
  assert.deepEqual(decide([ok, reg]).rerun, [reg.id]);
});

test('running or missing workflows are pending, not failed', () => {
  const v = decide([run('Release', null)]);
  assert.deepEqual([v.pending, v.healthy, v.rerun, v.alert], [true, false, [], false]);
});

test('only the newest run of a workflow counts', () => {
  const old = run('Release', 'failure');
  const fresh = run('Release', 'success');
  assert.deepEqual(decide([old, fresh]).failed, []);
});

test('old tags are ignored', () => {
  const now = Date.parse('2026-12-11T00:00:00Z');
  assert.equal(isRecent(Date.parse('2026-12-05T00:00:00Z'), now), true);
  assert.equal(isRecent(Date.parse('2026-11-01T00:00:00Z'), now), false);
});
