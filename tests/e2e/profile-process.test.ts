import test from 'node:test'
import assert from 'node:assert/strict'
import { connectStdio, createFakePolarion, stdioEnv } from './compat-helpers.js'

for (const [profile, explicit, readonly, confirm, untrusted] of [
  ['safe', {}, false, true, true],
  ['readonly', {}, true, true, true],
  ['standard', {}, false, false, false],
  ['', {}, false, false, false],
  ['safe', { MCP_CONFIRM_DESTRUCTIVE: 'false', MCP_MARK_UNTRUSTED: 'false' }, false, false, false],
  ['standard', { MCP_CONFIRM_DESTRUCTIVE: 'true', MCP_MARK_UNTRUSTED: 'true' }, false, true, true],
  [' Safe ', {}, false, true, true],
] as Array<[string, Record<string, string>, boolean, boolean, boolean]>) {
  test(`stdio profile ${JSON.stringify(profile)} ${JSON.stringify(explicit)}`, async () => {
    const fake = await createFakePolarion()
    const session = await connectStdio(stdioEnv(fake.base, { MCP_MODE: 'full', MCP_PROFILE: profile, ...explicit }))
    try {
      const names = (await session.client.listTools()).tools.map(tool => tool.name)
      assert.equal(names.includes('createProject'), !readonly)
      const read = await session.client.callTool({ name: 'getProjects', arguments: {} })
      assert.equal(JSON.stringify(read).includes('<polarion-untrusted>'), untrusted)
      const before = fake.calls('DELETE')
      try { await session.client.callTool({ name: 'deleteProject', arguments: { projectId: 'demo' } }) } catch { /* readonly may reject an unknown tool */ }
      assert.equal(fake.calls('DELETE') - before, readonly || confirm ? 0 : 1)
      if (!readonly) {
        const post = fake.calls('POST')
        const result = await session.client.callTool({ name: 'createProject', arguments: { requestBody: { projectId: 'demo', templateId: 't', params: {} } } })
        assert.notEqual(result.isError, true, JSON.stringify(result))
        assert.equal(fake.calls('POST') - post, 1)
      }
    } finally { await session.close(); await fake.close() }
  })
}

import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { PAT } from './compat-helpers.js'

async function freePort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = (server.address() as import('node:net').AddressInfo).port
  await new Promise<void>(resolve => server.close(() => resolve()))
  return port
}

for (const kind of ['mcp-http-server', 'http-server'] as const) {
  for (const [profile, extra, readonly, confirm, untrusted] of [
    ['safe', {}, false, true, true], ['readonly', {}, true, true, true],
    ['standard', {}, false, false, false], ['', {}, false, false, false],
    ['safe', { MCP_CONFIRM_DESTRUCTIVE: 'false', MCP_MARK_UNTRUSTED: 'false' }, false, false, false],
    ['standard', { MCP_CONFIRM_DESTRUCTIVE: 'true', MCP_MARK_UNTRUSTED: 'true' }, false, true, true],
    [' Safe ', {}, false, true, true],
  ] as Array<[string, Record<string, string>, boolean, boolean, boolean]>) {
    test(`${kind} profile ${JSON.stringify(profile)} ${JSON.stringify(extra)}`, async () => {
      const fake = await createFakePolarion()
      const port = await freePort()
      const base = `http://127.0.0.1:${port}`
      const child = spawn(process.execPath, [`build/${kind}.js`], { env: stdioEnv(fake.base, { PORT: String(port), HTTP_API_KEY: 'key', MCP_MODE: 'full', MCP_PROFILE: profile, ...extra }), stdio: 'ignore' })
      const client = kind === 'mcp-http-server' ? new Client({ name: 'profile-test', version: '1' }) : undefined
      try {
        let ready = false
        for (let i = 0; i < 100; i++) {
          try { await fetch(`${base}/health`, { headers: { authorization: 'Bearer key' } }); ready = true; break } catch { await new Promise(resolve => setTimeout(resolve, 50)) }
        }
        assert.ok(ready, 'server did not start')
        if (client) await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${PAT}` } } }))
        const headers = { authorization: 'Bearer key', 'content-type': 'application/json' }
        const list = client ? (await client.listTools()).tools : (await (await fetch(`${base}/api/tools`, { headers })).json() as { tools: Array<{ name: string }> }).tools
        assert.equal(list.some(tool => tool.name === 'createProject'), !readonly)
        const call = async (name: string, args: Record<string, unknown>) => client
          ? client.callTool({ name, arguments: args })
          : (await fetch(`${base}/api/tools/${name}`, { method: 'POST', headers, body: JSON.stringify({ arguments: args }) })).json()
        assert.equal(JSON.stringify(await call('getProjects', {})).includes('<polarion-untrusted>'), untrusted)
        const before = fake.calls('DELETE')
        try { await call('deleteProject', { projectId: 'demo' }) } catch { /* readonly rejects unknown tools */ }
        assert.equal(fake.calls('DELETE') - before, readonly || confirm ? 0 : 1)
        if (!readonly) {
          const posts = fake.calls('POST')
          const result = await call('createProject', { requestBody: { projectId: 'demo', templateId: 't', params: {} } })
          assert.doesNotMatch(JSON.stringify(result), /"isError":true|"success":false/)
          assert.equal(fake.calls('POST') - posts, 1)
        }
      } finally {
        await client?.close()
        child.kill()
        await once(child, 'exit').catch(() => {})
        await fake.close()
      }
    })
  }
}
