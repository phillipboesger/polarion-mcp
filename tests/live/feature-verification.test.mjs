import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const configured = Boolean(process.env.LIVE_API_BASE_URL && process.env.LIVE_PAT)

test('live audit, restrictions and verified Code Mode patch', { skip: !configured && 'LIVE_API_BASE_URL and LIVE_PAT are required' }, async t => {
  const { PROJECT, PAT, call, connectStdio, json } = await import('./helpers.mjs')
  const dir = await mkdtemp(join(tmpdir(), 'mcp-live-audit-'))
  const path = join(dir, 'audit.jsonl')
  const client = await connectStdio({ MCP_AUDIT_LOG: path })
  let id = ''
  const clients = [client]
  t.after(async () => {
    try {
      if (id) {
        const result = await call(client, 'deleteWorkItems', { projectId: PROJECT, requestBody: { data: [{ type: 'workitems', id: `${PROJECT}/${id}` }] } })
        assert.equal(result.isError, false, result.text || result.thrown)
      }
    } finally {
      await Promise.all(clients.map(c => c.close()))
      await rm(dir, { recursive: true, force: true })
    }
  })
  const checked = async (c, name, args) => {
    const result = await call(c, name, args)
    assert.equal(result.isError, false, result.text || result.thrown)
    return result
  }
  const original = 'Live audit private title'
  const created = await checked(client, 'postWorkItems', { projectId: PROJECT, requestBody: { data: [{ type: 'workitems', attributes: { type: 'task', title: original } }] } })
  id = json(created.text).data[0].id.split('/').at(-1)
  const scope = { projectId: PROJECT, workItemId: id }
  const patch = title => ({ ...scope, requestBody: { data: { type: 'workitems', id: `${PROJECT}/${id}`, attributes: { title } } } })
  const readTitle = async () => json((await checked(client, 'getWorkItem', { ...scope, fields: { workitems: 'title' } })).text).data.attributes.title
  const log = await readFile(path, 'utf8')
  assert.ok(log.trim().split('\n').every(line => JSON.parse(line).tool))
  assert.ok(!log.includes(PAT) && !log.includes(original))
  for (const env of [{ MCP_TOOLS: 'getWorkItem' }, { MCP_READ_ONLY: 'true' }]) {
    const restricted = await connectStdio(env)
    clients.push(restricted)
    assert.equal((await call(restricted, 'patchWorkItem', patch('forbidden'))).isError, true)
    assert.equal(await readTitle(), original)
  }
  const blocked = await connectStdio({ MCP_AUDIT_LOG: path, MCP_POLICY: '[{"tool":"patchWorkItem","action":"block"}]' })
  clients.push(blocked)
  assert.equal((await call(blocked, 'patchWorkItem', patch('forbidden'))).isError, true)
  assert.equal(await readTitle(), original)
  const refused = (await readFile(path, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  assert.ok(refused.some(entry => entry.tool === 'patchWorkItem' && entry.outcome === 'denied'))
  const code = await connectStdio({ MCP_MODE: 'code' })
  clients.push(code)
  const result = await checked(code, 'execute', { code: `return await polarion.patchWorkItem(${JSON.stringify(patch('Live verified code patch'))});` })
  assert.equal(JSON.parse(result.text).result.verification.status, 'verified')
  assert.equal(await readTitle(), 'Live verified code patch')
})
