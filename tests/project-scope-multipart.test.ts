import test from 'node:test'
import assert from 'node:assert/strict'
import FormData from 'form-data'
import { checkProjectEgress, setProjectPolicy } from '../src/project-scope.js'
import { parsePolicy } from '../src/policy.js'
import { toolDefinitionMap } from '../src/tools.js'

const base = 'https://example.test/polarion/rest/v1'

function sendRaw(tool: string, data: Buffer, headers: Record<string, string>): void {
  const definition = toolDefinitionMap.get(tool)!
  const path = definition.pathTemplate.replace(/\{projectId\}/g, 'A').replace(/\{[^}]+\}/g, 'x')
  checkProjectEgress({ url: base + path, method: definition.method, data, headers }, { tool, apiBaseUrl: base, body: data, dryRun: false })
}

function send(tool: string, parts: Array<[string, string | Buffer]>): void {
  const form = new FormData()
  for (const [name, value] of parts) form.append(name, value, Buffer.isBuffer(value) ? { filename: 'a "b"\r\n.txt' } : {})
  sendRaw(tool, form.getBuffer(), form.getHeaders() as Record<string, string>)
}

const resource = (data: unknown): [string, string] => ['resource', JSON.stringify({ data })]
const item = (extra: Record<string, unknown> = {}) => ({ type: 'workitem_attachments', attributes: { fileName: 'a.txt' }, ...extra })
const file = (name = 'files'): [string, Buffer] => [name, Buffer.from('B/WI-1 --not-inspected\r\n--x')]

function scoped(run: () => void): void {
  setProjectPolicy(parsePolicy('[{"project":"A","action":"allow"}]'))
  try { run() } finally { setProjectPolicy(undefined) }
}

test('multipart metadata is classified like a body and file contents are not inspected', () => scoped(() => {
  assert.doesNotThrow(() => send('postWorkItemAttachments', [resource([item({ lid: 'one' })]), file(), file()]))
  assert.doesNotThrow(() => send('postWorkItemAttachments', [file()]))
  assert.doesNotThrow(() => send('patchWorkItemAttachment', [resource(item({ id: 'A/x/a' })), file('content')]))
  assert.doesNotThrow(() => send('importWordDocument', [file('file'), ['parameters', JSON.stringify({ documentName: 'D', title: 'T', documentType: 'generic' })]]))
  const bad: Array<[string, Array<[string, string | Buffer]>]> = [
    ['postWorkItemAttachments', [resource([item({ id: 'B/WI-1/a' })]), file()]],
    ['postWorkItemAttachments', [resource([item({ relationships: { author: { data: { type: 'workitems', id: 'B/WI-1' } } } })]), file()]],
    ['postWorkItemAttachments', [resource([item({ attributes: { fileName: 'a', targetProjectId: 'B' } })]), file()]],
    ['postWorkItemAttachments', [resource([item({ lid: { id: 'B' } })]), file()]],
    ['postWorkItemAttachments', [resource([item()]), resource([item()]), file()]],
    ['postWorkItemAttachments', [['resource', '{"data":[{"type":"workitem_attachments","id":"B/x/a","id":"A/x/a"}]}']]],
    ['postWorkItemAttachments', [['resource', 'not json']]],
    ['postWorkItemAttachments', [['resource', '{}']]],
    ['postWorkItemAttachments', [['resource', Buffer.from('{"data":[]}')]]],
    ['postWorkItemAttachments', [file('other')]],
    ['postWorkItemAttachments', [['targetProjectId', 'B']]],
    ['postWorkItemAttachments', [['files', 'text']]],
    ['importWordDocument', [['parameters', '{"documentName":"D","targetProjectId":"B"}']]],
    ['importWordDocument', [['parameters', '{"documentName":"B/S/D"}']]],
    ['importWordDocument', [['parameters', '[]']]],
    ['importWordDocument', [resource([item()])]],
    ['postGlobalIcons', [file()]],
    ['updateAvatar', [file('file')]],
  ]
  for (const [tool, parts] of bad) assert.throws(() => send(tool, parts), JSON.stringify(parts.map(part => [part[0], String(part[1])])))
}))

test('malformed multipart and string bodies are refused', () => scoped(() => {
  const header = { 'content-type': 'multipart/form-data; boundary=x' }
  const part = '--x\r\nContent-Disposition: form-data; name="files"; filename="a"\r\n\r\nz\r\n'
  assert.doesNotThrow(() => sendRaw('postWorkItemAttachments', Buffer.from(`${part}--x--\r\n`), header))
  for (const raw of ['', 'junk', part, `junk${part}--x--\r\n`, `${part}--x--\r\njunk`, `--x\r\nContent-Disposition: form-data; name="files"\r\nX-Other: 1\r\n\r\nz\r\n--x--\r\n`, '--x--\r\n']) {
    assert.throws(() => sendRaw('postWorkItemAttachments', Buffer.from(raw), header), raw)
  }
  assert.throws(() => sendRaw('postWorkItemAttachments', Buffer.from(`${part}--x--\r\n`), {}))
  assert.throws(() => sendRaw('patchWorkItem', Buffer.from(`${part}--x--\r\n`), header))
  assert.throws(() => sendRaw('importXUnitTestResults', Buffer.from('<testsuite/>'), { 'content-type': 'application/octet-stream' }))
}))
