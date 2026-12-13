import test from 'node:test'
import assert from 'node:assert/strict'
import { executeApiTool } from '../src/executor.js'
import { setProjectPolicy } from '../src/project-scope.js'
import { parsePolicy } from '../src/policy.js'
import { toolDefinitionMap } from '../src/tools.js'
import type { JsonObject } from '../src/types.js'

const base = 'https://example.test/polarion/rest/v1'
const doc = { projectId: 'A', spaceId: 'S', documentName: 'D' }
const file = Buffer.from('hello').toString('base64')

/** Runs the tool through the real executor and returns every request that would have left the server. */
async function run(tool: string, args: JsonObject): Promise<{ sent: string[]; text: string }> {
  const sent: string[] = []
  setProjectPolicy(parsePolicy('[{"project":"A","action":"allow"},{"project":"R","action":"readOnly"}]'))
  try {
    const result = await executeApiTool(tool, { ...toolDefinitionMap.get(tool)!, securityRequirements: [] }, args, {}, {
      minIntervalMs: 0, postMutationDelayMs: 0,
      httpClient: async config => { sent.push(`${config.method} ${config.url}`); return { data: {}, status: 201, statusText: 'Created', headers: {}, config: {} as never } },
    }, 100_000, base, false)
    return { sent, text: result.content.map(part => part.type === 'text' ? part.text : '').join('\n') }
  } finally { setProjectPolicy(undefined) }
}

async function refused(tool: string, args: JsonObject): Promise<void> {
  const label = `${tool} ${JSON.stringify(args)}`
  const { sent, text } = await run(tool, args)
  assert.deepEqual(sent, [], label)
  assert.match(text, /MCP_POLICY project scope/, label)
}

const metadata = (extra: JsonObject = {}) => ({ data: [{ type: 'workitem_attachments', attributes: { fileName: 'a.txt' }, ...extra }] })
const upload = (resource: unknown) => ({ projectId: 'A', workItemId: 'WI-1', requestBody: { resource, files: [file] } })

test('writes reaching another project send nothing upstream', async () => {
  for (const targetProjectId of ['R', 'B']) {
    await refused('copyDocument', { ...doc, requestBody: { targetProjectId } })
    await refused('branchDocument', { ...doc, requestBody: { targetProjectId } })
  }
  const good = { sourceDocument: 'A/S/D', targetProjectId: 'A' }
  for (const bad of [{ ...good, sourceDocument: 'B/S/D' }, { ...good, targetProjectId: 'B' }]) {
    for (const documentConfigurations of [[bad], [bad, good], [good, bad], [good, bad, good]]) {
      await refused('branchDocuments', { requestBody: { documentConfigurations } })
    }
  }
  await refused('postWorkItemAttachments', upload(metadata({ id: 'B/WI-1/a' })))
  await refused('postWorkItemAttachments', upload(metadata({ relationships: { author: { data: { type: 'workitems', id: 'B/WI-1' } } } })))
  await refused('postWorkItemAttachments', upload(JSON.stringify(metadata({ id: 'B/WI-1/a' }))))
  await refused('patchWorkItem', { projectId: 'A', workItemId: 'WI-1', requestBody: { data: { type: 'workitems', id: 'B/WI-1', attributes: { title: 'x' } } } })
  await refused('postLinkedWorkItems', { projectId: 'A', workItemId: 'WI-1', requestBody: { data: [{ type: 'linkedworkitems', attributes: { role: 'relates_to' }, relationships: { workItem: { data: { type: 'workitems', id: 'B/WI-2' } } } }] } })
  await refused('mergeDocumentToMaster', { ...doc })
})

test('dry runs apply the same project checks', async () => {
  const { sent, text } = await run('copyDocument', { ...doc, requestBody: { targetProjectId: 'B' }, dry_run: true })
  assert.deepEqual(sent, [])
  assert.match(text, /MCP_POLICY project scope/)
})

test('comment, attachment, copy and branch are sent within allowed projects', async () => {
  const cases: Array<[string, JsonObject]> = [
    ['postComments', { projectId: 'A', workItemId: 'WI-1', requestBody: { data: [{ type: 'workitem_comments', attributes: { text: { type: 'text/plain', value: 'B/WI-1' } } }] } }],
    ['postWorkItemAttachments', upload(metadata())],
    ['copyDocument', { ...doc, requestBody: { targetProjectId: 'A', targetSpaceId: 'S', targetDocumentName: 'Copy' } }],
    ['branchDocument', { ...doc, requestBody: { targetProjectId: 'A', targetDocumentName: 'Branch' } }],
    ['branchDocuments', { requestBody: { documentConfigurations: [{ sourceDocument: 'A/S/D', targetProjectId: 'A' }, { sourceDocument: 'R/S/D', targetProjectId: 'A' }] } }],
  ]
  for (const [tool, args] of cases) {
    const { sent, text } = await run(tool, args)
    assert.equal(sent.length, 1, `${tool}: ${text}`)
  }
})
