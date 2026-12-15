import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import { createServer as httpServer } from 'node:http'
import { createServer, type AddressInfo } from 'node:net'
import { once } from 'node:events'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { PAT, SECRET } from './compat-helpers.js'

const callback = 'https://client.example/callback'
type Tokens = { access_token: string; refresh_token: string; scope: string; clientId: string }

async function start(mode: 'full' | 'code') {
  const methods: string[] = []
  const upstream = httpServer((req, res) => {
    methods.push(req.method ?? '')
    if (req.headers.authorization !== `Bearer ${PAT}`) { res.writeHead(401).end(); return }
    if (req.method === 'GET' && req.url?.match(/\/projects\/demo(?:\?|$)/)) { res.writeHead(403).end(); return }
    if (req.url?.includes('/workitems/')) { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ data: { type: 'workitems', id: 'demo/WI-1', attributes: { updated: '2026-01-01T00:00:00Z' } } })); return }
    if (req.url?.includes('/revisions')) { res.writeHead(403, { 'content-type': 'application/json' }).end(JSON.stringify({ errors: [{ status: '403' }] })); return }
    if (req.method === 'DELETE') { res.writeHead(204).end(); return }
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify(req.url?.endsWith('/metadata')
      ? { data: { type: 'metadata', id: 'metadata' } }
      : { data: [{ type: 'projects', id: 'demo', attributes: { name: 'Demo' } }] }))
  })
  upstream.listen(0, '127.0.0.1')
  await once(upstream, 'listening')
  const portSocket = createServer()
  portSocket.listen(0, '127.0.0.1')
  await once(portSocket, 'listening')
  const port = (portSocket.address() as AddressInfo).port
  await new Promise<void>(resolve => portSocket.close(() => resolve()))
  const base = `http://127.0.0.1:${port}`
  const child = spawn(process.execPath, ['build/mcp-http-server.js'], { stdio: 'ignore', env: {
    PATH: process.env.PATH, API_BASE_URL: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}/polarion/rest/v1`,
    MCP_MODE: mode, PORT: String(port), MCP_PUBLIC_URL: base, MCP_TOKEN_SECRET: SECRET,
    GPT_CLIENT_ID: 'test-gpt', GPT_CLIENT_SECRET: 'gpt-client-secret-0123456789abcdef',
  } })
  const close = async () => {
    if (child.exitCode === null) { child.kill(); await once(child, 'exit') }
    upstream.closeAllConnections()
    await new Promise<void>(resolve => upstream.close(() => resolve()))
  }
  try {
    let ready = false
    for (let i = 0; i < 100; i++) {
      if (child.exitCode !== null) throw new Error(`server exited ${child.exitCode}`)
      try { await fetch(`${base}/.well-known/oauth-authorization-server`); ready = true; break } catch { await new Promise(resolve => setTimeout(resolve, 100)) }
    }
    assert.ok(ready, 'server did not start')
    return { base, methods, close }
  } catch (error) { await close(); throw error }
}

async function login(base: string, scope?: string): Promise<Tokens> {
  const registration = await fetch(`${base}/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'role e2e', redirect_uris: [callback], token_endpoint_auth_method: 'none' }) })
  assert.equal(registration.status, 201)
  const { client_id } = await registration.json() as { client_id: string }
  const verifier = randomBytes(32).toString('base64url')
  const url = new URL(`${base}/authorize`)
  const params: Record<string, string> = { response_type: 'code', client_id, redirect_uri: callback, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', state: 'state' }
  if (scope !== undefined) params.scope = scope
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value)
  const page = await fetch(url, { redirect: 'manual' })
  assert.equal(page.status, 200)
  const loginId = /name="login_id" value="([^"]+)"/.exec(await page.text())?.[1]
  assert.ok(loginId)
  const submitted = await fetch(`${base}/polarion-login`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ login_id: loginId, token: PAT }), redirect: 'manual' })
  assert.equal(submitted.status, 302)
  const code = new URL(submitted.headers.get('location')!).searchParams.get('code')
  assert.ok(code)
  const response = await fetch(`${base}/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id, code_verifier: verifier, redirect_uri: callback }) })
  assert.equal(response.status, 200)
  return { ...await response.json() as Omit<Tokens, 'clientId'>, clientId: client_id }
}

async function connect(base: string, token: string) {
  const client = new Client({ name: 'role-e2e', version: '1' })
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${token}` } } }))
  return client
}
function mutations(methods: string[]) { return methods.filter(method => ['POST', 'PATCH', 'DELETE'].includes(method)) }
async function write(client: Client, mode: 'full' | 'code') {
  return mode === 'full'
    ? client.callTool({ name: 'deleteProject', arguments: { projectId: 'demo' } })
    : client.callTool({ name: 'execute', arguments: { code: "return await polarion.deleteProject({projectId:'demo'})" } })
}

test('read-only grant allows reads and blocks direct, Code Mode and Custom GPT writes', async () => {
  for (const mode of ['full', 'code'] as const) {
    const server = await start(mode)
    try {
      const token = await login(server.base, 'polarion:read')
      assert.equal(token.scope, 'polarion:read')
      const client = await connect(server.base, token.access_token)
      try {
        const read = await client.callTool(mode === 'full' ? { name: 'getProjects', arguments: {} } : { name: 'execute', arguments: { code: 'return await polarion.getProjects({})' } })
        assert.notEqual(read.isError, true, JSON.stringify(read))
        assert.match(JSON.stringify(read), /demo/i)
        const history = await client.callTool(mode === 'full' ? { name: 'get_object_history', arguments: { type: 'workitem', projectId: 'demo', workItemId: 'WI-1' } } : { name: 'execute', arguments: { code: "return await polarion.get_object_history({type:'workitem',projectId:'demo',workItemId:'WI-1'})" } })
        assert.notEqual(history.isError, true, JSON.stringify(history))
        assert.match(JSON.stringify(history), /revisions_forbidden/)
        const result = await write(client, mode).catch(error => ({ error: String(error) }))
        assert.match(JSON.stringify(result), /read.only|not found|unknown|not a function/i)
        const response = await fetch(`${server.base}/api/tools/deleteProject`, { method: 'POST', headers: { authorization: `Bearer ${token.access_token}`, 'content-type': 'application/json' }, body: JSON.stringify({ arguments: { projectId: 'demo' } }) })
        assert.equal(response.status, 200)
        const rest = await response.json() as { success: boolean; result: string }
        assert.equal(rest.success, false)
        assert.match(rest.result, /read.only/i)
        assert.deepEqual(mutations(server.methods), [])
      } finally { await client.close() }
    } finally { await server.close() }
  }
})

test('refresh cannot widen a read grant with write scope or omitted scope', async () => {
  const server = await start('full')
  try {
    const token = await login(server.base, 'polarion:read')
    for (const scope of ['polarion:write', undefined]) {
      const body = new URLSearchParams({ grant_type: 'refresh_token', refresh_token: token.refresh_token, client_id: token.clientId })
      if (scope) body.set('scope', scope)
      const response = await fetch(`${server.base}/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body })
      assert.equal(response.status, 200)
      const refreshed = await response.json() as Tokens
      assert.equal(refreshed.scope, 'polarion:read')
      const client = await connect(server.base, refreshed.access_token)
      try { assert.match(JSON.stringify(await write(client, 'full').catch(error => ({ error: String(error) }))), /read.only|not found|unknown/i) } finally { await client.close() }
      assert.deepEqual(mutations(server.methods), [])
    }
  } finally { await server.close() }
})

for (const [name, scope] of [['default', undefined], ['write', 'polarion:write'], ['unknown-only', 'unknown.scope']] as const) {
  test(`${name} grant permits upstream writes`, async () => {
    const server = await start('full')
    try {
      const token = await login(server.base, scope)
      assert.equal(token.scope, scope === 'polarion:write' ? scope : 'polarion')
      const client = await connect(server.base, token.access_token)
      try {
        const result = await write(client, 'full')
        assert.notEqual(result.isError, true, JSON.stringify(result))
        assert.deepEqual(mutations(server.methods), ['DELETE'])
      } finally { await client.close() }
    } finally { await server.close() }
  })
}
