import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, stat, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { createFileAuditSink, parseAuditLogPath } from '../src/audit-file.js'
import type { AuditEvent } from '../src/extensions.js'
import { createPolarionServer } from '../src/server.js'
import { registerVirtualTool } from '../src/virtual-tools.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'

const TOKEN = 'request-secret-token'

// Direct composite calls need the full catalogue; code mode exposes only search and execute.
process.env.MCP_MODE = 'full'

function event(overrides: Partial<AuditEvent> = {}): AuditEvent {
  return {
    timestamp: '2026-12-12T10:00:00.000Z', correlationId: 'c-1', tool: 'deleteWorkItems',
    argsHash: 'a'.repeat(64), userIdHash: 'u'.repeat(64), outcome: 'success', durationMs: 5, ...overrides,
  }
}

async function tempRoot(): Promise<string> {
  return mkdtemp(path.join(tmpdir(), 'audit-file-'))
}

test('parseAuditLogPath treats unset and blank as off and trims the path', () => {
  assert.equal(parseAuditLogPath(undefined), undefined)
  assert.equal(parseAuditLogPath(''), undefined)
  assert.equal(parseAuditLogPath('   '), undefined)
  assert.equal(parseAuditLogPath(' /var/log/audit.jsonl '), '/var/log/audit.jsonl')
})

test('the file sink appends one JSON line per event, metadata only', async () => {
  const root = await tempRoot()
  try {
    const file = path.join(root, 'audit.jsonl')
    const sink = createFileAuditSink({ path: file })
    await sink.record(event({ dryRun: true, project: 'PROJ', caller: 'scope-1' }))
    await sink.record(event({ tool: 'getProjects', outcome: 'error', correlationId: 'c-2' }))
    const lines = (await readFile(file, 'utf8')).trimEnd().split('\n')
    assert.equal(lines.length, 2)
    const first = JSON.parse(lines[0])
    assert.equal(first.tool, 'deleteWorkItems')
    assert.equal(first.outcome, 'success')
    assert.equal(first.dryRun, true)
    assert.equal(first.project, 'PROJ')
    assert.equal(first.caller, 'scope-1')
    assert.equal(first.argsHash, 'a'.repeat(64))
    assert.equal(first.timestamp, '2026-12-12T10:00:00.000Z')
    assert.equal(JSON.parse(lines[1]).dryRun, undefined)
    assert.equal(JSON.parse(lines[1]).project, undefined)
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('a failing sink never rejects the record and warns only once', async () => {
  const root = await tempRoot()
  try {
    const warnings: string[] = []
    const sink = createFileAuditSink({ path: path.join(root, 'missing-dir', 'audit.jsonl'), logger: { warn: (message: string) => warnings.push(message) } })
    await sink.record(event())
    await sink.record(event({ correlationId: 'c-2' }))
    assert.equal(warnings.length, 1)
    assert.match(warnings[0], /MCP_AUDIT_LOG/)
    assert.match(warnings[0], /missing-dir/)
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('the pipeline audits every call to the file sink with metadata and without bodies', async () => {
  const root = await tempRoot()
  const unregister = registerVirtualTool({
    name: 'audit_probe', title: 'Audit probe', description: 'Probe', inputSchema: { type: 'object' },
    annotations: { readOnlyHint: true }, toolset: 'composites', handler: () => ({ content: [{ type: 'text', text: 'ok' }] }),
  })
  const unregisterFailing = registerVirtualTool({
    name: 'audit_failing', title: 'Audit failing', description: 'Failing probe', inputSchema: { type: 'object' },
    annotations: { readOnlyHint: true }, toolset: 'composites', handler: () => { throw new Error('probe failure') },
  })
  const file = path.join(root, 'audit.jsonl')
  try {
    const server = createPolarionServer({ apiBaseUrl: 'http://127.0.0.1:1/polarion/rest/v1', extensions: { auditSink: createFileAuditSink({ path: file }) } })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'audit-test', version: '1' })
    await server.connect(serverTransport)
    await client.connect(clientTransport)
    await client.callTool({ name: 'audit_probe', arguments: { project: 'PROJ', secretValue: 'do-not-store', dry_run: 'true' } })
    await client.callTool({ name: 'audit_failing', arguments: {} })
    await client.close()
    const lines = (await readFile(file, 'utf8')).trimEnd().split('\n')
    assert.equal(lines.length, 2)
    const probe = JSON.parse(lines[0])
    assert.equal(probe.tool, 'audit_probe')
    assert.equal(probe.outcome, 'success')
    assert.equal(probe.dryRun, true)
    assert.equal(probe.project, 'PROJ')
    assert.ok(probe.argsHash)
    assert.ok(probe.userIdHash)
    const unknown = JSON.parse(lines[1])
    assert.equal(unknown.tool, 'audit_failing')
    assert.equal(unknown.outcome, 'error')
    assert.equal(unknown.project, undefined)
    // Metadata only: no argument values, no token material.
    const text = (await readFile(file, 'utf8')).replace(/\\u0022/g, '')
    assert.equal(text.includes('do-not-store'), false)
    assert.equal(text.includes(TOKEN), false)
    assert.equal(text.includes('secretValue'), false)
  } finally {
    unregister()
    unregisterFailing()
    await rm(root, { recursive: true, force: true })
  }
})

test('the stdio entry writes tool calls to MCP_AUDIT_LOG', async () => {
  const root = await tempRoot()
  try {
    await mkdir(root, { recursive: true })
    const file = path.join(root, 'audit.jsonl')
    const child = spawn(process.execPath, ['build-tests/src/index.js'], {
      env: { ...process.env, BEARER_TOKEN: TOKEN, MCP_MODE: 'full', MCP_AUDIT_LOG: file }, stdio: ['pipe', 'pipe', 'pipe'],
    })
    child.stderr.on('data', () => { /* startup and tool logs are irrelevant here */ })
    const request = (id: number, method: string, params: Record<string, unknown>) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    request(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } })
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`)
    request(2, 'tools/call', { name: 'unknown_tool_xyz', arguments: {} })
    const lines: string[] = []
    let buffer = ''
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('tools/call never answered')), 30_000)
      child.stdout.on('data', chunk => {
        buffer += String(chunk)
        for (const line of buffer.split('\n')) {
          if (!line.trim()) continue
          lines.push(line)
          try {
            const message = JSON.parse(line)
            if (message.id === 2) { clearTimeout(timer); resolve() }
          } catch { /* partial line */ }
        }
      })
      child.on('exit', () => { clearTimeout(timer); reject(new Error('server exited before answering')) })
    })
    await new Promise(resolve => setTimeout(resolve, 500))
    child.kill('SIGTERM')
    const text = await pollFile()
    assert.match(text, /"tool":"unknown"/)
    assert.match(text, /"outcome":"error"/)

    async function pollFile(): Promise<string> {
      for (let attempt = 0; attempt < 20; attempt++) {
        try { return await readFile(file, 'utf8') } catch { await new Promise(resolve => setTimeout(resolve, 100)) }
      }
      return ''
    }
  } finally { await rm(root, { recursive: true, force: true }) }
})


test('audit files are private, reject non-regular paths, and warn again after recovery', async () => {
  const root = await tempRoot()
  try {
    assert.throws(() => createFileAuditSink({ path: root }), /not a regular file/)
    const target = path.join(root, 'target')
    const link = path.join(root, 'link')
    await symlink(target, link)
    assert.throws(() => createFileAuditSink({ path: link }), /not a regular file/)
    const warnings: string[] = []
    const dir = path.join(root, 'missing')
    const file = path.join(dir, 'audit')
    const sink = createFileAuditSink({ path: file, logger: { warn: message => warnings.push(message) } })
    await sink.record(event())
    await mkdir(dir)
    await sink.record(event())
    assert.equal((await stat(file)).mode & 0o777, 0o600)
    await rm(file)
    await mkdir(file)
    await sink.record(event())
    assert.equal(warnings.length, 2)
  } finally { await rm(root, { recursive: true, force: true }) }
})
