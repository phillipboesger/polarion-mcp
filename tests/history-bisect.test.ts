import test from 'node:test';
import assert from 'node:assert/strict';
import { findHead, smallestTrue, ReadBudget, ReadBudgetExceeded } from '../src/history-bisect.js';

test('smallestTrue handles boundaries and absent matches', async () => {
  assert.equal(await smallestTrue(1, 10, async n => n >= 6), 6);
  assert.equal(await smallestTrue(1, 1, async () => true), 1);
  assert.equal(await smallestTrue(1, 10, async () => false), undefined);
  assert.equal(await smallestTrue(2, 1, async () => true), undefined);
});
test('findHead finds small, late and absent project windows', async () => {
  for (const [created, head] of [[1, 3], [1, 37], [70, 90]] as const) assert.equal(await findHead(async n => n >= created && n <= head), head);
  assert.equal(await findHead(async () => false), undefined);
});
test('read budget permits exactly 400 reads', () => {
  const budget = new ReadBudget(); for (let i = 0; i < 400; i++) budget.use();
  assert.throws(() => budget.use(), ReadBudgetExceeded);
});
