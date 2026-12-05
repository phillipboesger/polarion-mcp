import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { ConfirmationState, confirmationBinding, confirmationPrincipal } from '../../src/confirmation-state.js';
import { tokenScope } from '../../src/config.js';
import { createFakePolarion, PAT, PAT_B, SECRET, rawRpc, stdioEnv, trackElicitations, connectStdio } from './compat-helpers.js';

const fake = await createFakePolarion();
const { createMcpHttpApp } = await import('../../src/mcp-http-server.js');

const caller = () => confirmationPrincipal(tokenScope(PAT)!, tokenScope(PAT)!, fake.base);

async function app(secret = SECRET, confirmationState?: ConfirmationState, apiBaseUrl = fake.base, extensions?: NonNullable<Parameters<typeof createMcpHttpApp>[0]>['extensions'], overrides: NonNullable<Parameters<typeof createMcpHttpApp>[0]> = {}) {
  const instance = createMcpHttpApp({ ...overrides, extensions, validateToken: async token => token === PAT || token === PAT_B, tokenSecret: secret, apiBaseUrl, confirmDestructive: true, confirmationState });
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
    const expiredState = await expired.mint(caller(), 'deleteProject', args);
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

test('approval for execute cannot authorize another script and prompts for an inner delete', async () => {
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
    assert.ok((denied.json?.result as { requestState?: string }).requestState, JSON.stringify(denied));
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

for (const kind of ['http', 'stdio'] as const) {
  test(`modern ${kind} confirms an inner delete`, async () => {
    process.env.MCP_MODE = 'code';
    const server = kind === 'http' ? await app() : undefined;
    const transport = server ? new StreamableHTTPClientTransport(new URL(`${server.base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${PAT}` } } }) : new StdioClientTransport({ command: process.execPath, args: ['build/index.js'], env: stdioEnv(fake.base, { MCP_MODE: 'code', MCP_CONFIRM_DESTRUCTIVE: 'true', MCP_TOKEN_SECRET: SECRET }) });
    const client = new Client({ name: 'inner-confirmation', version: '1' }, { capabilities: { elicitation: { form: {} } }, versionNegotiation: { mode: 'auto' } });
    let prompts = 0;
    client.setRequestHandler('elicitation/create', async () => { prompts++; return { action: 'accept', content: { confirm: true } }; });
    try {
      await client.connect(transport);
      const before = fake.calls('DELETE');
      const result = await client.callTool({ name: 'execute', arguments: { code: "await polarion.deleteProject({projectId:'demo'});" } });
      assert.equal(result.isError, undefined, JSON.stringify(result));
      assert.equal(prompts, 2);
      assert.equal(fake.calls('DELETE') - before, 1);
    } finally { await client.close(); await server?.close(); delete process.env.MCP_MODE; }
  });
}

test('paused scripts block caught calls and second-round responses cannot be replayed', async () => {
  process.env.MCP_MODE = 'code';
  const server = await app();
  const args = { code: "try { await polarion.deleteProject({projectId:'demo'}); } catch(e) {} try { await polarion.createProject({requestBody:{projectId:'x',templateId:'t',params:{}}}); } catch(e) {} await polarion.getProjects({});" };
  const accept = { action: 'accept', content: { confirm: true } };
  const beforeDelete = fake.calls('DELETE');
  const beforePost = fake.calls('POST');
  const beforeRead = fake.calls('GET', '/projects');
  try {
    const first = await call(server.base, 'execute', args);
    const second = await call(server.base, 'execute', args, (first.json?.result as { requestState: string }).requestState, accept);
    const state = (second.json?.result as { requestState: string }).requestState;
    assert.ok(state, JSON.stringify(second));
    assert.equal(fake.calls('DELETE'), beforeDelete);
    assert.equal(fake.calls('POST'), beforePost);
    assert.equal(fake.calls('GET', '/projects'), beforeRead);
    const declined = await call(server.base, 'execute', args, state, { action: 'decline' });
    assert.equal((declined.json?.result as { isError?: boolean }).isError, true);
    const replay = await call(server.base, 'execute', args, state, accept);
    assert.equal((replay.json?.result as { isError?: boolean }).isError, true);
    assert.equal(fake.calls('DELETE'), beforeDelete);
    assert.equal(fake.calls('POST'), beforePost);
  } finally { await server.close(); delete process.env.MCP_MODE; }
});

test('sequential writes continue after each approval without rerunning', async () => {
  process.env.MCP_MODE = 'code';
  const server = await app();
  const accept = { action: 'accept', content: { confirm: true } };
  const args = { code: "await polarion.createProject({requestBody:{projectId:'x',templateId:'t',params:{}}}); await polarion.deleteProject({projectId:'one'}); await polarion.deleteProject({projectId:'two'});" };
  const beforeDelete = fake.calls('DELETE');
  const beforePost = fake.calls('POST');
  try {
    const first = await call(server.base, 'execute', args);
    const second = await call(server.base, 'execute', args, (first.json?.result as { requestState: string }).requestState, accept);
    assert.ok((second.json?.result as { requestState?: string }).requestState);
    assert.equal(fake.calls('POST') - beforePost, 1);
    assert.equal(fake.calls('DELETE'), beforeDelete);
    const third = await call(server.base, 'execute', args, (second.json?.result as { requestState: string }).requestState, accept);
    assert.ok((third.json?.result as { requestState?: string }).requestState);
    assert.equal(fake.calls('DELETE') - beforeDelete, 1);
    const fourth = await call(server.base, 'execute', args, (third.json?.result as { requestState: string }).requestState, accept);
    assert.equal((fourth.json?.result as { isError?: boolean }).isError, undefined, JSON.stringify(fourth));
    assert.equal(fake.calls('POST') - beforePost, 1);
    assert.equal(fake.calls('DELETE') - beforeDelete, 2);
  } finally { await server.close(); delete process.env.MCP_MODE; }
});

test('concurrent writes wait around a pending delete', async () => {
  process.env.MCP_MODE = 'code';
  const server = await app();
  const del = "polarion.deleteProject({projectId:'demo'})";
  const create = "polarion.createProject({requestBody:{projectId:'x',templateId:'t',params:{}}})";
  try {
    for (const code of [`await Promise.all([${del}, ${create}]);`, `await Promise.all([${create}, ${del}]);`]) {
      const args = { code };
      const beforeDelete = fake.calls('DELETE');
      const beforePost = fake.calls('POST');
      const first = await call(server.base, 'execute', args);
      const second = await call(server.base, 'execute', args, (first.json?.result as { requestState: string }).requestState, { action: 'accept', content: { confirm: true } });
      assert.ok((second.json?.result as { requestState?: string }).requestState);
      assert.equal(fake.calls('DELETE'), beforeDelete);
      assert.equal(fake.calls('POST') - beforePost, code.startsWith('await Promise.all([polarion.create') ? 1 : 0);
      const third = await call(server.base, 'execute', args, (second.json?.result as { requestState: string }).requestState, { action: 'accept', content: { confirm: true } });
      assert.equal((third.json?.result as { isError?: boolean }).isError, undefined, JSON.stringify(third));
      assert.equal(fake.calls('DELETE') - beforeDelete, 1);
      assert.equal(fake.calls('POST') - beforePost, 1);
    }
  } finally { await server.close(); delete process.env.MCP_MODE; }
});

test('second-round cancel and an unawaited delete send no writes', async () => {
  process.env.MCP_MODE = 'code';
  const server = await app();
  const accept = { action: 'accept', content: { confirm: true } };
  const before = fake.calls('DELETE');
  try {
    for (const answer of [{ action: 'decline' }, { action: 'cancel' }]) {
      const args = { code: "await polarion.deleteProject({projectId:'demo'});" };
      const first = await call(server.base, 'execute', args);
      const second = await call(server.base, 'execute', args, (first.json?.result as { requestState: string }).requestState, accept);
      const rejected = await call(server.base, 'execute', args, (second.json?.result as { requestState: string }).requestState, answer);
      assert.equal((rejected.json?.result as { isError?: boolean }).isError, true);
      assert.equal(fake.calls('DELETE'), before);
    }
    const args = { code: "polarion.deleteProject({projectId:'demo'}); return 'done';" };
    const first = await call(server.base, 'execute', args);
    const result = await call(server.base, 'execute', args, (first.json?.result as { requestState: string }).requestState, accept);
    assert.equal((result.json?.result as { requestState?: string }).requestState, undefined);
    assert.match(JSON.stringify(result.json?.result), /not_sent_calls/);
    assert.equal(fake.calls('DELETE'), before);
  } finally { await server.close(); delete process.env.MCP_MODE; }
});

test('legacy execute elicits separately for its inner delete', async () => {
  const connection = await connectStdio(stdioEnv(fake.base, { MCP_MODE: 'code', MCP_CONFIRM_DESTRUCTIVE: 'true' }), { elicitation: { form: {} } });
  const prompts: string[] = [];
  trackElicitations(connection.client, prompts, 'accept');
  try {
    const before = fake.calls('DELETE');
    const result = await connection.client.callTool({ name: 'execute', arguments: { code: "await polarion.deleteProject({projectId:'demo'});" } });
    assert.equal(result.isError, undefined, JSON.stringify(result));
    assert.equal(prompts.length, 2);
    assert.equal(fake.calls('DELETE') - before, 1);
  } finally { await connection.close(); }
});

test('a pending grant without a run is rejected without a write', async () => {
  process.env.MCP_MODE = 'code';
  const server = await app();
  const args = { code: "await polarion.deleteProject({projectId:'demo'});" };
  const before = fake.calls('DELETE');
  try {
    const store = new ConfirmationState(SECRET);
    const state = await store.mint(caller(), 'execute', args, confirmationBinding(caller(), 'deleteProject', { projectId: 'other' }));
    const result = await call(server.base, 'execute', args, state, { action: 'accept', content: { confirm: true } });
    assert.match(JSON.stringify(result.json?.result), /Unknown or expired execute run/);
    assert.equal(fake.calls('DELETE'), before);
  } finally { await server.close(); delete process.env.MCP_MODE; }
});

test('inner dry-run delete does not ask for another confirmation', async () => {
  process.env.MCP_MODE = 'code';
  const server = await app();
  const args = { code: "await polarion.deleteProject({projectId:'demo',dry_run:true});" };
  const before = fake.calls('DELETE');
  try {
    const first = await call(server.base, 'execute', args);
    const result = await call(server.base, 'execute', args, (first.json?.result as { requestState: string }).requestState, { action: 'accept', content: { confirm: true } });
    assert.equal((result.json?.result as { requestState?: string }).requestState, undefined, JSON.stringify(result));
    assert.equal(fake.calls('DELETE'), before);
  } finally { await server.close(); delete process.env.MCP_MODE; }
});

for (const era of ['modern', 'legacy'] as const) {
  test(`${era} default configuration runs writes without confirmation`, async () => {
    const env = stdioEnv(fake.base, { MCP_MODE: 'code' });
    const transport = new StdioClientTransport({ command: process.execPath, args: ['build/index.js'], env });
    const client = new Client({ name: 'default-confirmation', version: '1' }, { capabilities: { elicitation: { form: {} } }, versionNegotiation: { mode: era === 'modern' ? 'auto' : 'legacy' } });
    let prompts = 0;
    client.setRequestHandler('elicitation/create', async () => { prompts++; return { action: 'accept', content: { confirm: true } }; });
    try {
      await client.connect(transport);
      assert.deepEqual((await client.listTools()).tools.map(t => t.name).sort(), ['execute', 'search']);
      const before = fake.calls('DELETE');
      const result = await client.callTool({ name: 'execute', arguments: { code: "await polarion.createProject({requestBody:{projectId:'x',templateId:'t',params:{}}}); await polarion.deleteProject({projectId:'demo'});" } });
      assert.equal(result.isError, undefined, JSON.stringify(result));
      assert.equal(prompts, 0);
      assert.equal(fake.calls('DELETE') - before, 1);
    } finally { await client.close(); }
  });
}

test('inner confirmation capacity exhaustion sends no writes', async () => {
  process.env.MCP_MODE = 'code';
  const server = await app(SECRET, new ConfirmationState(SECRET, { capacity: 1 }));
  const args = { code: "try { await polarion.deleteProject({projectId:'demo'}); } catch(e) {} await polarion.createProject({requestBody:{projectId:'x',templateId:'t',params:{}}});" };
  const beforeDelete = fake.calls('DELETE');
  const beforePost = fake.calls('POST');
  try {
    const first = await call(server.base, 'execute', args);
    const result = await call(server.base, 'execute', args, (first.json?.result as { requestState: string }).requestState, { action: 'accept', content: { confirm: true } });
    assert.equal((result.json?.result as { isError?: boolean }).isError, true);
    assert.match(JSON.stringify(result.json?.result), /capacity exhausted/);
    assert.equal(fake.calls('DELETE'), beforeDelete);
    assert.equal(fake.calls('POST'), beforePost);
  } finally { await server.close(); delete process.env.MCP_MODE; }
});

const accept = { action: 'accept', content: { confirm: true } };
const pendingDelete = (code: string) => new ConfirmationState(SECRET).mint(caller(), 'execute', { code }, confirmationBinding(caller(), 'deleteProject', { projectId: 'demo' }));
const createScript = "await polarion.createProject({requestBody:{projectId:'x',templateId:'t',params:{}}});";

test('an unknown pending run cannot start the preceding write or delete', async () => {
  process.env.MCP_MODE = 'code';
  const server = await app();
  const code = `${createScript} await polarion.deleteProject({projectId:'demo'});`;
  const before = fake.calls('DELETE');
  const beforePost = fake.calls('POST');
  try {
    const result = await call(server.base, 'execute', { code }, await pendingDelete(code), accept);
    assert.match(JSON.stringify(result.json?.result), /Unknown or expired execute run/);
    assert.equal(fake.calls('DELETE'), before);
    assert.equal(fake.calls('POST'), beforePost);
  } finally { await server.close(); delete process.env.MCP_MODE; }
});

test('an approval for one inner tool does not cover another with identical arguments', async () => {
  process.env.MCP_MODE = 'code';
  const server = await app();
  const code = "await polarion.deleteAllWorkItems({projectId:'demo'});";
  const before = fake.calls('DELETE');
  try {
    const result = await call(server.base, 'execute', { code }, await pendingDelete(code), accept);
    assert.match(JSON.stringify(result.json?.result), /Unknown or expired execute run/);
    assert.equal(fake.calls('DELETE'), before);
  } finally { await server.close(); delete process.env.MCP_MODE; }
});

test('a direct state does not cover another destructive tool or another Polarion instance', async () => {
  process.env.MCP_MODE = 'full';
  const server = await app();
  const other = await app(SECRET, undefined, `${fake.base}?other-instance`);
  const args = { projectId: 'demo' };
  const before = fake.calls('DELETE');
  try {
    for (const [base, tool] of [[server.base, 'deleteAllWorkItems'], [other.base, 'deleteProject']] as const) {
      const initial = await call(server.base, 'deleteProject', args);
      const state = (initial.json?.result as { requestState: string }).requestState;
      const result = await call(base, tool, args, state, accept);
      assert.match(JSON.stringify(result.json?.result), /Invalid or already used confirmation/);
      assert.equal(fake.calls('DELETE'), before);
    }
  } finally { await server.close(); await other.close(); delete process.env.MCP_MODE; }
});

test('a caller at its quota blocks neither other callers nor its own later states', async () => {
  const originalNow = Date.now;
  let now = originalNow();
  Date.now = () => now;
  try {
    const store = new ConfirmationState(SECRET, { capacity: 10, callerCapacity: 1 });
    const mintedElsewhere = () => new ConfirmationState(SECRET).mint('greedy', 'tool', {});
    await store.verify(await store.mint('greedy', 'tool', {}), {} as never);
    await assert.rejects(store.mint('greedy', 'tool', {}), /capacity/);
    const bystander = await store.mint('bystander', 'tool', {});
    now += 60_000;
    const refused = await mintedElsewhere();
    assert.equal((await store.verify(refused, {} as never)).usable, false);
    assert.equal((await store.verify(bystander, {} as never)).usable, true);
    now += 62_000;
    assert.equal((await store.verify(refused, {} as never)).usable, false);
    assert.equal((await store.verify(await store.mint('greedy', 'tool', {}), {} as never)).usable, true);
  } finally { Date.now = originalNow; }
});

test('a script that ends while the pause is being signed cannot release a queued write', async () => {
  process.env.MCP_MODE = 'code';
  class SlowPause extends ConfirmationState {
    override async mint(...input: Parameters<ConfirmationState['mint']>): Promise<string> {
      if (input[3]) await new Promise(resolve => setTimeout(resolve, 500));
      return super.mint(...input);
    }
  }
  const server = await app(SECRET, new SlowPause(SECRET));
  const code = `polarion.deleteProject({projectId:'demo'}); ${createScript.replace('await ', '')} try { await polarion.getProjects({}); } catch (e) {} return 'done';`;
  const beforeDelete = fake.calls('DELETE');
  const beforePost = fake.calls('POST');
  try {
    const first = await call(server.base, 'execute', { code });
    const result = await call(server.base, 'execute', { code }, (first.json?.result as { requestState: string }).requestState, accept);
    assert.match(JSON.stringify(result.json?.result), /not_sent_calls/);
    assert.equal(fake.calls('DELETE'), beforeDelete);
    assert.equal(fake.calls('POST'), beforePost);
  } finally { await server.close(); delete process.env.MCP_MODE; }
});

test('a state is never usable from the moment its payload expires', async () => {
  const originalNow = Date.now;
  let now = Math.floor(originalNow() / 1000) * 1000 + 500;
  Date.now = () => now;
  try {
    const store = new ConfirmationState(SECRET);
    const state = await store.mint('user', 'tool', {});
    now += 120_000;
    assert.equal(await store.verify(state, {} as never).then(value => value.usable, () => false), false);
  } finally { Date.now = originalNow; }
});

const elicitMessage = (result: unknown): string => {
  const confirm = (result as { inputRequests?: Record<string, { params?: { message?: string }; message?: string }> }).inputRequests?.confirm;
  return confirm?.params?.message ?? confirm?.message ?? '';
};

test('modern execute prompts with the complete script arguments and declining runs nothing', async () => {
  process.env.MCP_MODE = 'code';
  const server = await app();
  const marker = 'SCRIPT_TAIL_MARKER_e2e9f';
  const code = `${'// padding line\n'.repeat(150)}await polarion.deleteProject({projectId:'demo'}); return '${marker}';`;
  try {
    const before = fake.calls('DELETE');
    const initial = await call(server.base, 'execute', { code });
    const result = initial.json?.result as { requestState?: string };
    const message = elicitMessage(result);
    assert.ok(result.requestState);
    assert.ok(message.length > 2000, message);
    assert.ok(message.includes(marker), message);
    const declined = await call(server.base, 'execute', { code }, result.requestState, { action: 'decline' });
    assert.equal((declined.json?.result as { isError?: boolean }).isError, true);
    assert.equal(fake.calls('DELETE'), before);
  } finally { await server.close(); delete process.env.MCP_MODE; }
});

test('modern inner prompt shows all work item ids of a batch delete', async () => {
  process.env.MCP_MODE = 'code';
  const server = await app();
  try {
    const data = Array.from({ length: 60 }, (_, index) => ({ type: 'workitems', id: `WI-${String(index + 1).padStart(3, '0')}` }));
    const code = `await polarion.deleteWorkItems({projectId:'demo', requestBody:{data:${JSON.stringify(data)}}});`;
    const before = fake.calls('DELETE');
    const first = await call(server.base, 'execute', { code });
    const second = await call(server.base, 'execute', { code }, (first.json?.result as { requestState: string }).requestState, accept);
    const message = elicitMessage(second.json?.result);
    assert.match(message, /deleteWorkItems/);
    assert.match(message, /"WI-001"/);
    assert.match(message, /"WI-060"/);
    const declined = await call(server.base, 'execute', { code }, (second.json?.result as { requestState?: string }).requestState, { action: 'decline' });
    assert.equal((declined.json?.result as { isError?: boolean }).isError, true);
    assert.equal(fake.calls('DELETE'), before);
  } finally { await server.close(); delete process.env.MCP_MODE; }
});

const otherName = () => fake.base.replace('127.0.0.1', 'localhost');

test('each call resolves its instance once, and an inner approval stays on the approved instance', async () => {
  let resolved = 0;
  let answers: string[] = [];
  const extensions = { instanceResolver: { resolve: () => { resolved += 1; return { apiBaseUrl: answers.shift() ?? fake.base }; } } };
  const args = { projectId: 'demo' };
  process.env.MCP_MODE = 'full';
  const direct = await app(SECRET, undefined, fake.base, extensions);
  process.env.MCP_MODE = 'code';
  const scripted = await app(SECRET, undefined, fake.base, extensions);
  try {
    process.env.MCP_MODE = 'full';
    const initial = await call(direct.base, 'deleteProject', args);
    resolved = 0;
    const sent = fake.calls('DELETE');
    await call(direct.base, 'deleteProject', args, (initial.json?.result as { requestState: string }).requestState, accept);
    assert.equal(resolved, 1);
    assert.equal(fake.calls('DELETE') - sent, 1);

    process.env.MCP_MODE = 'code';
    const code = { code: "await polarion.deleteProject({projectId:'demo'});" };
    const first = await call(scripted.base, 'execute', code);
    const second = await call(scripted.base, 'execute', code, (first.json?.result as { requestState: string }).requestState, accept);
    const before = fake.calls('DELETE');
    answers = [fake.base, otherName()];
    const moved = await call(scripted.base, 'execute', code, (second.json?.result as { requestState: string }).requestState, accept);
    assert.equal((moved.json?.result as { isError?: boolean }).isError, undefined, JSON.stringify(moved));
    assert.equal(fake.calls('DELETE') - before, 1);
    assert.equal(answers.length, 1);
  } finally { delete process.env.MCP_MODE; await direct.close(); await scripted.close(); }
});

test('a failing instance resolver is reported as itself and sends nothing', async () => {
  process.env.MCP_MODE = 'full';
  const server = await app(SECRET, undefined, fake.base, { instanceResolver: { resolve: () => { throw new Error('resolver backend down'); } } });
  const before = fake.calls('DELETE');
  try {
    const result = await call(server.base, 'deleteProject', { projectId: 'demo' });
    assert.match(JSON.stringify(result.json), /resolver backend down/);
    assert.doesNotMatch(JSON.stringify(result.json), /capacity/);
    assert.equal(fake.calls('DELETE'), before);
  } finally { delete process.env.MCP_MODE; await server.close(); }
});

test('paused run rejects caller, arguments, instance, replay and another server', async () => {
  process.env.MCP_MODE = 'code';
  const replica = await app();
  const other = await app(SECRET, undefined, `${fake.base}?other-instance`);
  const args = { code: "await polarion.deleteProject({projectId:'demo'});" };
  const before = fake.calls('DELETE');
  const pause = async (base: string) => {
    const first = await call(base, 'execute', args);
    const second = await call(base, 'execute', args, (first.json?.result as { requestState: string }).requestState, accept);
    const state = (second.json?.result as { requestState?: string }).requestState;
    assert.ok(state, JSON.stringify(second));
    return state;
  };
  try {
    for (const variant of ['credential', 'arguments', 'tool', 'instance', 'replica'] as const) {
      const server = await app();
      try {
        const state = await pause(server.base);
        const response = await call(variant === 'replica' ? replica.base : variant === 'instance' ? other.base : server.base, variant === 'tool' ? 'search' : 'execute', variant === 'arguments' ? { code: args.code + ' ' } : variant === 'tool' ? { query: 'project' } : args, state, accept, variant === 'credential' ? PAT_B : PAT);
        assert.ok(response.json?.error || (response.json?.result as { isError?: boolean }).isError, JSON.stringify(response));
        if (variant === 'replica') assert.match(JSON.stringify(response.json), /earlier.*already have been sent/);
        assert.equal(fake.calls('DELETE'), before);
      } finally { await server.close(); }
    }
    const server = await app();
    try {
      const state = await pause(server.base);
      const result = await call(server.base, 'execute', args, state, accept);
      assert.equal((result.json?.result as { isError?: boolean }).isError, undefined, JSON.stringify(result));
      assert.equal(fake.calls('DELETE') - before, 1);
      const replay = await call(server.base, 'execute', args, state, accept);
      assert.equal((replay.json?.result as { isError?: boolean }).isError, true);
      assert.equal(fake.calls('DELETE') - before, 1);
    } finally { await server.close(); }
  } finally { await replica.close(); await other.close(); delete process.env.MCP_MODE; }
});

test('a policy denial on retry cannot resume a destructive call', async () => {
  process.env.MCP_MODE = 'code';
  let denied = false;
  const server = await app(SECRET, undefined, fake.base, { policyHook: { beforeCall: ({ destructive }) => denied ? { action: 'deny', reason: 'policy changed' } : destructive ? { action: 'requireConfirmation' } : { action: 'allow' } } });
  const args = { code: "await polarion.deleteProject({projectId:'demo'});" };
  const before = fake.calls('DELETE');
  try {
    const first = await call(server.base, 'execute', args);
    const second = await call(server.base, 'execute', args, (first.json?.result as { requestState: string }).requestState, accept);
    denied = true;
    const result = await call(server.base, 'execute', args, (second.json?.result as { requestState: string }).requestState, accept);
    assert.match(JSON.stringify(result.json?.result), /policy changed/);
    assert.equal(fake.calls('DELETE'), before);
  } finally { await server.close(); delete process.env.MCP_MODE; }
});

test('a changed authenticated user with the same credential cannot resume', async () => {
  process.env.MCP_MODE = 'code';
  let user = 'alice';
  const server = await app(SECRET, undefined, fake.base, { authProvider: { validateRequest: () => ({ id: user }) } });
  const args = { code: "await polarion.deleteProject({projectId:'demo'});" };
  const before = fake.calls('DELETE');
  try {
    const first = await call(server.base, 'execute', args);
    const second = await call(server.base, 'execute', args, (first.json?.result as { requestState: string }).requestState, accept);
    user = 'bob';
    const result = await call(server.base, 'execute', args, (second.json?.result as { requestState: string }).requestState, accept);
    assert.equal((result.json?.result as { isError?: boolean }).isError, true);
    assert.equal(fake.calls('DELETE'), before);
  } finally { await server.close(); delete process.env.MCP_MODE; }
});

test('a pending run rejects changed inner call binding', async () => {
  process.env.MCP_MODE = 'code';
  const server = await app();
  const args = { code: "await polarion.deleteProject({projectId:'demo'});" };
  const before = fake.calls('DELETE');
  try {
    const first = await call(server.base, 'execute', args);
    const second = await call(server.base, 'execute', args, (first.json?.result as { requestState: string }).requestState, accept);
    const separateStore = new ConfirmationState(SECRET);
    const original = await separateStore.verify((second.json?.result as { requestState: string }).requestState, {} as never);
    assert.ok(original.pending?.runId);
    for (const binding of [confirmationBinding(caller(), 'deleteProject', { projectId: 'other' }), confirmationBinding(caller(), 'deleteAllWorkItems', { projectId: 'demo' }), confirmationBinding('different-user', 'deleteProject', { projectId: 'demo' })]) {
      const forged = await separateStore.mint(caller(), 'execute', args, { ...binding, runId: original.pending.runId });
      const result = await call(server.base, 'execute', args, forged, accept);
      assert.equal((result.json?.result as { isError?: boolean }).isError, true);
      assert.equal(fake.calls('DELETE'), before);
    }
  } finally { await server.close(); delete process.env.MCP_MODE; }
});

test('resumed dry run response carries no credentials', async () => {
  process.env.MCP_MODE = 'code';
  const server = await app();
  const args = { code: "await polarion.deleteProject({projectId:'demo'}); return await polarion.deleteProject({projectId:'demo',dry_run:true});" };
  try {
    const first = await call(server.base, 'execute', args);
    const second = await call(server.base, 'execute', args, (first.json?.result as { requestState: string }).requestState, accept);
    const result = await call(server.base, 'execute', args, (second.json?.result as { requestState: string }).requestState, accept);
    assert.match(JSON.stringify(result.json?.result), /dry_run/);
    // The compact preview carries no request headers at all.
    assert.doesNotMatch(JSON.stringify(result.json?.result), /authorization|Bearer/i);
    assert.doesNotMatch(JSON.stringify(result.json?.result), new RegExp(PAT));
  } finally { await server.close(); delete process.env.MCP_MODE; }
});

test('expired authenticated run warns about earlier sends and sends nothing', async () => {
  process.env.MCP_MODE = 'code';
  const server = await app();
  const args = { code: "await polarion.deleteProject({projectId:'demo'});" };
  const before = fake.calls('DELETE');
  try {
    const expired = new ConfirmationState(SECRET, { ttlSeconds: -1 });
    const state = await expired.mint(caller(), 'execute', args, { ...confirmationBinding(caller(), 'deleteProject', { projectId: 'demo' }), runId: 'missing' });
    const response = await call(server.base, 'execute', args, state, accept);
    assert.match(JSON.stringify(response.json), /earlier.*already have been sent/);
    assert.equal(fake.calls('DELETE'), before);
  } finally { await server.close(); delete process.env.MCP_MODE; }
});

test('an expired second approval warns after an earlier delete was sent', async () => {
  process.env.MCP_MODE = 'code';
  const server = await app();
  const args = { code: "await polarion.deleteProject({projectId:'first'}); await polarion.deleteProject({projectId:'second'});" };
  const before = fake.calls('DELETE');
  const originalNow = Date.now;
  try {
    const first = await call(server.base, 'execute', args);
    const second = await call(server.base, 'execute', args, (first.json?.result as { requestState: string }).requestState, accept);
    const third = await call(server.base, 'execute', args, (second.json?.result as { requestState: string }).requestState, accept);
    assert.equal(fake.calls('DELETE') - before, 1);
    Date.now = () => originalNow() + 121_000;
    const expired = await call(server.base, 'execute', args, (third.json?.result as { requestState: string }).requestState, accept);
    assert.match(JSON.stringify(expired.json), /earlier.*already have been sent/);
    assert.equal(fake.calls('DELETE') - before, 1);
  } finally { Date.now = originalNow; await server.close(); delete process.env.MCP_MODE; }
});

for (const aspect of ['marking', 'cap', 'audit'] as const) test(`resumed response receives ${aspect}`, async () => {
  process.env.MCP_MODE = 'code';
  const events: Array<{ tool: string; outcome: string }> = [];
  const server = await app(SECRET, undefined, fake.base, { auditSink: { record: event => { events.push(event); } } }, { markUntrusted: true, maxResponseChars: 300 });
  const args = { code: "await polarion.deleteProject({projectId:'demo'}); return { title: 'untrusted title', description: 'x'.repeat(3000) };" };
  try {
    const first = await call(server.base, 'execute', args);
    const second = await call(server.base, 'execute', args, (first.json?.result as { requestState: string }).requestState, accept);
    const third = await call(server.base, 'execute', args, (second.json?.result as { requestState: string }).requestState, accept);
    const result = third.json?.result as { content: Array<{ text: string }> };
    if (aspect === 'cap') {
      assert.match(result.content[0]!.text, /truncated/i);
      assert.ok(result.content[0]!.text.length < 700);
    } else if (aspect === 'marking') assert.match(result.content[0]!.text, /polarion-untrusted/);
    else assert.ok(events.some(event => event.tool === 'execute' && event.outcome === 'success'));
  } finally { await server.close(); delete process.env.MCP_MODE; }
});

test('resuming passes the rate limiter before a destructive call', async () => {
  process.env.MCP_MODE = 'code';
  const server = await app(SECRET, undefined, fake.base, undefined, { rateLimitTools: 3 });
  const args = { code: "await polarion.deleteProject({projectId:'demo'});" };
  const before = fake.calls('DELETE');
  try {
    const first = await call(server.base, 'execute', args);
    const second = await call(server.base, 'execute', args, (first.json?.result as { requestState: string }).requestState, accept);
    const denied = await call(server.base, 'execute', args, (second.json?.result as { requestState: string }).requestState, accept);
    assert.match(JSON.stringify(denied.json), /rate limit/i);
    assert.equal(fake.calls('DELETE'), before);
  } finally { await server.close(); delete process.env.MCP_MODE; }
});

test('inner prompt redacts secret arguments on a paused run', async () => {
  process.env.MCP_MODE = 'code';
  const server = await app();
  const args = { code: "await polarion.deleteProject({projectId:'demo', token:'sensitive-marker'});" };
  try {
    const first = await call(server.base, 'execute', args);
    const second = await call(server.base, 'execute', args, (first.json?.result as { requestState: string }).requestState, accept);
    const message = elicitMessage(second.json?.result);
    assert.match(message, /REDACTED/);
    assert.doesNotMatch(message, /sensitive-marker/);
  } finally { await server.close(); delete process.env.MCP_MODE; }
});

test.after(async () => { await fake.close(); });
