/**
 * Client compatibility gate against a running server: an old 2025-era MCP
 * client (the pinned v1 `@modelcontextprotocol/sdk`) and a new client
 * negotiating the 2026-07-28 protocol (the v2 `@modelcontextprotocol/client`)
 * must both work over stdio and over Streamable HTTP — the exact matrix the
 * e2e suite pins in tests/e2e/compat-*.test.ts, here against the built
 * entry points or a Docker image.
 *
 * Two targets:
 * - `--image <tag>` runs the server with docker (stdio: `docker run -i --rm
 *   ... <tag> node build/index.js`; HTTP: the image's default command). On the
 *   Linux CI runner `--network host` lets the container reach the fake
 *   Polarion on 127.0.0.1.
 * - Default: local mode, running build/index.js and build/mcp-http-server.js
 *   directly.
 *
 * The HTTP server is never run with authentication disabled: clients send the
 * token the fake Polarion accepts, and an anonymous request must get a 401.
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { once } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// Old client: the 2025-era v1 SDK. New client: the v2 client negotiating 2026-07-28.
import { Client as LegacyClient } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport as LegacyStdioTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport as LegacyHttpTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Client as ModernClient, StreamableHTTPClientTransport as ModernHttpTransport } from '@modelcontextprotocol/client';
import { StdioClientTransport as ModernStdioTransport } from '@modelcontextprotocol/client/stdio';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LEGACY_PROTOCOL_VERSION = '2025-11-25'; // The v1 SDK's LATEST_PROTOCOL_VERSION.
const MODERN_PROTOCOL_VERSION = '2026-07-28';
const PAT = 'compat-check-pat';
const READ_SCRIPT = 'const p = await polarion.getProjects({}); return p.data.map(x => x.id);';
const CONTAINER_NAME = 'polarion-mcp-compat-check';

const args = process.argv.slice(2);
const imageIndex = args.indexOf('--image');
const image = imageIndex >= 0 ? args[imageIndex + 1] : undefined;
if (imageIndex >= 0 && !image) throw new Error('--image requires a tag, e.g. --image polarion-mcp:ci');

function fail(message) {
  console.error(`::error::${message}`);
  process.exitCode = 1;
}

const children = new Set();
let container = false;
function removeContainer() {
  if (!container) return;
  container = false;
  spawnSync('docker', ['rm', '-f', CONTAINER_NAME], { timeout: 30_000, stdio: 'ignore' });
}
function track(child) {
  children.add(child);
  child.on('exit', () => children.delete(child));
  return child;
}

async function withTimeout(promise, what, ms = 60_000) {
  let timer;
  const guard = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what}: timed out after ${ms} ms`)), ms);
    timer.unref();
  });
  try {
    return await Promise.race([promise, guard]);
  } finally {
    clearTimeout(timer);
  }
}

async function stopChild(child) {
  child?.kill();
  if (child) await Promise.race([once(child, 'exit'), new Promise(resolve => setTimeout(resolve, 5000).unref())]);
}

// process.exit skips finally blocks, so the exit handler cleans up too.
process.on('exit', () => { for (const child of children) child.kill(); removeContainer(); });
process.on('SIGINT', () => { process.exit(130); });
process.on('SIGTERM', () => { process.exit(143); });

/** A stub of the Polarion REST API that records every request; accepts exactly PAT. */
async function createFakePolarion() {
  const requests = [];
  const server = createServer((request, response) => {
    const chunks = [];
    request.on('data', chunk => chunks.push(chunk));
    request.on('end', () => {
      const url = (request.url ?? '').split('?')[0];
      requests.push(`${request.method} ${url}`);
      response.setHeader('content-type', 'application/json');
      if (request.headers.authorization !== `Bearer ${PAT}`) { response.writeHead(401); response.end(); return; }
      response.writeHead(200);
      response.end(url.endsWith('/metadata')
        ? JSON.stringify({ data: { type: 'metadata', id: 'metadata' } })
        : JSON.stringify({ data: [{ type: 'projects', id: 'demo', attributes: { name: 'Demo' } }] }));
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    base: `http://127.0.0.1:${(server.address()).port}/polarion/rest/v1`,
    received: () => requests.slice(),
    close: () => new Promise(resolve => {
      server.close(() => resolve());
      server.closeAllConnections();
    }),
  };
}

/** Only listed names pass through so the parent's flags never leak into the server. */
function serverEnv(fakeBase, extra = {}) {
  return { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', API_BASE_URL: fakeBase, BEARER_TOKEN: PAT, ...extra };
}

/**
 * Makes the initialize result's protocolVersion visible: the v1 SDK does not
 * expose the negotiated version. Protocol.connect chains the handler that was
 * set before connect, so pre-assigning one records every result message
 * without touching the client's own processing.
 */
function captureProtocolVersion(transport, seen) {
  transport.onmessage = message => {
    const version = message?.result?.protocolVersion;
    if (typeof version === 'string') seen.push(version);
  };
  return transport;
}

/** The read-only tool call that must reach the fake Polarion and return its data. */
async function assertReadRoundTrip(client, fake, label) {
  const before = fake.received().length;
  const read = await client.callTool({ name: 'execute', arguments: { code: READ_SCRIPT } });
  assert.equal(read.isError, undefined, `${label}: tool call failed: ${JSON.stringify(read)}`);
  const payload = JSON.parse(read.content[0].text);
  assert.deepEqual(payload.result, ['demo'], `${label}: expected the fake Polarion's data, got: ${JSON.stringify(payload)}`);
  assert.ok(fake.received().length > before, `${label}: no request reached the fake Polarion`);
}

/** One old client (2025-era handshake) over the given transport. */
async function checkLegacy(kind, transportFactory, fake) {
  const seen = [];
  const client = new LegacyClient({ name: 'compat-check-legacy', version: '0' }, { capabilities: {} });
  const transport = captureProtocolVersion(transportFactory(), seen);
  try {
    await withTimeout(client.connect(transport), `legacy ${kind}: connect`);
    assert.equal(seen.at(-1), LEGACY_PROTOCOL_VERSION, `legacy ${kind}: negotiated protocol version is ${JSON.stringify(seen.at(-1))}, expected ${LEGACY_PROTOCOL_VERSION}`);
    const tools = await withTimeout(client.listTools(), `legacy ${kind}: tools/list`);
    assert.ok(tools.tools.length > 0, `legacy ${kind}: tools/list is empty`);
    await assertReadRoundTrip(client, fake, `legacy ${kind}`);
  } finally {
    await withTimeout(client.close(), `legacy ${kind}: close`, 15_000);
  }
}

/** One new client negotiating the 2026-07-28 protocol over the given transport. */
async function checkModern(kind, transportFactory, fake) {
  const client = new ModernClient({ name: 'compat-check-modern', version: '0' }, { capabilities: {}, versionNegotiation: { mode: 'auto' } });
  try {
    await withTimeout(client.connect(transportFactory()), `modern ${kind}: connect`);
    assert.equal(client.getNegotiatedProtocolVersion(), MODERN_PROTOCOL_VERSION, `modern ${kind}: negotiated protocol version is ${client.getNegotiatedProtocolVersion()}, expected ${MODERN_PROTOCOL_VERSION}`);
    const tools = await withTimeout(client.listTools(), `modern ${kind}: tools/list`);
    assert.ok(tools.tools.length > 0, `modern ${kind}: tools/list is empty`);
    await assertReadRoundTrip(client, fake, `modern ${kind}`);
  } finally {
    await withTimeout(client.close(), `modern ${kind}: close`, 15_000);
  }
}

async function waitForHealth(base, what) {
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      const response = await fetch(`${base}/health`);
      if (response.ok) return;
    } catch { /* not up yet */ }
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw new Error(`${what} did not become healthy`);
}

/** Anonymous /mcp requests must stay a 401 (the existing docker-job check). */
async function assertAnonymous401(base) {
  const response = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
  });
  assert.equal(response.status, 401, `expected 401 without token, got ${response.status}`);
}

async function main() {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'polarion-mcp-client-compat-'));
  let fake;
  let httpServer;
  try {
    fake = await createFakePolarion();
    let httpBase;
    if (image) {
      // Docker mode (verified only in CI): the container must reach the fake
      // Polarion on 127.0.0.1, so it joins the host network.
      if (spawnSync('docker', ['version'], { stdio: 'ignore' }).status !== 0) {
        throw new Error('docker is not available; the --image mode needs a docker host');
      }
      const stdioArgs = ['run', '-i', '--rm', '--network', 'host', '-e', `API_BASE_URL=${fake.base}`, '-e', `BEARER_TOKEN=${PAT}`, image, 'node', 'build/index.js'];
      const legacyStdio = () => new LegacyStdioTransport({ command: 'docker', args: stdioArgs });
      const modernStdio = () => new ModernStdioTransport({ command: 'docker', args: stdioArgs });
      console.log('Checking clients against the image over stdio...');
      await checkLegacy('stdio', legacyStdio, fake);
      await checkModern('stdio', modernStdio, fake);

      console.log('Starting the image (default command, HTTP) ...');
      const started = spawnSync('docker', ['run', '-d', '--name', CONTAINER_NAME, '--network', 'host', '-e', `API_BASE_URL=${fake.base}`, image], { encoding: 'utf8' });
      assert.equal(started.status, 0, `docker run failed: ${started.stderr}`);
      container = true;
      httpBase = 'http://127.0.0.1:3000';
      await waitForHealth(httpBase, `docker image ${image}`);
      const legacyHttp = () => new LegacyHttpTransport(new URL(`${httpBase}/mcp`), { requestInit: { headers: { authorization: `Bearer ${PAT}` } } });
      const modernHttp = () => new ModernHttpTransport(new URL(`${httpBase}/mcp`), { requestInit: { headers: { authorization: `Bearer ${PAT}` } } });
      await assertAnonymous401(httpBase);
      console.log('Checking clients against the image over HTTP...');
      await checkLegacy('http', legacyHttp, fake);
      await checkModern('http', modernHttp, fake);
    } else {
      for (const entry of ['build/index.js', 'build/mcp-http-server.js']) {
        assert.ok(existsSync(path.join(root, entry)), `${entry} is missing; run npm run build first`);
      }
      const legacyStdio = () => new LegacyStdioTransport({ command: process.execPath, args: [path.join(root, 'build/index.js')], cwd: tempRoot, env: serverEnv(fake.base) });
      const modernStdio = () => new ModernStdioTransport({ command: process.execPath, args: [path.join(root, 'build/index.js')], cwd: tempRoot, env: serverEnv(fake.base) });
      console.log('Checking clients against build/index.js over stdio...');
      await checkLegacy('stdio', legacyStdio, fake);
      await checkModern('stdio', modernStdio, fake);

      const port = await new Promise(resolve => {
        const probe = createServer();
        probe.listen(0, '127.0.0.1', () => {
          const address = probe.address().port;
          probe.close(() => resolve(address));
        });
      });
      httpServer = track(spawn(process.execPath, [path.join(root, 'build/mcp-http-server.js')], {
        cwd: tempRoot,
        env: serverEnv(fake.base, { MCP_HTTP_PORT: String(port), MCP_HTTP_HOST: '127.0.0.1' }),
        stdio: ['ignore', 'ignore', 'pipe'],
      }));
      const stderr = [];
      httpServer.stderr.setEncoding('utf8');
      httpServer.stderr.on('data', chunk => stderr.push(chunk));
      httpBase = `http://127.0.0.1:${port}`;
      await waitForHealth(httpBase, 'build/mcp-http-server.js');
      const legacyHttp = () => new LegacyHttpTransport(new URL(`${httpBase}/mcp`), { requestInit: { headers: { authorization: `Bearer ${PAT}` } } });
      const modernHttp = () => new ModernHttpTransport(new URL(`${httpBase}/mcp`), { requestInit: { headers: { authorization: `Bearer ${PAT}` } } });
      await assertAnonymous401(httpBase);
      console.log('Checking clients against build/mcp-http-server.js over HTTP...');
      await checkLegacy('http', legacyHttp, fake);
      await checkModern('http', modernHttp, fake);
    }

    assert.ok(fake.received().length > 0, 'no request ever reached the fake Polarion');
    console.log(`Client compatibility check passed: legacy (${LEGACY_PROTOCOL_VERSION}) and modern (${MODERN_PROTOCOL_VERSION}) clients over stdio and HTTP${image ? ` against ${image}` : ' (local mode)'}.`);
  } catch (error) {
    if (container) spawnSync('docker', ['logs', CONTAINER_NAME], { timeout: 30_000, stdio: 'inherit' });
    throw error;
  } finally {
    await stopChild(httpServer);
    removeContainer();
    // An open fake Polarion keeps the process alive after a passed run.
    await fake?.close();
    rmSync(tempRoot, { recursive: true, force: true });
  }
}

await main().catch(error => {
  fail(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
