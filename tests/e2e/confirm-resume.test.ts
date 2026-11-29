import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { createFakePolarion, PAT, PAT_B, SECRET, rawRpc, stdioEnv } from './compat-helpers.js';
import { createMcpHttpApp } from '../../src/mcp-http-server.js';

const fake = await createFakePolarion();
const script = `const all = []; all.push(await polarion.createProject({requestBody:{projectId:'created',templateId:'t',params:{}}})); for (const id of ['one','two','three']) all.push(await polarion.deleteProject({projectId:id})); return all;`;
const meta = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': { elicitation: { form: {} } }, 'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1' } };
const headers = { 'mcp-protocol-version': '2026-07-28', 'mcp-method': 'tools/call', 'mcp-name': 'execute' };
async function app() {
  process.env.MCP_MODE = 'code';
  const instance = createMcpHttpApp({ validateToken: async token => token === PAT || token === PAT_B, tokenSecret: SECRET, apiBaseUrl: fake.base, confirmDestructive: true, verifyWrites: false });
  const server = createServer(instance.app); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: async () => { await instance.closeAllSessions(); await new Promise<void>(resolve => server.close(() => resolve())); delete process.env.MCP_MODE; } };
}
async function rpc(base: string, token: string, state?: string) {
  return rawRpc(base, token, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'execute', arguments: { code: script }, _meta: meta, ...(state ? { requestState: state, inputResponses: { confirm: { action: 'accept', content: { confirm: true } } } } : {}) } }, headers);
}
for (const kind of ['http', 'stdio'] as const) {
  test(`${kind}: execute resumes after three confirmations without repeating writes`, async () => {
    const server = kind === 'http' ? await app() : undefined;
    const transport = server ? new StreamableHTTPClientTransport(new URL(`${server.base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${PAT}` } } }) : new StdioClientTransport({ command: process.execPath, args: ['build/index.js'], env: stdioEnv(fake.base, { MCP_MODE: 'code', MCP_CONFIRM_DESTRUCTIVE: 'true', MCP_VERIFY_WRITES: 'false', MCP_TOKEN_SECRET: SECRET }) });
    const client = new Client({ name: 'resume-test', version: '1' }, { capabilities: { elicitation: { form: {} } }, versionNegotiation: { mode: 'auto' } });
    let prompts = 0; client.setRequestHandler('elicitation/create', async () => { prompts++; return { action: 'accept', content: { confirm: true } }; });
    const start = fake.requests.length;
    try {
      await client.connect(transport); const result = await client.callTool({ name: 'execute', arguments: { code: script } });
      assert.equal(result.isError, undefined, JSON.stringify(result)); assert.equal(prompts, 4);
      const writes = fake.requests.slice(start).filter(r => ['POST','DELETE'].includes(r.method));
      assert.equal(writes.length, 4, JSON.stringify(writes));
      for (const id of ['one','two','three']) assert.equal(writes.filter(r => r.method === 'DELETE' && r.path.endsWith(`/${id}`)).length, 1);
      assert.equal(writes.filter(r => r.method === 'POST').length, 1);
      const body = result.content.find(item => item.type === 'text');
      assert.ok(body && body.type === 'text');
      assert.equal((JSON.parse(body.text) as { result: unknown[] }).result.length, 4);
    } finally { await client.close(); await server?.close(); }
  });
}
test('declining the second delete prevents that delete and all later deletes', async () => {
  const server = await app(); const client = new Client({ name: 'decline-test', version: '1' }, { capabilities: { elicitation: { form: {} } }, versionNegotiation: { mode: 'auto' } });
  let prompts = 0; client.setRequestHandler('elicitation/create', async () => ++prompts === 3 ? { action: 'decline' } : { action: 'accept', content: { confirm: true } });
  const start = fake.requests.length;
  try { await client.connect(new StreamableHTTPClientTransport(new URL(`${server.base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${PAT}` } } })); await client.callTool({ name: 'execute', arguments: { code: script } });
    const writes = fake.requests.slice(start).filter(r => r.method === 'DELETE'); assert.equal(prompts, 3); assert.equal(writes.length, 1); assert.ok(writes[0]!.path.endsWith('/one'));
  } finally { await client.close(); await server.close(); }
});
test('a different credential cannot resume a paused run', async () => {
  const server = await app(); const start = fake.requests.length;
  try { const first = await rpc(server.base, PAT); const second = await rpc(server.base, PAT, (first.json?.result as { requestState: string }).requestState); const state = (second.json?.result as { requestState?: string }).requestState; assert.ok(state, JSON.stringify(second)); const before = fake.requests.length; const rejected = await rpc(server.base, PAT_B, state); assert.ok(rejected.json?.error || (rejected.json?.result as { isError?: boolean })?.isError); assert.equal(fake.requests.length, before); assert.equal(fake.requests.slice(start).filter(r => r.method === 'DELETE').length, 0);
  } finally { await server.close(); }
});
test('35 seconds waiting for a decision do not count against execution time', async () => {
  const server = await app(); const client = new Client({ name: 'clock-test', version: '1' }, { capabilities: { elicitation: { form: {} } }, versionNegotiation: { mode: 'auto' } });
  const originalNow = Date.now; let prompts = 0; const start = fake.requests.length;
  client.setRequestHandler('elicitation/create', async () => { if (++prompts === 2) Date.now = () => originalNow() + 35_000; return { action: 'accept', content: { confirm: true } }; });
  try { await client.connect(new StreamableHTTPClientTransport(new URL(`${server.base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${PAT}` } } }));
    const result = await client.callTool({ name: 'execute', arguments: { code: "await polarion.createProject({requestBody:{projectId:'clock-create',templateId:'t',params:{}}}); return await polarion.deleteProject({projectId:'clock'});" } });
    assert.equal(result.isError, undefined, JSON.stringify(result)); assert.equal(prompts, 2);
    assert.equal(fake.requests.slice(start).filter(r => r.method === 'POST').length, 1);
    assert.equal(fake.requests.slice(start).filter(r => r.method === 'DELETE').length, 1);
  } finally { Date.now = originalNow; await client.close(); await server.close(); }
});
test.after(async () => { await fake.close(); });
