import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PROJECT, call, connectStdio, json } from './helpers.mjs';

test('Markdown work item and comment round trip', async (t) => {
  const client = await connectStdio();
  const createdIds = [];
  t.after(async () => {
    for (const id of createdIds) {
      const deleted = await call(client, 'deleteWorkItems', { projectId: PROJECT, requestBody: { data: [{ type: 'workitems', id: `${PROJECT}/${id}` }] } });
      assert.equal(deleted.isError, false, deleted.text);
    }
    await client.close();
  });
  const checked = async (name, args) => {
    const result = await call(client, name, args);
    assert.equal(result.isError, false, result.text);
    return json(result.text);
  };
  const created = await checked('postWorkItems', { projectId: PROJECT, requestBody: { data: [{ type: 'workitems', attributes: { type: 'task', title: 'Markdown input live test', description: { type: 'text/markdown', value: '| A | B |\n| - | - |\n| 1 | 2 |\n\n```\ncode\n```' } } }] } });
  const id = created.data[0].id.split('/').at(-1);
  createdIds.push(id);
  const scope = { projectId: PROJECT, workItemId: id };
  const item = await checked('getWorkItem', { ...scope, fields: { workitems: 'description' } });
  assert.match(item.data.attributes.description.value, /<table/);
  assert.match(item.data.attributes.description.value, /<code/);
  await checked('postComments', { ...scope, requestBody: { data: [{ type: 'workitem_comments', attributes: { text: { type: 'text/markdown', value: '**Markdown comment**' } } }] } });
  const comments = await checked('getComments', { ...scope, fields: { workitem_comments: '@all' } });
  assert.ok(comments.data.some(item => item.attributes?.text?.value?.includes('Markdown comment')));
});
