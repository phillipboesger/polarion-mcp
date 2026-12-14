import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PROJECT, call, connectStdio, json } from './helpers.mjs';

test('stale work item updates are refused and fresh updates succeed', async (t) => {
  const first = await connectStdio();
  const second = await connectStdio();
  const created = await call(first, 'postWorkItems', { projectId: PROJECT, requestBody: { data: [{ type: 'workitems', attributes: { type: 'task', title: 'Overwrite guard live test' } }] } });
  assert.equal(created.isError, false, created.text);
  const workItemId = json(created.text).data[0].id.split('/').at(-1);
  t.after(async () => {
    if (workItemId) {
      const deleted = await call(first, 'deleteWorkItems', { projectId: PROJECT, requestBody: { data: [{ type: 'workitems', id: `${PROJECT}/${workItemId}` }] } });
      assert.equal(deleted.isError, false, deleted.text);
    }
    await Promise.all([first.close(), second.close()]);
  });
  const checked = async (client, name, args) => { const result = await call(client, name, args); assert.equal(result.isError, false, result.text); return result; };
  const scope = { projectId: PROJECT, workItemId };
  const read = async () => json((await checked(first, 'getWorkItem', { ...scope, fields: { workitems: 'updated' } })).text).data.attributes.updated;
  const patch = (title, expected_updated) => ({ ...scope, ...(expected_updated ? { expected_updated } : {}), requestBody: { data: { type: 'workitems', id: `${PROJECT}/${workItemId}`, attributes: { title } } } });
  const old = await read();
  await new Promise(resolve => setTimeout(resolve, 1100));
  await checked(second, 'patchWorkItem', patch('Changed by second client'));
  const fresh = await read();
  assert.notEqual(Date.parse(old), Date.parse(fresh), 'Polarion did not advance updated');
  const stale = await call(first, 'patchWorkItem', patch('Stale change', old));
  assert.equal(stale.isError, true); assert.match(stale.text, /changed in Polarion since you read it/);
  await checked(first, 'patchWorkItem', patch('Fresh change', fresh));
});
