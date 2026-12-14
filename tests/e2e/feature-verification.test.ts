import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { connectStdio, createFakePolarion, stdioEnv, PAT } from './compat-helpers.js'

test('stdio audit logs successful and refused calls without content', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'mcp-audit-'))
  const fake = await createFakePolarion()
  t.after(async () => { await fake.close(); await rm(dir, { recursive: true, force: true }) })
  const path = join(dir, 'audit.jsonl')
  const session = await connectStdio(stdioEnv(fake.base, { MCP_MODE: 'full', MCP_AUDIT_LOG: path }))
  t.after(session.close)
  const secret = 'sensitive-field-value-123'
  const ok = await session.client.callTool({ name: 'getProjects', arguments: {} })
  assert.notEqual(ok.isError, true)
  const denied = await session.client.callTool({ name: 'getProject', arguments: { projectId: '..', marker: secret } })
  assert.equal(denied.isError, true)
  const log = await readFile(path, 'utf8')
  const lines = log.trim().split('\n').map(line => JSON.parse(line))
  assert.equal(lines.length, 2)
  assert.deepEqual(lines.map(e => e.tool), ['getProjects', 'getProject'])
  assert.equal((await stat(path)).mode & 0o777, 0o600)
  for (const value of [PAT, secret, 'Demo', 'requestBody', 'responseBody']) assert.ok(!log.includes(value), value)
})

test('unwritable audit path does not fail a tool call, unset creates no file', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'mcp-audit-'))
  const fake = await createFakePolarion()
  t.after(async () => { await fake.close(); await rm(dir, { recursive: true, force: true }) })
  for (const env of [{ MCP_AUDIT_LOG: join(dir, 'missing', 'audit') }, {}] as Record<string, string>[]) {
    const s = await connectStdio(stdioEnv(fake.base, { MCP_MODE: 'full', ...env }))
    try { assert.notEqual((await s.client.callTool({ name: 'getProjects', arguments: {} })).isError, true) } finally { await s.close() }
  }
  assert.deepEqual(await readdir(dir), [])
})

test('allowlist blocks direct and Code Mode operations before upstream', async t => {
  const fake = await createFakePolarion()
  t.after(fake.close)
  for (const mode of ['full', 'code']) {
    const s = await connectStdio(stdioEnv(fake.base, { MCP_MODE: mode, MCP_TOOLS: 'getProjects' }))
    try {
      const names = (await s.client.listTools()).tools.map(tool => tool.name)
      if (mode === 'full') { assert.ok(names.includes('getProjects')); assert.ok(!names.includes('deleteProject')) }
      else assert.deepEqual(names.sort(), ['execute', 'search'])
      const before = fake.requests.length
      let result
      try {
        result = mode === 'full'
          ? await s.client.callTool({ name: 'deleteProject', arguments: { projectId: 'demo' } })
          : await s.client.callTool({ name: 'execute', arguments: { code: "return await polarion.deleteProject({projectId:'demo'})" } })
      } catch (error) { assert.match(String(error), /unknown|not found/i) }
      if (result) assert.ok(result.isError || /not (allowed|found)|unknown|not a function/i.test(JSON.stringify(result)))
      assert.equal(fake.requests.length, before)
    } finally { await s.close() }
  }
})

test('release SBOM leaves out development dependencies', async () => {
  const workflow = await readFile('.github/workflows/release.yml', 'utf8')
  assert.match(workflow, /[^\n]*cyclonedx-npm[^\n]*--omit[= ]dev/)
})


async function checkSkills(client: Client) {
  const dirs = (await readdir('plugin/skills', { withFileTypes: true })).filter(entry => entry.isDirectory()).map(entry => entry.name).sort()
  const resources = (await client.listResources()).resources.map(resource => resource.uri)
  for (const name of dirs) {
    const uri = `skill://${name}/SKILL.md`
    assert.ok(resources.includes(uri), uri)
    const resource = await client.readResource({ uri })
    const content = resource.contents[0]
    assert.ok(content && 'text' in content, uri)
    assert.equal(content.text, await readFile(`plugin/skills/${name}/SKILL.md`, 'utf8'), uri)
  }
}

test('stdio serves every bundled skill with matching content', async t => {
  const fake = await createFakePolarion()
  t.after(fake.close)
  const session = await connectStdio(stdioEnv(fake.base))
  try { await checkSkills(session.client) } finally { await session.close() }
})

test('HTTP audit records real calls without request or response content', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'mcp-http-audit-'))
  const fake = await createFakePolarion()
  const forward = async (req: IncomingMessage, res: ServerResponse) => {
    if (req.url?.endsWith('/metadata')) { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ data: { type: 'metadata', id: 'metadata' } })); return }
    const upstream = await fetch(`${fake.base}${req.url!.replace('/polarion/rest/v1', '')}`, { headers: { authorization: req.headers.authorization ?? '' } })
    res.writeHead(upstream.status, { 'content-type': 'application/json' }); res.end(await upstream.text())
  }
  const proxy = createHttpServer((req, res) => { void forward(req, res) })
  await new Promise<void>(resolve => proxy.listen(0, '127.0.0.1', resolve))
  const proxyBase = `http://127.0.0.1:${(proxy.address() as import('node:net').AddressInfo).port}/polarion/rest/v1`
  const socket = createServer()
  await new Promise<void>(resolve => socket.listen(0, '127.0.0.1', resolve))
  const port = (socket.address() as import('node:net').AddressInfo).port
  await new Promise<void>(resolve => socket.close(() => resolve()))
  const base = `http://127.0.0.1:${port}`
  const path = join(dir, 'audit.jsonl')
  const child = spawn(process.execPath, ['build/mcp-http-server.js'], { env: { PATH: process.env.PATH, API_BASE_URL: proxyBase, MCP_MODE: 'full', MCP_HTTP_PORT: String(port), MCP_PUBLIC_URL: base, MCP_TOKEN_SECRET: 'e2e-sealing-secret-that-is-long-enough-123', MCP_AUDIT_LOG: path }, stdio: 'ignore' })
  t.after(async () => { child.kill(); proxy.closeAllConnections(); await new Promise<void>(resolve => proxy.close(() => resolve())); await fake.close(); await rm(dir, { recursive: true, force: true }) })
  let ready = false
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) throw new Error(`HTTP server exited ${child.exitCode}`)
    try { await fetch(`${base}/.well-known/oauth-authorization-server`); ready = true; break } catch { await new Promise(resolve => setTimeout(resolve, 100)) }
  }
  assert.ok(ready, 'HTTP server did not start')
  const client = new Client({ name: 'audit-e2e', version: '1' })
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${PAT}` } } }))
  t.after(() => client.close())
  assert.notEqual((await client.callTool({ name: 'getProjects', arguments: {} })).isError, true)
  assert.equal((await client.callTool({ name: 'getProject', arguments: { projectId: '..' } })).isError, true)
  const log = await readFile(path, 'utf8')
  await checkSkills(client)
  assert.deepEqual(log.trim().split('\n').map(line => JSON.parse(line).tool), ['getProjects', 'getProject'])
  assert.equal((await stat(path)).mode & 0o777, 0o600)
  assert.ok(!log.includes(PAT) && !log.includes('Demo'))
})
