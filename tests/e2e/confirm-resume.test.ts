import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { AddressInfo } from 'node:net';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { createFakePolarion, PAT, PAT_B, SECRET, rawRpc, stdioEnv } from './compat-helpers.js';
import { createMcpHttpApp, type McpHttpAppOptions } from '../../src/mcp-http-server.js';
import { ConfirmationState } from '../../src/confirmation-state.js';
import { Sealer } from '../../src/sealed.js';
import { API_BASE_URL } from '../../src/config.js';

const fake = await createFakePolarion();
const script = `const all = []; all.push(await polarion.createProject({requestBody:{projectId:'created',templateId:'t',params:{}}})); for (const id of ['one','two','three']) all.push(await polarion.deleteProject({projectId:id})); return all;`;
const meta = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': { elicitation: { form: {} } }, 'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1' } };
const headers = { 'mcp-protocol-version': '2026-07-28', 'mcp-method': 'tools/call', 'mcp-name': 'execute' };
async function app(confirmationState?: ConfirmationState, overrides: Partial<McpHttpAppOptions> = {}) {
  process.env.MCP_MODE = 'code';
  const instance = createMcpHttpApp({ validateToken: async token => token === PAT || token === PAT_B, tokenSecret: SECRET, apiBaseUrl: fake.base, confirmDestructive: true, verifyWrites: false, confirmationState, ...overrides });
  const server = createServer(instance.app); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: async () => { await instance.closeAllSessions(); await new Promise<void>(resolve => server.close(() => resolve())); delete process.env.MCP_MODE; } };
}
async function rpc(base: string, token: string, state?: string, code = script) {
  return rawRpc(base, token, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'execute', arguments: { code }, _meta: meta, ...(state ? { requestState: state, inputResponses: { confirm: { action: 'accept', content: { confirm: true } } } } : {}) } }, headers);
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
test('a read token cannot resume a write caller paused run', async () => {
  const server = await app(undefined, { publicUrl: new URL('https://mcp.example') });
  const sealer = new Sealer(SECRET, API_BASE_URL);
  const token = (scope: string) => sealer.seal('a', { p: PAT, s: [scope], aud: 'https://mcp.example/mcp', e: Date.now() + 60000 });
  const write = token('polarion:write'); const read = token('polarion:read');
  const code = "await polarion.deleteProject({projectId:'demo'});";
  const start = fake.requests.length;
  try {
    const first = await rpc(server.base, write, undefined, code);
    const state = (first.json?.result as { requestState?: string })?.requestState;
    assert.ok(state, JSON.stringify(first));
    const rejected = await rpc(server.base, read, state, code);
    assert.ok(rejected.json?.error || (rejected.json?.result as { isError?: boolean })?.isError, JSON.stringify(rejected));
    assert.deepEqual(fake.requests.slice(start).filter(request => request.method !== 'GET'), []);
  } finally { await server.close(); }
});
test('changed tool restrictions stop a paused run without sending the write', async () => {
  const server = await app();
  try {
    const first = await rpc(server.base, PAT);
    const paused = await rpc(server.base, PAT, (first.json?.result as { requestState: string }).requestState);
    const state = (paused.json?.result as { requestState: string }).requestState;
    const before = fake.calls('DELETE');
    const rejected = await rawRpc(server.base, PAT, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'execute', arguments: { code: script }, _meta: meta, requestState: state, inputResponses: { confirm: { action: 'accept', content: { confirm: true } } } } }, { ...headers, 'x-mcp-readonly': 'true' });
    assert.match(JSON.stringify(rejected.json), /tool restrictions differ/i);
    assert.match(JSON.stringify(rejected.json), /paused script was stopped/i);
    assert.match(JSON.stringify(rejected.json), /1 write call\(s\).*already sent.*verified/i);
    assert.equal(fake.calls('DELETE'), before);
    for (let index = 0; index < 2; index++) {
      const firstReplacement = await rpc(server.base, PAT);
      const replacement = await rpc(server.base, PAT, (firstReplacement.json?.result as { requestState: string }).requestState);
      assert.ok((replacement.json?.result as { requestState?: string }).requestState, JSON.stringify(replacement));
    }
  } finally { await server.close(); }
});

for (const failure of ['changed arguments', 'policy denial', 'instance resolver error'] as const) {
  test(`${failure} on resume stops the current approval`, async () => {
    let fail = false;
    const server = await app(undefined, { extensions: {
      policyHook: { beforeCall: ({ destructive }) => fail && failure === 'policy denial' ? { action: 'deny', reason: 'policy denied' } : destructive ? { action: 'requireConfirmation' } : { action: 'allow' } },
      instanceResolver: { resolve: () => { if (fail && failure === 'instance resolver error') throw new Error('instance failed'); return { apiBaseUrl: fake.base }; } },
    } });
    const code = "await polarion.deleteProject({projectId:'demo'});";
    const before = fake.calls('DELETE');
    try {
      const first = await rpc(server.base, PAT, undefined, code);
      const paused = await rpc(server.base, PAT, (first.json?.result as { requestState: string }).requestState, code);
      fail = true;
      const result = await rpc(server.base, PAT, (paused.json?.result as { requestState: string }).requestState, failure === 'changed arguments' ? `${code} return 1;` : code);
      assert.match(JSON.stringify(result.json), /paused script was stopped.*No write calls were sent/i);
      assert.equal(fake.calls('DELETE'), before);
    } finally { await server.close(); }
  });
}

test('changed tool on resume stops the current approval', async () => {
  const server = await app();
  const code = "await polarion.deleteProject({projectId:'demo'});";
  const before = fake.calls('DELETE');
  try {
    const first = await rpc(server.base, PAT, undefined, code);
    const paused = await rpc(server.base, PAT, (first.json?.result as { requestState: string }).requestState, code);
    const result = await rawRpc(server.base, PAT, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'search', arguments: { query: 'project' }, _meta: meta, requestState: (paused.json?.result as { requestState: string }).requestState, inputResponses: { confirm: { action: 'accept', content: { confirm: true } } } } }, { ...headers, 'mcp-name': 'search' });
    assert.match(JSON.stringify(result.json), /paused script was stopped.*No write calls were sent/i);
    assert.equal(fake.calls('DELETE'), before);
  } finally { await server.close(); }
});

test('another token cannot consume or stop the current approval', async () => {
  const server = await app();
  const code = "await polarion.deleteProject({projectId:'demo'});";
  try {
    const first = await rpc(server.base, PAT, undefined, code);
    const paused = await rpc(server.base, PAT, (first.json?.result as { requestState: string }).requestState, code);
    const state = (paused.json?.result as { requestState: string }).requestState;
    const rejected = await rpc(server.base, PAT_B, state, code);
    assert.match(JSON.stringify(rejected.json), /invalid or already used/i);
    const accepted = await rpc(server.base, PAT, state, code);
    assert.equal((accepted.json?.result as { isError?: boolean }).isError, undefined, JSON.stringify(accepted));
  } finally { await server.close(); }
});

test('confirmation capacity failure after a write reports the write count', async () => {
  const server = await app(new ConfirmationState(SECRET, { callerCapacity: 2 }));
  try {
    const first = await rpc(server.base, PAT);
    const paused = await rpc(server.base, PAT, (first.json?.result as { requestState: string }).requestState);
    const failed = await rpc(server.base, PAT, (paused.json?.result as { requestState: string }).requestState);
    assert.match(JSON.stringify(failed.json), /Call not sent: Confirmation capacity exhausted/);
    assert.match(JSON.stringify(failed.json), /2 write call\(s\).*already sent/);
  } finally { await server.close(); }
});

test('replaying an earlier approval does not stop the current pause', async () => {
  const server = await app();
  try {
    const initial = await rpc(server.base, PAT);
    const first = await rpc(server.base, PAT, (initial.json?.result as { requestState: string }).requestState);
    const state1 = (first.json?.result as { requestState: string }).requestState;
    const second = await rpc(server.base, PAT, state1);
    const state2 = (second.json?.result as { requestState: string }).requestState;
    assert.ok(state2);
    const replay = await rpc(server.base, PAT, state1);
    assert.match(JSON.stringify(replay.json), /invalid or already used/i);
    const next = await rpc(server.base, PAT, state2);
    assert.ok((next.json?.result as { requestState?: string }).requestState, JSON.stringify(next));
  } finally { await server.close(); }
});

for (const failure of ['auth', 'rate'] as const) {
  test(`${failure} failure on resume stops the run and releases its slot`, async () => {
    let rejectAuth = false;
    const originalNow = Date.now; let offset = 0;
    if (failure === 'rate') Date.now = () => originalNow() + offset;
    const server = await app(undefined, failure === 'auth' ? { extensions: { authProvider: { validateRequest: ({ userScope }) => { if (rejectAuth) throw new Error('auth failure'); return { id: userScope ?? 'anonymous' }; } } } } : { rateLimitTools: 3 });
    const code = "await polarion.deleteProject({projectId:'demo'});";
    const send = (state?: string) => rpc(server.base, PAT, state, code);
    const before = fake.calls('DELETE');
    try {
      const initial = await send();
      const paused = await send((initial.json?.result as { requestState: string }).requestState);
      const state = (paused.json?.result as { requestState: string }).requestState;
      assert.ok(state, JSON.stringify(paused));
      rejectAuth = true;
      const failed = await send(state);
      assert.match(JSON.stringify(failed.json), failure === 'auth' ? /auth failure/i : /rate limit/i);
      assert.match(JSON.stringify(failed.json), /paused script was stopped.*No write calls were sent/i);
      assert.equal(fake.calls('DELETE'), before);
      rejectAuth = false;
      for (let index = 0; index < 2; index++) {
        if (failure === 'rate') offset += 61_000;
        const replacement = await send();
        const next = await send((replacement.json?.result as { requestState: string }).requestState);
        assert.ok((next.json?.result as { requestState?: string }).requestState, JSON.stringify(next));
      }
    } finally { Date.now = originalNow; await server.close(); }
  });
}

for (const kind of ['http', 'stdio'] as const) {
  test(`${kind}: closing during a resumed script sends no further writes`, { timeout: 20_000 }, async () => {
    let entered!: () => void; let release!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    const writes: string[] = [];
    const upstream = createServer((req, res) => {
      if (req.method === 'DELETE') { writes.push('DELETE'); entered(); void gate.then(() => { res.writeHead(204).end(); }); return; }
      if (req.method === 'POST') writes.push('POST');
      res.writeHead(200, { 'content-type': 'application/json' }).end('{"data":[]}');
    });
    upstream.listen(0, '127.0.0.1'); await once(upstream, 'listening');
    const upstreamBase = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}/polarion/rest/v1`;
    const args = { code: "await polarion.deleteProject({projectId:'slow'}); for (let i=0;i<3;i++) await polarion.createProject({requestBody:{projectId:'later'+i,templateId:'t',params:{}}});" };
    const request = (id: number, state?: string) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'execute', arguments: args, _meta: meta, ...(state ? { requestState: state, inputResponses: { confirm: { action: 'accept', content: { confirm: true } } } } : {}) } });
    let close: () => Promise<void>;
    let cleanup: () => Promise<void>;
    try {
      if (kind === 'http') {
        process.env.MCP_MODE = 'code';
        const instance = createMcpHttpApp({ validateToken: async () => true, tokenSecret: SECRET, apiBaseUrl: upstreamBase, confirmDestructive: true, verifyWrites: false });
        const listener = createServer(instance.app); listener.listen(0, '127.0.0.1'); await once(listener, 'listening');
        const base = `http://127.0.0.1:${(listener.address() as AddressInfo).port}`;
        const initial = await rawRpc(base, PAT, request(1), headers);
        const paused = await rawRpc(base, PAT, request(2, (initial.json?.result as { requestState: string }).requestState), headers);
        const pending = rawRpc(base, PAT, request(3, (paused.json?.result as { requestState: string }).requestState), headers).catch(() => undefined);
        close = async () => { await instance.closeAllSessions(); };
        cleanup = async () => { await instance.closeAllSessions(); listener.closeAllConnections(); await new Promise<void>(resolve => listener.close(() => resolve())); await pending; delete process.env.MCP_MODE; };
      } else {
        const child = spawn(process.execPath, ['build/index.js'], { env: stdioEnv(upstreamBase, { MCP_MODE: 'code', MCP_CONFIRM_DESTRUCTIVE: 'true', MCP_VERIFY_WRITES: 'false', MCP_TOKEN_SECRET: SECRET, API_BASE_URL: upstreamBase }), stdio: ['pipe', 'pipe', 'ignore'] });
        const lines = createInterface({ input: child.stdout });
        const send = async (id: number, state?: string) => {
          const response = once(lines, 'line');
          child.stdin.write(`${JSON.stringify(request(id, state))}\n`);
          return JSON.parse(String((await response)[0])) as { result: { requestState: string } };
        };
        const initial = await send(1);
        const paused = await send(2, initial.result.requestState);
        child.stdin.write(`${JSON.stringify(request(3, paused.result.requestState))}\n`);
        const exited = once(child, 'exit');
        // A cancelled script lets the process exit; waiting for that covers any write it would still send.
        close = async () => { child.stdin.end(); await exited; };
        cleanup = async () => { lines.close(); child.kill('SIGKILL'); await exited; };
      }
      try {
        await started;
        const closing = close();
        await new Promise(resolve => setTimeout(resolve, 100));
        release(); await closing;
        await new Promise(resolve => setTimeout(resolve, 3_000));
        assert.deepEqual(writes, ['DELETE']);
      } finally { release(); await cleanup(); }
    } finally { release(); upstream.closeAllConnections(); await new Promise<void>(resolve => upstream.close(() => resolve())); }
  });
}

for (const [name, params, extraHeaders, message] of [
  ['an unknown tool', { name: 'nope', arguments: {} }, { 'mcp-name': 'nope' }, /Unknown tool requested[\s\S]*paused script was stopped.*No write calls were sent/i],
  ['no form elicitation capability', { _meta: { ...meta, 'io.modelcontextprotocol/clientCapabilities': {} } }, {}, /does not declare form elicitation[\s\S]*paused script was stopped.*No write calls were sent/i],
] as const) {
  test(`a retry with ${name} stops the run and releases its slot`, async () => {
    const server = await app();
    const code = "await polarion.deleteProject({projectId:'demo'});";
    const before = fake.calls('DELETE');
    const pause = async () => {
      const first = await rpc(server.base, PAT, undefined, code);
      const paused = await rpc(server.base, PAT, (first.json?.result as { requestState: string }).requestState, code);
      return (paused.json?.result as { requestState?: string }).requestState;
    };
    try {
      const requestState = await pause();
      assert.ok(requestState);
      const failed = await rawRpc(server.base, PAT, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'execute', arguments: { code }, _meta: meta, requestState, inputResponses: { confirm: { action: 'accept', content: { confirm: true } } }, ...(params as Record<string, unknown>) } }, { ...headers, ...extraHeaders });
      assert.match(JSON.stringify(failed.json), message);
      assert.equal(fake.calls('DELETE'), before);
      for (let index = 0; index < 2; index++) assert.ok(await pause());
    } finally { await server.close(); }
  });
}

test('another method cannot consume the current approval', async () => {
  const server = await app();
  const code = "await polarion.deleteProject({projectId:'demo'});";
  const before = fake.calls('DELETE');
  try {
    const first = await rpc(server.base, PAT, undefined, code);
    const paused = await rpc(server.base, PAT, (first.json?.result as { requestState: string }).requestState, code);
    const state = (paused.json?.result as { requestState: string }).requestState;
    await rawRpc(server.base, PAT, { jsonrpc: '2.0', id: 1, method: 'prompts/get', params: { name: 'nope', _meta: meta, requestState: state, inputResponses: { confirm: { action: 'accept', content: { confirm: true } } } } }, { ...headers, 'mcp-method': 'prompts/get', 'mcp-name': 'nope' });
    const accepted = await rpc(server.base, PAT, state, code);
    assert.equal((accepted.json?.result as { isError?: boolean }).isError, undefined, JSON.stringify(accepted));
    assert.equal(fake.calls('DELETE'), before + 1);
  } finally { await server.close(); }
});
for (const kind of ['http', 'stdio'] as const) {
  for (const sent of [0, 1]) for (const action of ['decline', 'cancel'] as const) {
    test(`${kind}: ${action} reports ${sent} previously sent writes`, async () => {
      const server = kind === 'http' ? await app() : undefined;
      const transport = server ? new StreamableHTTPClientTransport(new URL(`${server.base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${PAT}` } } }) : new StdioClientTransport({ command: process.execPath, args: ['build/index.js'], env: stdioEnv(fake.base, { MCP_MODE: 'code', MCP_CONFIRM_DESTRUCTIVE: 'true', MCP_VERIFY_WRITES: 'false', MCP_TOKEN_SECRET: SECRET }) });
      const client = new Client({ name: 'decline-count', version: '1' }, { capabilities: { elicitation: { form: {} } }, versionNegotiation: { mode: 'auto' } });
      let prompts = 0;
      client.setRequestHandler('elicitation/create', async () => ++prompts === sent + 2 ? { action } : { action: 'accept', content: { confirm: true } });
      const before = fake.calls('DELETE');
      try {
        await client.connect(transport);
        const result = await client.callTool({ name: 'execute', arguments: { code: "await polarion.deleteProject({projectId:'one'}); await polarion.deleteProject({projectId:'two'});" } });
        assert.equal(fake.calls('DELETE') - before, sent);
        assert.match(JSON.stringify(result), sent ? /1 write call.*already sent.*remain applied.*verified/i : /No write calls were sent/i);
      } finally { await client.close(); await server?.close(); }
    });
  }
}

for (const kind of ['http', 'stdio'] as const) for (const cancel of [false, true]) {
  test(`${kind}: ${cancel ? 'cancellation' : 'progress'} follows the resuming request`, async () => {
    const server = kind === 'http' ? await app() : undefined;
    const transport = server ? new StreamableHTTPClientTransport(new URL(`${server.base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${PAT}` } } }) : new StdioClientTransport({ command: process.execPath, args: ['build/index.js'], env: stdioEnv(fake.base, { MCP_MODE: 'code', MCP_CONFIRM_DESTRUCTIVE: 'true', MCP_VERIFY_WRITES: 'false', MCP_TOKEN_SECRET: SECRET }) });
    const client = new Client({ name: 'resume-progress', version: '1' }, { capabilities: { elicitation: { form: {} } }, versionNegotiation: { mode: 'auto' } });
    client.setRequestHandler('elicitation/create', async () => ({ action: 'accept', content: { confirm: true } }));
    const progress: number[] = [];
    const controller = new AbortController();
    const beforeDelete = fake.calls('DELETE'); const beforePost = fake.calls('POST');
    try {
      await client.connect(transport);
      const code = "await polarion.deleteProject({projectId:'first'}); await polarion.run_job_and_wait({requestBody:{jobId:'compat-factory'}}); await polarion.deleteProject({projectId:'later'});";
      const pending = client.callTool({ name: 'execute', arguments: { code } }, { signal: controller.signal, onprogress: event => { if (event.message?.includes('Job compat-job')) { progress.push(event.progress); if (cancel) controller.abort(); } } });
      if (cancel) await assert.rejects(pending, /abort/i);
      else assert.equal((await pending).isError, undefined);
      await new Promise(resolve => setTimeout(resolve, 100));
      assert.ok(progress.length >= 1);
      assert.equal(fake.calls('DELETE') - beforeDelete, cancel ? 1 : 2);
      assert.equal(fake.calls('POST') - beforePost, 1);
    } finally { await client.close(); await server?.close(); }
  });
}

for (const kind of ['http', 'stdio'] as const) {
  test(`${kind}: aborting the finished request does not abort its paused run`, async () => {
    const server = kind === 'http' ? await app() : undefined;
    const transport = server ? new StreamableHTTPClientTransport(new URL(`${server.base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${PAT}` } } }) : new StdioClientTransport({ command: process.execPath, args: ['build/index.js'], env: stdioEnv(fake.base, { MCP_MODE: 'code', MCP_CONFIRM_DESTRUCTIVE: 'true', MCP_VERIFY_WRITES: 'false', MCP_TOKEN_SECRET: SECRET }) });
    const client = new Client({ name: 'finished-abort', version: '1' }, { capabilities: { elicitation: { form: {} } }, versionNegotiation: { mode: 'auto' }, inputRequired: { autoFulfill: false } });
    const args = { name: 'execute', arguments: { code: "await polarion.deleteProject({projectId:'demo'});" } };
    const answer = { confirm: { action: 'accept', content: { confirm: true } } };
    const before = fake.calls('DELETE');
    const controller = new AbortController();
    try {
      await client.connect(transport);
      const first = await client.callTool(args, { allowInputRequired: true }) as unknown as { requestState: string };
      const second = await client.callTool({ ...args, requestState: first.requestState, inputResponses: answer } as never, { allowInputRequired: true, signal: controller.signal }) as unknown as { requestState: string };
      assert.ok(second.requestState);
      controller.abort();
      const done = await client.callTool({ ...args, requestState: second.requestState, inputResponses: answer } as never, { allowInputRequired: true });
      assert.equal(done.isError, undefined, JSON.stringify(done));
      assert.equal(fake.calls('DELETE') - before, 1);
    } finally { await client.close(); await server?.close(); }
  });
}

test('SDK default round limit permits nine approvals then reports the next call not sent', async () => {
  const server = await app();
  const client = new Client({ name: 'nine-approvals', version: '1' }, { capabilities: { elicitation: { form: {} } }, versionNegotiation: { mode: 'auto' } });
  let prompts = 0;
  client.setRequestHandler('elicitation/create', async () => { prompts++; return { action: 'accept', content: { confirm: true } }; });
  const before = fake.calls('DELETE');
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(`${server.base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${PAT}` } } }));
    const result = await client.callTool({ name: 'execute', arguments: { code: "for (let i=0;i<10;i++) await polarion.deleteProject({projectId:'p'+i});" } });
    assert.equal(prompts, 10);
    assert.equal(fake.calls('DELETE') - before, 9);
    assert.match(JSON.stringify(result), /not_sent_calls/);
  } finally { await client.close(); await server.close(); }
});

test('parallel destructive calls receive distinct ordered approvals and are sent once', async () => {
  const server = await app();
  const client = new Client({ name: 'parallel-accept', version: '1' }, { capabilities: { elicitation: { form: {} } }, versionNegotiation: { mode: 'auto' } });
  const messages: string[] = [];
  client.setRequestHandler('elicitation/create', async request => { messages.push(request.params.message); return { action: 'accept', content: { confirm: true } }; });
  const start = fake.requests.length;
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(`${server.base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${PAT}` } } }));
    const result = await client.callTool({ name: 'execute', arguments: { code: "await Promise.all(['one','two','three'].map(projectId=>polarion.deleteProject({projectId})));" } });
    const writes = fake.requests.slice(start).filter(item => item.method === 'DELETE');
    assert.equal(result.isError, undefined, JSON.stringify(result));
    assert.equal(messages.length, 4);
    for (const [i, id] of ['one', 'two', 'three'].entries()) {
      assert.match(messages[i + 1]!, new RegExp(id));
      assert.equal(writes.filter(item => item.path.endsWith(`/${id}`)).length, 1);
    }
    assert.equal(writes.length, 3);
  } finally { await client.close(); await server.close(); }
});

test('parallel destructive calls prompt in order and a declined second call is not sent', async () => {
  const server = await app();
  const client = new Client({ name: 'parallel-decline', version: '1' }, { capabilities: { elicitation: { form: {} } }, versionNegotiation: { mode: 'auto' } });
  const messages: string[] = [];
  client.setRequestHandler('elicitation/create', async request => { messages.push(request.params.message); return messages.length === 3 ? { action: 'decline' } : { action: 'accept', content: { confirm: true } }; });
  const start = fake.requests.length;
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(`${server.base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${PAT}` } } }));
    const result = await client.callTool({ name: 'execute', arguments: { code: "await Promise.all(['one','two','three'].map(projectId=>polarion.deleteProject({projectId})));" } });
    const writes = fake.requests.slice(start).filter(item => item.method === 'DELETE');
    assert.equal(messages.length, 3);
    assert.match(messages[1]!, /one/);
    assert.match(messages[2]!, /two/);
    assert.equal(writes.length, 1);
    assert.ok(writes[0]!.path.endsWith('/one'));
    assert.match(JSON.stringify(result), /1 write call.*already sent/);
  } finally { await client.close(); await server.close(); }
});

test('paused runs obey caller and process limits and shutdown releases slots', async () => {
  process.env.MCP_MODE = 'code';
  const instance = createMcpHttpApp({ validateToken: async () => true, tokenSecret: SECRET, apiBaseUrl: fake.base, confirmDestructive: true });
  const listener = createServer(instance.app); listener.listen(0, '127.0.0.1'); await once(listener, 'listening');
  const base = `http://127.0.0.1:${(listener.address() as AddressInfo).port}`;
  const args = { code: "await polarion.deleteProject({projectId:'demo'});" };
  const send = async (token: string, state?: string, action = 'accept') => rawRpc(base, token, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'execute', arguments: args, _meta: meta, ...(state ? { requestState: state, inputResponses: { confirm: { action, ...(action === 'accept' ? { content: { confirm: true } } : {}) } } } : {}) } }, headers);
  const pause = async (token: string) => { const first = await send(token); return send(token, (first.json?.result as { requestState: string }).requestState); };
  const before = fake.calls('DELETE');
  try {
    const initial = await Promise.all([pause('caller-a'), pause('caller-a')]);
    assert.ok(initial.every(item => (item.json?.result as { requestState?: string }).requestState));
    const denied = await pause('caller-a');
    assert.match(JSON.stringify(denied.json), /caller limit of 2 paused runs/);
    for (const [index, action] of ['decline', 'cancel'].entries()) {
      const stopped = await send('caller-a', (initial[index]!.json?.result as { requestState: string }).requestState, action);
      assert.equal((stopped.json?.result as { isError?: boolean }).isError, true);
      const replacement = await pause('caller-a');
      assert.ok((replacement.json?.result as { requestState?: string }).requestState);
    }
    const rest = await Promise.all(['caller-b','caller-b','caller-c','caller-c','caller-d','caller-d'].map(pause));
    assert.ok(rest.every(item => (item.json?.result as { requestState?: string }).requestState));
    const full = await pause('caller-e');
    assert.match(JSON.stringify(full.json), /process limit of 8 paused runs/);
    assert.equal(fake.calls('DELETE'), before);
  } finally { await instance.closeAllSessions(); await new Promise<void>(resolve => listener.close(() => resolve())); delete process.env.MCP_MODE; }
  const fresh = await app();
  try {
    const first = await rawRpc(fresh.base, PAT, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'execute', arguments: args, _meta: meta } }, headers);
    const second = await rawRpc(fresh.base, PAT, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'execute', arguments: args, _meta: meta, requestState: (first.json?.result as { requestState: string }).requestState, inputResponses: { confirm: { action: 'accept', content: { confirm: true } } } } }, headers);
    assert.ok((second.json?.result as { requestState?: string }).requestState);
  } finally { await fresh.close(); }
});

test('a request cannot reserve a pause after shutdown begins', async () => {
  let release!: () => void;
  let entered!: () => void;
  const blocked = new Promise<void>(resolve => { entered = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  process.env.MCP_MODE = 'code';
  const instance = createMcpHttpApp({ validateToken: async () => true, tokenSecret: SECRET, apiBaseUrl: fake.base, extensions: { policyHook: { beforeCall: async ({ tool, destructive }) => { if (tool === 'deleteProject') { entered(); await gate; } return destructive ? { action: 'requireConfirmation' } : { action: 'allow' }; } } } });
  const listener = createServer(instance.app); listener.listen(0, '127.0.0.1'); await once(listener, 'listening');
  const base = `http://127.0.0.1:${(listener.address() as AddressInfo).port}`;
  const args = { code: "await polarion.deleteProject({projectId:'demo'});" };
  const send = async (state?: string) => rawRpc(base, PAT, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'execute', arguments: args, _meta: meta, ...(state ? { requestState: state, inputResponses: { confirm: { action: 'accept', content: { confirm: true } } } } : {}) } }, headers);
  const before = fake.calls('DELETE');
  try {
    const first = await send();
    const pending = send((first.json?.result as { requestState: string }).requestState).catch(() => undefined);
    await blocked;
    const closing = instance.closeAllSessions();
    release();
    await closing;
    await pending;
    assert.equal(fake.calls('DELETE'), before);
  } finally { release(); await instance.closeAllSessions(); listener.closeAllConnections(); await new Promise<void>(resolve => listener.close(() => resolve())); delete process.env.MCP_MODE; }
});

test('shutdown during prompt signing disposes the run and sends nothing', async () => {
  let release!: () => void;
  let entered!: () => void;
  const signing = new Promise<void>(resolve => { entered = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  class SlowConfirmation extends ConfirmationState {
    override async mint(...input: Parameters<ConfirmationState['mint']>): Promise<string> {
      if (input[3]) { entered(); await gate; }
      return super.mint(...input);
    }
  }
  process.env.MCP_MODE = 'code';
  const instance = createMcpHttpApp({ validateToken: async () => true, tokenSecret: SECRET, apiBaseUrl: fake.base, confirmDestructive: true, confirmationState: new SlowConfirmation(SECRET) });
  const listener = createServer(instance.app); listener.listen(0, '127.0.0.1'); await once(listener, 'listening');
  const base = `http://127.0.0.1:${(listener.address() as AddressInfo).port}`;
  const args = { code: "await polarion.deleteProject({projectId:'demo'});" };
  const send = async (state?: string) => rawRpc(base, PAT, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'execute', arguments: args, _meta: meta, ...(state ? { requestState: state, inputResponses: { confirm: { action: 'accept', content: { confirm: true } } } } : {}) } }, headers);
  const before = fake.calls('DELETE');
  try {
    const first = await send();
    const pending = send((first.json?.result as { requestState: string }).requestState).catch(() => undefined);
    await signing;
    const closing = instance.closeAllSessions();
    release();
    await closing;
    await pending;
    assert.equal(fake.calls('DELETE'), before);
  } finally { release(); await instance.closeAllSessions(); listener.closeAllConnections(); await new Promise<void>(resolve => listener.close(() => resolve())); delete process.env.MCP_MODE; }
});

test('pause timer expires the sandbox and releases its slot', async () => {
  const server = await app(new ConfirmationState(SECRET, { pauseTimeoutMs: 2000 }));
  const before = fake.calls('DELETE');
  const args = { code: "await polarion.deleteProject({projectId:'demo'});" };
  const send = async (state?: string) => rawRpc(server.base, PAT, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'execute', arguments: args, _meta: meta, ...(state ? { requestState: state, inputResponses: { confirm: { action: 'accept', content: { confirm: true } } } } : {}) } }, headers);
  try {
    const first = await send(); const second = await send((first.json?.result as { requestState: string }).requestState);
    const state = (second.json?.result as { requestState: string }).requestState;
    assert.ok(state);
    await new Promise(resolve => setTimeout(resolve, 2200));
    const expired = await send(state);
    assert.match(JSON.stringify(expired.json), /expired execute run/);
    assert.equal(fake.calls('DELETE'), before);
    const next = await Promise.all([send(), send()]);
    const pauses = await Promise.all(next.map(item => send((item.json?.result as { requestState: string }).requestState)));
    assert.ok(pauses.every(item => (item.json?.result as { requestState?: string }).requestState));
  } finally { await server.close(); }
});

for (const kind of ['stdio', 'http'] as const) {
  test(`${kind}: a server with a paused run closes and exits naturally`, { timeout: 15_000 }, async () => {
    const httpScript = `import { createServer } from 'node:http'; import { createMcpHttpApp } from './build/mcp-http-server.js'; const app = createMcpHttpApp({ apiBaseUrl: process.env.API_BASE_URL, tokenSecret: process.env.MCP_TOKEN_SECRET, confirmDestructive: true, validateToken: async () => true }); const server = createServer(app.app); server.listen(0, '127.0.0.1', () => console.log(server.address().port)); process.stdin.resume(); process.stdin.once('end', async () => { await app.closeAllSessions(); server.closeAllConnections(); server.close(); });`;
    const child = spawn(process.execPath, kind === 'stdio' ? ['build/index.js'] : ['--input-type=module', '-e', httpScript], { env: stdioEnv(fake.base, { MCP_MODE: 'code', MCP_CONFIRM_DESTRUCTIVE: 'true', MCP_TOKEN_SECRET: SECRET }), stdio: ['pipe', 'pipe', 'ignore'] });
    const lines = createInterface({ input: child.stdout });
    const args = { code: "await polarion.deleteProject({projectId:'demo'});" };
    const before = fake.calls('DELETE');
    try {
      let paused: unknown;
      if (kind === 'stdio') {
        const send = async (id: number, state?: string) => {
          const response = once(lines, 'line');
          child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'execute', arguments: args, _meta: meta, ...(state ? { requestState: state, inputResponses: { confirm: { action: 'accept', content: { confirm: true } } } } : {}) } })}\n`);
          return JSON.parse(String((await response)[0])) as { result: { requestState: string } };
        };
        const first = await send(1); paused = (await send(2, first.result.requestState)).result.requestState;
      } else {
        const port = String((await once(lines, 'line'))[0]);
        const base = `http://127.0.0.1:${port}`;
        const send = async (state?: string) => rawRpc(base, PAT, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'execute', arguments: args, _meta: meta, ...(state ? { requestState: state, inputResponses: { confirm: { action: 'accept', content: { confirm: true } } } } : {}) } }, headers);
        const first = await send(); paused = (await send((first.json?.result as { requestState: string }).requestState)).json?.result;
        paused = (paused as { requestState?: string }).requestState;
      }
      assert.ok(paused);
      const exited = once(child, 'exit');
      child.stdin.end();
      let timer: NodeJS.Timeout | undefined;
      const [code, signal] = await Promise.race([exited, new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error('server did not exit')), 8_000); })]).finally(() => clearTimeout(timer));
      assert.equal(signal, null);
      assert.equal(code, 0);
      assert.equal(fake.calls('DELETE'), before);
    } finally { lines.close(); child.kill('SIGKILL'); }
  });
}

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

test('policy confirmation on an inner call pauses without outer destructive confirmation', async () => {
  const policy = { beforeCall: ({ tool }: { tool: string }) => tool === 'deleteProject' ? { action: 'requireConfirmation' as const } : { action: 'allow' as const } };
  const server = await app(undefined, { confirmDestructive: false, policy });
  const client = new Client({ name: 'policy-confirm-test', version: '1' }, { capabilities: { elicitation: { form: {} } }, versionNegotiation: { mode: 'auto' } });
  let prompts = 0;
  client.setRequestHandler('elicitation/create', async () => { prompts++; return { action: 'decline' }; });
  const before = fake.calls('DELETE');
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(`${server.base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${PAT}` } } }));
    await client.callTool({ name: 'execute', arguments: { code: "return await polarion.deleteProject({projectId:'demo'});" } });
    assert.equal(prompts, 1);
    assert.equal(fake.calls('DELETE'), before);
  } finally { await client.close(); await server.close(); }
});

test('parallel policy-confirmed reads serialize and release slots after approval and decline', async () => {
  const { createPolicyHook, parsePolicy } = await import('../../src/policy.js');
  const server = await app(undefined, { confirmDestructive: false, policy: createPolicyHook(parsePolicy('[{"tool":"getProject","action":"requireConfirmation"}]')) });
  const client = new Client({ name: 'parallel-reads', version: '1' }, { capabilities: { elicitation: { form: {} } }, versionNegotiation: { mode: 'auto' } });
  let prompts = 0; let decline = false;
  client.setRequestHandler('elicitation/create', async () => { prompts++; return decline && prompts % 2 === 0 ? { action: 'decline' } : { action: 'accept', content: { confirm: true } }; });
  const code = "return await Promise.all(['a','b'].map(projectId=>polarion.getProject({projectId})));";
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(`${server.base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${PAT}` } } }));
    const start = fake.requests.length;
    for (let i = 0; i < 3; i++) {
      const result = await client.callTool({ name: 'execute', arguments: { code } });
      assert.equal(result.isError, undefined, JSON.stringify(result));
    }
    assert.equal(prompts, 6);
    assert.equal(fake.requests.slice(start).filter(r => r.method === 'GET').length, 6);
    decline = true;
    const before = fake.requests.length;
    await client.callTool({ name: 'execute', arguments: { code } });
    assert.equal(fake.requests.slice(before).filter(r => r.method === 'GET').length, 1);
    decline = false;
    const result = await client.callTool({ name: 'execute', arguments: { code } });
    assert.equal(result.isError, undefined, JSON.stringify(result));
  } finally { await client.close(); await server.close(); }
});

test('MCP HTTP policy blocks tools and project resources before upstream and audits them', async () => {
  const { createPolicyHook, parsePolicy } = await import('../../src/policy.js');
  const events: Array<{ tool: string; outcome: string }> = [];
  const server = await app(undefined, { confirmDestructive: false, policy: createPolicyHook(parsePolicy('[{"tool":"getProject","action":"block"},{"tool":"deleteProject","action":"readOnly"}]')), extensions: { auditSink: { record: event => { events.push(event); } } } });
  const client = new Client({ name: 'policy-transport', version: '1' }, { versionNegotiation: { mode: 'auto' } });
  const before = fake.requests.length;
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(`${server.base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${PAT}` } } }));
    const result = await client.callTool({ name: 'execute', arguments: { code: "return await polarion.deleteProject({projectId:'P'});" } });
    assert.match(JSON.stringify(result), /Blocked by MCP_POLICY/);
    await assert.rejects(client.readResource({ uri: 'polarion://project/P' }), /Blocked by MCP_POLICY/);
    assert.equal(fake.requests.length, before);
    assert.ok(events.some(e => e.tool === 'deleteProject' && e.outcome === 'denied'));
    assert.ok(events.some(e => e.tool === 'getProject' && e.outcome === 'denied'));
  } finally { await client.close(); await server.close(); }
});


test('unconfirmed reads execute in parallel with confirmation enabled', async () => {
  let inFlight = 0; let maxInFlight = 0
  let release!: () => void
  const barrier = new Promise<void>(resolve => { release = resolve })
  const timer = setTimeout(() => release(), 3000)
  const upstream = createServer((_req, res) => {
    inFlight++; maxInFlight = Math.max(maxInFlight, inFlight)
    if (inFlight === 5) release()
    void barrier.then(() => { inFlight--; res.setHeader('content-type', 'application/json'); res.end('{"data":{}}') })
  })
  upstream.listen(0, '127.0.0.1'); await once(upstream, 'listening')
  const server = await app(undefined, { apiBaseUrl: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`, confirmDestructive: true })
  const client = new Client({ name: 'parallel-unconfirmed-reads', version: '1' }, { capabilities: { elicitation: { form: {} } }, versionNegotiation: { mode: 'auto' } })
  client.setRequestHandler('elicitation/create', async () => ({ action: 'accept', content: { confirm: true } }))
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(`${server.base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${PAT}` } } }))
    const result = await client.callTool({ name: 'execute', arguments: { code: "return await Promise.all(['a','b','c','d','e'].map(projectId=>polarion.getProject({projectId})));" } })
    assert.equal(result.isError, undefined, JSON.stringify(result)); assert.equal(maxInFlight, 5)
  } finally { clearTimeout(timer); await client.close(); await server.close(); await new Promise<void>(resolve => upstream.close(() => resolve())) }
});
