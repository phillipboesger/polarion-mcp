import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { ConfirmationState, confirmationBinding } from '../../src/confirmation-state.js';
import { tokenScope } from '../../src/config.js';
import { createFakePolarion, PAT, PAT_B, SECRET, rawRpc, stdioEnv, trackElicitations, connectStdio } from './compat-helpers.js';

const fake = await createFakePolarion();
const { createMcpHttpApp } = await import('../../src/mcp-http-server.js');

async function app(secret = SECRET, confirmationState?: ConfirmationState) {
  const instance = createMcpHttpApp({ validateToken: async token => token === PAT || token === PAT_B, tokenSecret: secret, apiBaseUrl: fake.base, confirmDestructive: true, confirmationState });
  const server = createServer(instance.app);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: async () => { await instance.closeAllSessions(); await new Promise<void>(resolve => server.close(() => resolve())); } };
}

const meta = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': { elicitation: { form: {} } }, 'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1' } };
const headers = { 'mcp-protocol-version': '2026-07-28', 'mcp-method': 'tools/call' };
async function call(base: string, name: string, args: Record<string, unknown>, state?: string, answer?: unknown, token = PAT) {
  return rawRpc(base, token, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args, _meta: meta, ...(state ? { requestState: state } : {}), ...(answer ? { inputResponses: { confirm: answer } } : {}) } }, { ...headers, 'mcp-name': name });
}

for (const kind of ['http', 'stdio'] as const) {
  for (const mode of ['full', 'code'] as const) {
    test(`modern ${kind} confirms ${mode === 'full' ? 'delete' : 'execute'}`, async () => {
      process.env.MCP_MODE = mode;
      const server = kind === 'http' ? await app() : undefined;
      const transport = server ? new StreamableHTTPClientTransport(new URL(`${server.base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${PAT}` } } }) : new StdioClientTransport({ command: process.execPath, args: ['build/index.js'], env: stdioEnv(fake.base, { MCP_MODE: mode, MCP_CONFIRM_DESTRUCTIVE: 'true', MCP_TOKEN_SECRET: SECRET }) });
      const client = new Client({ name: 'confirmation-test', version: '1' }, { capabilities: { elicitation: { form: {} } }, versionNegotiation: { mode: 'auto' } });
      let prompts = 0;
      client.setRequestHandler('elicitation/create', async () => { prompts++; return { action: 'accept', content: { confirm: true } }; });
      try {
        await client.connect(transport);
        const before = fake.calls('DELETE');
        const result = await client.callTool(mode === 'full' ? { name: 'deleteProject', arguments: { projectId: 'demo' } } : { name: 'execute', arguments: { code: 'return await polarion.getProjects({});' } });
        assert.equal(result.isError, undefined, JSON.stringify(result));
        assert.equal(prompts, 1);
        assert.equal(fake.calls('DELETE') - before, mode === 'full' ? 1 : 0);
      } finally { await client.close(); await server?.close(); delete process.env.MCP_MODE; }
    });
  }
}

test('signed confirmations bind arguments and reject replay and negative responses', async () => {
  process.env.MCP_MODE = 'full';
  const server = await app();
  const args = { projectId: 'demo' };
  const before = fake.calls('DELETE');
  try {
    for (const answer of [{ action: 'decline' }, { action: 'cancel' }, { action: 'accept', content: { confirm: false } }, undefined]) {
      const initial = await call(server.base, 'deleteProject', args);
      const state = (initial.json?.result as { requestState: string }).requestState;
      const denied = await call(server.base, 'deleteProject', args, state, answer);
      assert.equal((denied.json?.result as { isError: boolean }).isError, true);
      assert.equal(fake.calls('DELETE'), before);
      const replay = await call(server.base, 'deleteProject', args, state, { action: 'accept', content: { confirm: true } });
      assert.equal((replay.json?.result as { isError: boolean }).isError, true);
      assert.equal(fake.calls('DELETE'), before);
    }
    for (const variant of ['tamper', 'malformed', 'principal', 'tool', 'args'] as const) {
      const initial = await call(server.base, 'deleteProject', args);
      let state = (initial.json?.result as { requestState: string }).requestState;
      if (variant === 'tamper') state = `${state.slice(0, -5)}aaaaa`;
      if (variant === 'malformed') state = 'invalid';
      const result = await call(server.base, variant === 'tool' ? 'getProjects' : 'deleteProject', variant === 'tool' ? {} : variant === 'args' ? { projectId: 'other' } : args, state, { action: 'accept', content: { confirm: true } }, variant === 'principal' ? PAT_B : PAT);
      assert.ok(result.json?.error || (result.json?.result as { isError?: boolean })?.isError, JSON.stringify(result));
      assert.equal(fake.calls('DELETE'), before);
    }
    const expired = new ConfirmationState(SECRET, { ttlSeconds: -1 });
    const expiredState = await expired.mint(tokenScope(PAT), 'deleteProject', args);
    const expiredResult = await call(server.base, 'deleteProject', args, expiredState, { action: 'accept', content: { confirm: true } });
    assert.equal(expiredResult.json?.error?.code, -32602);
    assert.equal(fake.calls('DELETE'), before);
    const withoutState = await call(server.base, 'deleteProject', args, undefined, { action: 'accept', content: { confirm: true } });
    assert.ok((withoutState.json?.result as { requestState?: string }).requestState);
    assert.equal(fake.calls('DELETE'), before);
  } finally { delete process.env.MCP_MODE; await server.close(); }
});

test('state store enforces capacity and canonical binding', async () => {
  const store = new ConfirmationState(SECRET, { capacity: 1 });
  const state = await store.mint('user', 'tool', { nested: { b: 2, a: 1 } });
  const verified = await store.verify(state, {} as never);
  assert.equal(verified.usable, true);
  assert.deepEqual(confirmationBinding('user', 'tool', { nested: { a: 1, b: 2 }, confirm: true }), { principal: verified.principal, tool: verified.tool, args: verified.args });
  assert.equal((await store.verify(state, {} as never)).usable, false);
  await assert.rejects(store.mint('user', 'tool', {}), /capacity/);
  const expired = new ConfirmationState(SECRET, { ttlSeconds: -1 });
  await assert.rejects(expired.verify(await expired.mint('user', 'tool', {}), {} as never), /expired/);
});

test('full nonce store refuses further requests without sending writes', async () => {
  process.env.MCP_MODE = 'full';
  const store = new ConfirmationState(SECRET, { capacity: 1 });
  const server = await app(SECRET, store);
  const before = fake.calls('DELETE');
  try {
    const first = await call(server.base, 'deleteProject', { projectId: 'demo' });
    const state = (first.json?.result as { requestState: string }).requestState;
    await call(server.base, 'deleteProject', { projectId: 'demo' }, state, { action: 'decline' });
    const denied = await call(server.base, 'deleteProject', { projectId: 'demo' });
    assert.equal((denied.json?.result as { isError?: boolean }).isError, true);
    assert.equal(fake.calls('DELETE'), before);
  } finally { await server.close(); delete process.env.MCP_MODE; }
});

test('a retry refused at capacity cannot succeed after an older nonce expires', async () => {
  const originalNow = Date.now;
  let now = originalNow();
  Date.now = () => now;
  try {
    const store = new ConfirmationState(SECRET, { capacity: 1 });
    const older = await store.mint('user', 'tool', {});
    await store.verify(older, {} as never);
    now += 119_000;
    const otherReplica = new ConfirmationState(SECRET, { capacity: 1 });
    const newer = await otherReplica.mint('user', 'tool', {});
    assert.equal((await store.verify(newer, {} as never)).usable, false);
    now += 3_000;
    assert.equal((await store.verify(newer, {} as never)).usable, false);
  } finally { Date.now = originalNow; }
});

test('different secrets reject state and matching replicas accept it', async () => {
  process.env.MCP_MODE = 'full';
  const first = await app();
  const same = await app();
  const different = await app('another secret');
  const args = { projectId: 'demo' };
  const before = fake.calls('DELETE');
  try {
    const initial = await call(first.base, 'deleteProject', args);
    const state = (initial.json?.result as { requestState: string }).requestState;
    const rejected = await call(different.base, 'deleteProject', args, state, { action: 'accept', content: { confirm: true } });
    assert.equal(rejected.json?.error?.code, -32602);
    assert.equal(fake.calls('DELETE'), before);
    const accepted = await call(same.base, 'deleteProject', args, state, { action: 'accept', content: { confirm: true } });
    assert.equal((accepted.json?.result as { isError?: boolean }).isError, undefined, JSON.stringify(accepted));
    assert.equal(fake.calls('DELETE') - before, 1);
  } finally { delete process.env.MCP_MODE; await first.close(); await same.close(); await different.close(); }
});

test('approval for execute cannot authorize another script or an inner delete', async () => {
  process.env.MCP_MODE = 'code';
  const server = await app();
  const args = { code: "await polarion.deleteProject({projectId:'demo'});" };
  const before = fake.calls('DELETE');
  try {
    const initial = await call(server.base, 'execute', args);
    const state = (initial.json?.result as { requestState: string }).requestState;
    const foreign = await call(server.base, 'execute', { code: 'return 1;' }, state, { action: 'accept', content: { confirm: true } });
    assert.equal((foreign.json?.result as { isError?: boolean }).isError, true);
    assert.equal(fake.calls('DELETE'), before);
    const second = await call(server.base, 'execute', args);
    const secondState = (second.json?.result as { requestState: string }).requestState;
    const denied = await call(server.base, 'execute', args, secondState, { action: 'accept', content: { confirm: true } });
    assert.equal((denied.json?.result as { isError?: boolean }).isError, true, JSON.stringify(denied));
    assert.equal(fake.calls('DELETE'), before);
  } finally { delete process.env.MCP_MODE; await server.close(); }
});

test('a state minted for a direct tool does not unlock that tool in Code Mode', async () => {
  process.env.MCP_MODE = 'full';
  const full = await app();
  process.env.MCP_MODE = 'code';
  let code: Awaited<ReturnType<typeof app>> | undefined;
  const before = fake.calls('DELETE');
  try {
    process.env.MCP_MODE = 'full';
    const initial = await call(full.base, 'deleteProject', { projectId: 'demo' });
    const state = (initial.json?.result as { requestState: string }).requestState;
    process.env.MCP_MODE = 'code';
    code = await app();
    const replayed = await call(code.base, 'deleteProject', { projectId: 'demo' }, state, { action: 'accept', content: { confirm: true } });
    assert.match(JSON.stringify(replayed.json), /Code Mode exposes only search and execute/);
    assert.equal(fake.calls('DELETE'), before);
  } finally { delete process.env.MCP_MODE; await full.close(); await code?.close(); }
});

test('URL-only modern capability uses explicit confirmation', async () => {
  process.env.MCP_MODE = 'full';
  const server = await app();
  const client = new Client({ name: 'url-only', version: '1' }, { capabilities: { elicitation: { url: {} } }, versionNegotiation: { mode: 'auto' } });
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(`${server.base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${PAT}` } } }));
    const before = fake.calls('DELETE');
    const denied = await client.callTool({ name: 'deleteProject', arguments: { projectId: 'demo' } });
    assert.equal(denied.isError, true);
    assert.equal(fake.calls('DELETE'), before);
    const answerOnly = await rawRpc(server.base, PAT, { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'deleteProject', arguments: { projectId: 'demo' }, inputResponses: { confirm: { action: 'accept', content: { confirm: true } } }, _meta: { ...meta, 'io.modelcontextprotocol/clientCapabilities': { elicitation: { url: {} } } } } }, { ...headers, 'mcp-name': 'deleteProject' });
    assert.equal((answerOnly.json?.result as { isError?: boolean }).isError, true);
    assert.equal(fake.calls('DELETE'), before);
    const accepted = await client.callTool({ name: 'deleteProject', arguments: { projectId: 'demo', confirm: true } });
    assert.equal(accepted.isError, undefined);
    assert.equal(fake.calls('DELETE') - before, 1);
  } finally { await client.close(); await server.close(); delete process.env.MCP_MODE; }
});

test('legacy client still receives elicitation/create', async () => {
  const connection = await connectStdio(stdioEnv(fake.base, { MCP_MODE: 'full', MCP_CONFIRM_DESTRUCTIVE: 'true' }), { elicitation: { form: {} } });
  const prompts: string[] = [];
  trackElicitations(connection.client, prompts, 'accept');
  try {
    const before = fake.calls('DELETE');
    const result = await connection.client.callTool({ name: 'deleteProject', arguments: { projectId: 'demo' } });
    assert.equal(result.isError, undefined);
    assert.equal(prompts.length, 1);
    assert.equal(fake.calls('DELETE') - before, 1);
  } finally { await connection.close(); }
});

test.after(async () => { await fake.close(); });
