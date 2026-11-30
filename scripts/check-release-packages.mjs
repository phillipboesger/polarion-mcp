/**
 * Release packaging gate: packs the ZIP and the .mcpb from the current build/
 * exactly the way .github/workflows/release.yml does on a `v*.*.*` tag —
 * without creating a tag — and proves both artifacts run. Run `npm run build`
 * first.
 *
 * Drift protection: instead of re-describing packaging here, the `run:` blocks
 * of the release steps with `id: pack` and `id: mcpb` are extracted from
 * release.yml and executed verbatim (GITHUB_REF_NAME, GITHUB_OUTPUT and
 * RUNNER_TEMP pointed into a temp dir) inside a temporary copy of this
 * checkout with its own node_modules, because the mcpb step runs
 * `npm prune --omit=dev` and the pack step writes into the working directory.
 * The real checkout is never mutated.
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { once } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RELEASE_WORKFLOW = path.join(root, '.github', 'workflows', 'release.yml');
const STEP_IDS = ['pack', 'mcpb'];
const ENTRY_POINT = 'build/index.js';
const HTTP_ENTRY_POINT = 'build/mcp-http-server.js';

const args = process.argv.slice(2);
const outIndex = args.indexOf('--out');
const outDir = outIndex >= 0 ? path.resolve(args[outIndex + 1] ?? '') : undefined;
const proveNegative = args.includes('--prove-negative');

const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const version = pkg.version;

/** Skill names the packages must ship, derived from the folders in plugin/skills. */
const expectedSkills = readdirSync(path.join(root, 'plugin', 'skills')).filter(name => !name.startsWith('.'));
assert.ok(expectedSkills.length > 0, 'plugin/skills must contain at least one skill');

/**
 * Extracts the literal `run:` block of the release step with the given id.
 * A small strict extractor instead of a YAML parser: YAML is not a direct
 * dependency, and the workflow's step shape (`- name:` / `id:` / `run: |`)
 * is stable. Fails clearly on a missing id or an unresolvable expression.
 */
function extractRunBlock(workflowPath, stepId) {
  const lines = readFileSync(workflowPath, 'utf8').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (!new RegExp(`^\\s*id:\\s*${stepId}\\s*$`).test(lines[i])) continue;
    for (let j = i + 1; j < lines.length; j++) {
      if (/^\s*- name:/.test(lines[j])) break;
      const run = /^(\s*)run:\s*\|\s*$/.exec(lines[j]);
      if (!run) continue;
      const indent = run[1].length;
      const block = [];
      for (let k = j + 1; k < lines.length; k++) {
        const line = lines[k];
        if (line.trim() === '') { block.push(''); continue; }
        if (line.match(/^ */)[0].length <= indent) break;
        block.push(line.slice(indent));
      }
      while (block.length > 0 && block.at(-1) === '') block.pop();
      const text = block.join('\n');
      assert.ok(text.length > 0, `release.yml step "${stepId}": run block is empty`);
      assert.ok(!text.includes('${{'), `release.yml step "${stepId}": run block contains a \${{ }} expression this script cannot resolve`);
      return text;
    }
    throw new Error(`release.yml: step "${stepId}" has no run block`);
  }
  throw new Error(`release.yml: no step with id "${stepId}" — packaging changed, update scripts/check-release-packages.mjs`);
}

function readGithubOutput(file) {
  const values = {};
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const match = /^(\S+)=(.*)$/.exec(line);
    if (match) values[match[1]] = match[2];
  }
  return values;
}

/** Runs one release.yml step verbatim with the given GitHub-like environment. */
function runStep(stepId, block, cwd, env) {
  const result = spawnSync('bash', ['-c', block], {
    cwd,
    env: { ...process.env, ...env },
    stdio: 'inherit',
    timeout: 15 * 60_000,
  });
  if (result.error) throw new Error(`release.yml step "${stepId}" failed to start: ${result.error.message}`);
  assert.equal(result.status, 0, `release.yml step "${stepId}" exited with ${result.status}`);
}

/** Raw JSON-RPC over stdio: one request at a time, each with its own timeout. */
class StdioServer {
  constructor({ args, env }, cwd) {
    this.child = spawn(process.execPath, args, {
      cwd,
      // Only listed names pass through so nothing leaks in from this process.
      env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.buffer = '';
    this.pending = new Map();
    this.stderr = [];
    this.child.stdout.setEncoding('utf8');
    this.child.stdout.on('data', chunk => {
      this.buffer += chunk;
      for (;;) {
        const newline = this.buffer.indexOf('\n');
        if (newline < 0) break;
        const line = this.buffer.slice(0, newline).trim();
        this.buffer = this.buffer.slice(newline + 1);
        if (line === '') continue;
        let message;
        try { message = JSON.parse(line); } catch { continue; }
        if (typeof message.id === 'number') {
          const waiter = this.pending.get(message.id);
          if (waiter) { this.pending.delete(message.id); waiter.resolve(message); }
        }
      }
    });
    this.child.stderr.setEncoding('utf8');
    this.child.stderr.on('data', chunk => this.stderr.push(chunk));
    // A server that dies must fail the pending request with its stderr.
    this.failure = undefined;
    const fail = reason => {
      this.failure = reason;
      for (const waiter of this.pending.values()) waiter.reject(new Error(`${reason}; stderr: ${this.stderr.join('').slice(-2000)}`));
    };
    this.child.on('error', error => fail(`server failed to start: ${error.message}`));
    this.child.on('close', code => fail(`server exited with ${code}`));
    this.child.stdin.on('error', () => { /* reported through 'close' */ });
  }

  request(id, method, params) {
    let timer;
    return new Promise((resolve, reject) => {
      if (this.failure) { reject(new Error(`${method}: ${this.failure}; stderr: ${this.stderr.join('').slice(-2000)}`)); return; }
      this.pending.set(id, { resolve, reject });
      timer = setTimeout(() => reject(new Error(`${method}: no response within 30 s; stderr: ${this.stderr.join('').slice(-2000)}`)), 30_000);
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) })}\n`);
    }).finally(() => { clearTimeout(timer); this.pending.delete(id); });
  }

  notify(method) {
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method })}\n`);
  }

  async close() {
    this.child.stdin.end();
    this.child.kill();
    await Promise.race([once(this.child, 'exit'), new Promise(resolve => setTimeout(resolve, 5000).unref())]);
  }
}

/**
 * One full stdio session against a package: initialize (2025-06-18),
 * tools/list, resources/list and a read of every expected skill. Reads work
 * with the server never contacting Polarion (API_BASE_URL is unreachable by
 * design), so this fails only when the package itself is broken.
 */
export async function checkPackageOverStdio(serverDir, scratchDir, skills, { launch, expectProjects } = {}) {
  assert.ok(existsSync(path.join(serverDir, ENTRY_POINT)), `${serverDir}/${ENTRY_POINT} is missing`);
  const server = new StdioServer(launch ?? {
    args: [path.join(serverDir, ENTRY_POINT)],
    env: { API_BASE_URL: 'https://polarion.example.com/polarion/rest/v1', BEARER_TOKEN: 'x' },
  }, scratchDir);
  try {
    const initialized = await server.request(1, 'initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'release-package-check', version: '0' },
    });
    assert.ok(initialized.result?.serverInfo, `initialize returned no serverInfo: ${JSON.stringify(initialized)}`);
    assert.equal(initialized.result.protocolVersion, '2025-06-18');
    server.notify('notifications/initialized');

    const listed = await server.request(2, 'tools/list');
    assert.ok(listed.result?.tools?.length > 0, 'tools/list returned no tools');

    const resources = await server.request(3, 'resources/list');
    const uris = (resources.result?.resources ?? []).map(resource => resource.uri);
    for (const [index, skill] of skills.entries()) {
      const uri = `skill://${skill}/SKILL.md`;
      assert.ok(uris.includes(uri), `resources/list does not advertise ${uri}; got: ${JSON.stringify(uris)}`);
      const read = await server.request(10 + index, 'resources/read', { uri });
      assert.ok(!read.error, `resources/read ${uri} failed: ${JSON.stringify(read.error)}`);
      const text = (read.result?.contents ?? []).map(content => content.text ?? '').join('\n').trim();
      assert.ok(text.length >= 100, `resources/read ${uri} returned only ${text.length} chars of text`);
    }

    // A read through Polarion proves the URL and the token reached the server.
    if (expectProjects) {
      const call = await server.request(100, 'tools/call', { name: 'execute', arguments: { code: 'const p = await polarion.getProjects({}); return p.data.map(x => x.id);' } });
      assert.ok(call.result && !call.result.isError, `tool call failed: ${JSON.stringify(call)}`);
      assert.deepEqual(JSON.parse(call.result.content[0].text).result, expectProjects);
    }
  } finally {
    await server.close();
  }
}

/** How Claude Desktop launches the bundle: manifest.json's mcp_config with its placeholders filled in. */
function manifestLaunch(manifest, packageDir, userConfig) {
  const config = manifest.server?.mcp_config;
  assert.equal(config?.command, 'node', '.mcpb manifest server.mcp_config.command must be "node"');
  const fill = value => value
    .replaceAll('${__dirname}', packageDir)
    .replace(/\$\{user_config\.([^}]+)\}/g, (_, key) => {
      assert.ok(manifest.user_config?.[key], `.mcpb manifest uses undeclared user_config.${key}`);
      assert.ok(key in userConfig, `no test value for user_config.${key}; update scripts/check-release-packages.mjs`);
      return userConfig[key];
    });
  return {
    args: (config.args ?? []).map(fill),
    env: Object.fromEntries(Object.entries(config.env ?? {}).map(([name, value]) => [name, fill(value)])),
  };
}

/** Fake Polarion REST API for the HTTP check: accepts exactly the given PAT, answers /metadata and collections. */
async function startFakePolarion(pat) {
  const server = createServer((request, response) => {
    response.setHeader('content-type', 'application/json');
    if (request.headers.authorization !== `Bearer ${pat}`) { response.writeHead(401); response.end(); return; }
    response.writeHead(200);
    response.end(request.url?.endsWith('/metadata')
      ? JSON.stringify({ data: { type: 'metadata', id: 'metadata' } })
      : JSON.stringify({ data: [{ type: 'projects', id: 'demo', attributes: { name: 'Demo' } }] }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    base: `http://127.0.0.1:${(server.address()).port}/polarion/rest/v1`,
    close: () => new Promise(resolve => server.close(() => resolve())),
  };
}

async function waitForHealth(base, what) {
  for (let attempt = 0; attempt < 40; attempt++) {
    try {
      const response = await fetch(`${base}/health`);
      if (response.ok) return;
    } catch { /* not up yet */ }
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw new Error(`${what} did not become healthy`);
}

async function stopChild(child) {
  child.kill();
  await Promise.race([once(child, 'exit'), new Promise(resolve => setTimeout(resolve, 5000).unref())]);
}

/**
 * HTTP checks the CI packaging steps used to run inline: with a caller token
 * the server answers MCP initialize and hands out a session id; without any
 * token it refuses with 401. Runs against the unpacked package's HTTP entry
 * point with a stand-in Polarion, like release.yml's verify step.
 */
export async function checkPackageOverHttp(serverDir, scratchDir) {
  const callerPat = 'ci-verify-pat';
  const fake = await startFakePolarion(callerPat);
  let server;
  try {
    const port = await new Promise(resolve => {
      const probe = createServer();
      probe.listen(0, '127.0.0.1', () => {
        const address = probe.address().port;
        probe.close(() => resolve(address));
      });
    });
    const base = `http://127.0.0.1:${port}`;
    server = spawn(process.execPath, [path.join(serverDir, HTTP_ENTRY_POINT)], {
      cwd: scratchDir,
      env: {
        PATH: process.env.PATH ?? '',
        HOME: process.env.HOME ?? '',
        API_BASE_URL: fake.base,
        MCP_HTTP_PORT: String(port),
        MCP_HTTP_HOST: '127.0.0.1',
      },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    const stderr = [];
    server.stderr.setEncoding('utf8');
    server.stderr.on('data', chunk => stderr.push(chunk));

    await waitForHealth(base, `${serverDir}/${HTTP_ENTRY_POINT}`);

    // Unauthenticated requests must be rejected.
    const anonymous = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
    });
    assert.equal(anonymous.status, 401, `expected 401 without token, got ${anonymous.status}`);

    // Authenticated MCP initialize must succeed and hand out a session id.
    const authenticated = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${callerPat}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'ci', version: '1.0' } } }),
    });
    const body = await authenticated.text();
    assert.ok(authenticated.ok && body.includes('"serverInfo"'), `initialize failed (${authenticated.status}): ${body}`);
    assert.ok(authenticated.headers.get('mcp-session-id'), 'missing mcp-session-id header');
  } finally {
    if (server) await stopChild(server);
    await fake.close();
  }
}

/** The stdio bin runs directly (shebang), like the former CI inline step. */
export function checkBinRunsDirectly(serverDir, scratchDir) {
  const entry = path.join(serverDir, ENTRY_POINT);
  const initialize = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'release-package-check', version: '0' } } };
  // The server exits on its own when stdin closes; a crash or a timeout fails here.
  const result = spawnSync(entry, [], {
    cwd: scratchDir,
    input: `${JSON.stringify(initialize)}\n`,
    encoding: 'utf8',
    env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', API_BASE_URL: 'https://polarion.example.com/polarion/rest/v1', BEARER_TOKEN: 'x' },
    timeout: 60_000,
    maxBuffer: 2 * 1024 * 1024,
  });
  assert.equal(result.status, 0, `stdio bin exited with ${result.status}; stderr: ${result.stderr}`);
  assert.ok(result.stdout.includes('"serverInfo"'), `stdio bin initialize failed: ${result.stdout}`);
}

function unzip(archive, destination) {
  const result = spawnSync('unzip', ['-q', archive, '-d', destination], { stdio: 'pipe', encoding: 'utf8', timeout: 120_000 });
  assert.equal(result.status, 0, `unzip ${path.basename(archive)} failed: ${result.stderr}`);
}

/** The single package root inside an unpacked artifact (ZIP: one folder, .mcpb: the archive root). */
function packageRoot(unpacked) {
  if (existsSync(path.join(unpacked, 'package.json'))) return unpacked;
  const entries = readdirSync(unpacked);
  assert.equal(entries.length, 1, `expected exactly one folder inside the unpacked artifact, got: ${JSON.stringify(entries)}`);
  return path.join(unpacked, entries[0]);
}

function assertShippedSkills(packageDir, skills, what) {
  for (const skill of skills) {
    assert.ok(
      existsSync(path.join(packageDir, 'plugin', 'skills', skill, 'SKILL.md')),
      `${what} does not ship plugin/skills/${skill}/SKILL.md`,
    );
  }
}

async function main() {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'polarion-mcp-release-check-'));
  try {
    // ── Build the release steps in a temporary copy of this checkout ─────────
    const repoCopy = path.join(tempRoot, 'repo');
    mkdirSync(repoCopy, { recursive: true });
    const tracked = spawnSync('bash', ['-c', 'git ls-files -z | tar --null -T - -cf - | tar -xf - -C "$0"', repoCopy], { cwd: root, stdio: 'pipe', encoding: 'utf8' });
    assert.equal(tracked.status, 0, `copying the checkout failed: ${tracked.stderr}`);
    // The pack and mcpb steps need the build output and node_modules; the mcpb
    // step prunes node_modules, so the copy must own it.
    cpSync(path.join(root, 'build'), path.join(repoCopy, 'build'), { recursive: true });
    // Without verbatimSymlinks Node rewrites the relative .bin links to absolute
    // paths into the real checkout, so the copy would not stand on its own.
    cpSync(path.join(root, 'node_modules'), path.join(repoCopy, 'node_modules'), { recursive: true, verbatimSymlinks: true });

    const runnerTemp = path.join(tempRoot, 'runner-temp');
    const blocks = new Map(STEP_IDS.map(stepId => [stepId, extractRunBlock(RELEASE_WORKFLOW, stepId)]));

    const packOutput = path.join(tempRoot, 'pack-output.txt');
    runStep('pack', blocks.get('pack'), repoCopy, { GITHUB_REF_NAME: `v${version}`, GITHUB_OUTPUT: packOutput, RUNNER_TEMP: runnerTemp });
    const zip = readGithubOutput(packOutput).zip;
    assert.ok(zip && existsSync(path.join(repoCopy, zip)), `pack step reported no zip (got ${JSON.stringify(zip)})`);
    const zipPath = path.join(repoCopy, zip);

    const mcpbOutput = path.join(tempRoot, 'mcpb-output.txt');
    runStep('mcpb', blocks.get('mcpb'), repoCopy, { GITHUB_REF_NAME: `v${version}`, GITHUB_OUTPUT: mcpbOutput, RUNNER_TEMP: runnerTemp });
    const bundle = readGithubOutput(mcpbOutput).bundle;
    assert.ok(bundle && existsSync(bundle), `mcpb step reported no bundle (got ${JSON.stringify(bundle)})`);

    // ── Verify the ZIP: unpack, production install, stdio and HTTP sessions ──
    const zipVerify = path.join(tempRoot, 'verify-zip');
    unzip(zipPath, zipVerify);
    const zipPackage = packageRoot(zipVerify);
    assertShippedSkills(zipPackage, expectedSkills, 'the release ZIP');
    // Exactly what users run, lifecycle scripts included: a prepare hook that
    // rebuilds must visibly break the shipped build/ (asserted right below).
    const install = spawnSync('npm', ['ci', '--omit=dev'], { cwd: zipPackage, stdio: 'inherit', timeout: 10 * 60_000 });
    assert.equal(install.status, 0, `npm ci --omit=dev in the unpacked ZIP exited with ${install.status}`);
    assert.ok(existsSync(path.join(zipPackage, ENTRY_POINT)), 'npm ci removed build/ from the shipped ZIP');

    await checkPackageOverStdio(zipPackage, tempRoot, expectedSkills);
    await checkPackageOverHttp(zipPackage, tempRoot);
    checkBinRunsDirectly(zipPackage, tempRoot);

    // ── Verify the .mcpb: unpacked as-is, no install, manifest sanity ────────
    const mcpbVerify = path.join(tempRoot, 'verify-mcpb');
    unzip(bundle, mcpbVerify);
    const mcpbPackage = packageRoot(mcpbVerify);
    const manifest = JSON.parse(readFileSync(path.join(mcpbPackage, 'manifest.json'), 'utf8'));
    assert.equal(manifest.version, version, `.mcpb manifest version ${manifest.version} != package.json version ${version}`);
    const entryPoint = manifest.server?.entry_point;
    assert.ok(entryPoint, '.mcpb manifest has no server.entry_point');
    assert.ok(existsSync(path.join(mcpbPackage, entryPoint)), `.mcpb bundle is missing its entry point ${entryPoint}`);
    assertShippedSkills(mcpbPackage, expectedSkills, 'the .mcpb bundle');
    const mcpbToken = 'mcpb-check-pat';
    const mcpbPolarion = await startFakePolarion(mcpbToken);
    try {
      await checkPackageOverStdio(mcpbPackage, tempRoot, expectedSkills, {
        launch: manifestLaunch(manifest, mcpbPackage, { api_base_url: mcpbPolarion.base, bearer_token: mcpbToken }),
        expectProjects: ['demo'],
      });
    } finally {
      await mcpbPolarion.close();
    }

    // ── Negative check (run with --prove-negative): without plugin/skills the
    // stdio check must fail, proving it actually detects missing skills. ─────
    if (proveNegative) {
      rmSync(path.join(zipPackage, 'plugin'), { recursive: true, force: true });
      await assert.rejects(
        () => checkPackageOverStdio(zipPackage, tempRoot, expectedSkills),
        /resources\/list does not advertise skill:\/\//,
        'the negative check unexpectedly passed: a package without plugin/skills still verified',
      );
      console.log('Negative check passed: a package without plugin/skills fails the stdio skill check.');
    }

    // Hand the artifacts to the caller (CI uploads the ZIP from here).
    if (outDir !== undefined) {
      cpSync(zipPath, path.join(outDir, zip));
      console.log(`ZIP: ${path.join(outDir, zip)}`);
    }

    console.log(`Release package check passed for v${version}: ZIP and .mcpb run, ${expectedSkills.length} skills readable.`);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
}

await main();
