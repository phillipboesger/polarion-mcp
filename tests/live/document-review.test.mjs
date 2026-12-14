// Creates a disposable LiveDoc in LIVE_PROJECT. Polarion exposes no document
// deletion tool, so remove the uniquely named document manually after the run.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { PROJECT, call, connectStdio, json } from './helpers.mjs'

test('document review comments persist on a LiveDoc and its Work Item', async t => {
  const client = await connectStdio()
  let workItemId = ''
  t.after(async () => {
    try {
      if (workItemId) {
        const removed = await call(client, 'deleteWorkItems', { projectId: PROJECT, requestBody: { data: [{ type: 'workitems', id: `${PROJECT}/${workItemId}` }] } })
        assert.equal(removed.isError, false, removed.thrown || removed.text)
      }
    } finally { await client.close() }
  })
  const checked = async (name, args) => {
    const result = await call(client, name, args)
    assert.equal(result.isError, false, result.thrown || result.text)
    return json(result.text)
  }
  const tag = randomUUID()
  const spaceId = '_default'
  const created = await checked('postDocuments', { projectId: PROJECT, spaceId, requestBody: { data: [{ type: 'documents', attributes: { moduleName: `mcp-review-${tag}`, title: `MCP review ${tag}` } }] } })
  const documentName = created.data[0].id.split('/').at(-1)
  const doc = { projectId: PROJECT, spaceId, documentName }
  const item = await checked('postWorkItems', { projectId: PROJECT, requestBody: { data: [{ type: 'workitems', attributes: { type: 'task', title: `MCP review ${tag}` } }] } })
  workItemId = item.data[0].id.split('/').at(-1)
  await checked('moveWorkItemsToDocument', { projectId: PROJECT, requestBody: { targetDocument: `${PROJECT}/${spaceId}/${documentName}`, workItemGroups: [{ workItemIds: [`${PROJECT}/${workItemId}`] }] } })
  const work = { projectId: PROJECT, workItemId }
  const prefix = `[AI review ${new Date().toISOString().slice(0, 10)}]`
  const body = (type, value) => ({ data: [{ type, attributes: { text: { type: 'text/plain', value } } }] })
  const docText = `${prefix} Document finding ${tag}`
  const itemText = `${prefix} Work Item finding ${tag}`
  await checked('postDocumentComments', { ...doc, requestBody: body('document_comments', docText) })
  await checked('postComments', { ...work, requestBody: body('workitem_comments', itemText) })
  const docComments = await checked('getDocumentComments', { ...doc, fields: { document_comments: '@all' } })
  const itemComments = await checked('getComments', { ...work, fields: { workitem_comments: '@all' } })
  assert.ok(docComments.data.some(comment => comment.attributes?.text?.value?.includes(docText)))
  assert.ok(itemComments.data.some(comment => comment.attributes?.text?.value?.includes(itemText)))
})
