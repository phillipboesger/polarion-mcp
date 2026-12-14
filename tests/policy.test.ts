import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { composePolicyHook, createPolicyHook, globToRegExp, parsePolicy } from '../src/policy.js'
import type { PolicyDecision, PolicyHook } from '../src/extensions.js'
import { createPolarionServer } from '../src/server.js'
import { registerVirtualTool } from '../src/virtual-tools.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'

// Direct composite calls need the full catalogue; code mode exposes only search and execute.
process.env.MCP_MODE = 'full'

function hookCall(tool: string, args: Record<string, unknown> = {}, readOnly = false, dryRunCapable = false) {
  return { tool, args, user: { id: 'anonymous' }, readOnly, destructive: false, dryRunCapable }
}

async function tempRoot(): Promise<string> {
  return mkdtemp(path.join(tmpdir(), 'policy-'))
}

test('parsePolicy accepts unset, inline JSON and a file path', async () => {
  assert.deepEqual(parsePolicy(undefined), { rules: [] })
  assert.deepEqual(parsePolicy('   '), { rules: [] })
  assert.deepEqual(parsePolicy('{"rules":[{"tool":"delete*","action":"block"}]}'), { rules: [{ tool: 'delete*', action: 'block' }] })
  assert.deepEqual(parsePolicy('[{"tool":"delete*","action":"block"}]'), { rules: [{ tool: 'delete*', action: 'block' }] })
  const root = await tempRoot()
  try {
    const file = path.join(root, 'policy.json')
    await writeFile(file, '[{"tool":"patch*","action":"readOnly"}]')
    assert.deepEqual(parsePolicy(file), { rules: [{ tool: 'patch*', action: 'readOnly' }] })
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('parsePolicy fails startup with a clear message on invalid input', async () => {
  assert.throws(() => parsePolicy('{oops'), /MCP_POLICY value is not valid JSON/)
  assert.throws(() => parsePolicy('{"rules":"nope"}'), /MCP_POLICY must be an array of rules or an object with a rules array/)
  assert.throws(() => parsePolicy('[{"action":"maybe"}]'), /action must be one of/)
  assert.throws(() => parsePolicy('[{"action":"block","tool":5}]'), /tool must be a string/)
  assert.throws(() => parsePolicy('["block"]'), /each rule must be an object/)
  assert.throws(() => parsePolicy('[{"action":"block","tool":""}]'), /tool must not be an empty string/)
  assert.throws(() => parsePolicy('[{"action":"block","project":"  "}]'), /project must not be an empty string/)
  assert.throws(() => parsePolicy('[{"action":"block","project":5}]'), /project must be a string/)
  assert.throws(() => parsePolicy('[{"action":"requireConfirmation","project":"A"}]'), /requireConfirmation/)
  assert.throws(() => parsePolicy('[{"action":"block","severity":"high"}]'), /unknown key 'severity'/)
  assert.throws(() => parsePolicy('{"rules":[],"extra":true}'), /unknown top-level key 'extra'/)
  const root = await tempRoot()
  try {
    const file = path.join(root, 'policy.json')
    await writeFile(file, '[{"tool":"delete*","action":"nope"}]')
    assert.throws(() => parsePolicy(file), /action must be one of/)
    const missing = path.join(root, 'missing.json')
    // A missing file throws ENOENT naming the path and variable context.
    assert.throws(() => parsePolicy(missing), /MCP_POLICY.*ENOENT.*missing\.json/)
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('globs anchor and escape: *, ? and regex specials behave predictably', () => {
  const deleteTools = globToRegExp('delete*')
  assert.equal(deleteTools.test('deleteWorkItems'), true)
  assert.equal(deleteTools.test('delete_work_items'), true)
  assert.equal(deleteTools.test('patchDeleteWorkItems'), false)
  assert.equal(globToRegExp('*').test('anything.at.all'), true)
  assert.equal(globToRegExp('project?').test('project1'), true)
  assert.equal(globToRegExp('project?').test('project12'), false)
  assert.equal(globToRegExp('patchAll(workitems)').test('patchAll(workitems)'), true)
  assert.equal(globToRegExp('patchAll(workitems)').test('patchAllXworkitems'), false)
})

test('tool rules use first match, read-only previews and default allow', async () => {
  const hook = createPolicyHook(parsePolicy('[{"tool":"get*","action":"allow"},{"tool":"patch*","action":"readOnly"},{"tool":"delete*","action":"block","reason":"blocked"},{"tool":"getSecret","action":"block"}]'))
  assert.equal((await hook.beforeCall(hookCall('getSecret', {}, true))).action, 'allow')
  assert.equal((await hook.beforeCall(hookCall('patchWorkItem'))).action, 'deny')
  assert.equal((await hook.beforeCall(hookCall('patchWorkItem', { dry_run: true }, false, true))).action, 'allow')
  assert.equal((await hook.beforeCall(hookCall('patchWorkItem', { dry_run: true }))).action, 'deny')
  assert.deepEqual(await hook.beforeCall(hookCall('deleteThing')), { action: 'deny', reason: 'blocked' })
  assert.equal((await hook.beforeCall(hookCall('other'))).action, 'allow')
})

test('the composed hook never widens the built-in decision', async () => {
  const builtIn: PolicyHook = {
    beforeCall: ({ tool }) => tool === 'confirmMe' ? { action: 'requireConfirmation' } : tool === 'denyMe' ? { action: 'deny', reason: 'built-in denial' } : { action: 'allow' },
  }
  const policy = createPolicyHook(parsePolicy('[{"tool":"blockMe","action":"block"},{"tool":"confirmMe","action":"requireConfirmation"},{"tool":"*","action":"allow"}]'))
  const composed = composePolicyHook(builtIn, policy)
  // Policy allow cannot lift a built-in confirmation or denial.
  assert.equal((await composed.beforeCall(hookCall('confirmMe'))).action, 'requireConfirmation')
  const denial = await composed.beforeCall(hookCall('denyMe'))
  assert.deepEqual(denial, { action: 'deny', reason: 'built-in denial' })
  // Policy block wins immediately without consulting the built-in hook.
  assert.equal((await composed.beforeCall(hookCall('blockMe'))).action, 'deny')
  // Policy confirmation is honored on an otherwise allowed call.
  assert.equal((await composed.beforeCall(hookCall('patchWorkItem'))).action, 'allow')
  const confirmPolicy = composePolicyHook(builtIn, createPolicyHook(parsePolicy('[{"tool":"patchWorkItem","action":"requireConfirmation"}]')))
  assert.equal((await confirmPolicy.beforeCall(hookCall('patchWorkItem'))).action, 'requireConfirmation')
})

test('a configured policy runs in the pipeline and only narrows', async () => {
  const unregisterWrite = registerVirtualTool({
    name: 'policy_write_probe', title: 'Write probe', description: 'Probe', inputSchema: { type: 'object' },
    toolset: 'composites', handler: () => ({ content: [{ type: 'text', text: 'written' }] }),
  })
  const unregisterRead = registerVirtualTool({
    name: 'policy_read_probe', title: 'Read probe', description: 'Probe', inputSchema: { type: 'object' },
    annotations: { readOnlyHint: true }, toolset: 'composites', handler: () => ({ content: [{ type: 'text', text: 'read' }] }),
  })
  try {
    const server = createPolarionServer({
      apiBaseUrl: 'http://127.0.0.1:1/polarion/rest/v1',
      policy: createPolicyHook(parsePolicy('[{"tool":"policy_*_probe","action":"readOnly"}]')),
    })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'policy-test', version: '1' })
    await server.connect(serverTransport)
    await client.connect(clientTransport)
    const denied = await client.callTool({ name: 'policy_write_probe', arguments: { project: 'PROJ' } })
    assert.equal(denied.isError, true)
    const deniedText = ((denied.content ?? []) as Array<{ text: string }>)[0]?.text ?? ''
    assert.match(deniedText, /read-only/)
    const allowed = await client.callTool({ name: 'policy_read_probe', arguments: {} })
    assert.notEqual(allowed.isError, true)
    // An unsupported dry_run flag cannot bypass a readOnly rule.
    const preview = await client.callTool({ name: 'policy_write_probe', arguments: { dry_run: true } })
    assert.equal(preview.isError, true)
    await client.close()
  } finally {
    unregisterWrite()
    unregisterRead()
  }
})

test('an invalid MCP_POLICY stops the stdio entry at startup', () => {
  const result = spawnSync(process.execPath, ['build-tests/src/index.js'], {
    env: { ...process.env, BEARER_TOKEN: 'test-token', MCP_POLICY: '{"rules":[{"project":"X","action":"requireConfirmation"}]}' },
    encoding: 'utf8', timeout: 20_000,
  })
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /MCP_POLICY rule 0: requireConfirmation/)
})

test('the stdio entry options apply a blocking policy to generated tools too', async () => {
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
    const { registerVirtualTool } = await import('./build-tests/src/virtual-tools.js');
    registerVirtualTool({ name: 'policy_entry_probe', title: 'P', description: 'P', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true }, toolset: 'composites', handler: () => ({ content: [{ type: 'text', text: 'ok' }] }) });
    const { parsePolicy, createPolicyHook } = await import('./build-tests/src/policy.js');
    const { createPolarionServer } = await import('./build-tests/src/server.js');
    const server = createPolarionServer({ policy: createPolicyHook(parsePolicy('[{"tool":"getLicense","action":"block","reason":"policy test"}]')) });
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
    const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 't', version: '1' });
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const probe = await client.callTool({ name: 'policy_entry_probe', arguments: {} });
    console.log(JSON.stringify({ isError: probe.isError, text: probe.content?.[0]?.text }));
    const license = await client.callTool({ name: 'getLicense', arguments: {} });
    console.log(JSON.stringify({ isError: license.isError, text: license.content?.[0]?.text }));
  `], { env: { ...process.env, BEARER_TOKEN: 'test-token', MCP_MODE: 'full' }, encoding: 'utf8', timeout: 60_000, cwd: process.cwd() })
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`)
  const [probe, license] = result.stdout.trim().split('\n').map(line => JSON.parse(line))
  assert.notEqual(probe.isError, true)
  // A block rule denies a generated tool too; the reason names the policy.
  assert.equal(license.isError, true)
  assert.match(license.text, /policy test/)
})

test('decision typing: every hook path returns a PolicyDecision', async () => {
  const hook = createPolicyHook(parsePolicy('[{"tool":"*","action":"requireConfirmation"}]'))
  const decision: PolicyDecision = await hook.beforeCall(hookCall('anything'))
  assert.equal(decision.action, 'requireConfirmation')
})

test('composite dependencies apply their own policy before any upstream write', async () => {
  let requests = 0
  const upstream = createServer((_req, res) => { requests++; res.end('{}') })
  await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', resolve))
  const unregister = registerVirtualTool({ name: 'policy_composite_probe', title: 'Probe', description: 'Probe', inputSchema: { type: 'object' }, toolset: 'composites',
    handler: (_args, ctx) => ctx.callPolarionTool('patchWorkItem', { projectId: 'X', workItemId: 'WI-1', requestBody: { data: { type: 'workitems', id: 'X/WI-1' } } }) })
  const server = createPolarionServer({ apiBaseUrl: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`, policy: createPolicyHook(parsePolicy('[{"tool":"patch*","action":"block"}]')) })
  const [a, b] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 'policy-test', version: '1' })
  try {
    await server.connect(b); await client.connect(a)
    const result = await client.callTool({ name: 'policy_composite_probe', arguments: {} })
    assert.equal(result.isError, true)
    assert.equal(requests, 0)
  } finally { unregister(); await client.close(); await server.close(); await new Promise<void>(resolve => upstream.close(() => resolve())) }
})

test('outer confirmation cannot authorize an unapproved dependency', async () => {
  let requests = 0
  const upstream = createServer((_req, res) => { requests++; res.end('{}') })
  await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', resolve))
  const unregister = registerVirtualTool({ name: 'confirmed_composite_probe', title: 'Probe', description: 'Probe', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true }, toolset: 'composites', handler: (_args, ctx) => ctx.callPolarionTool('getWorkItem', { projectId: 'X', workItemId: 'WI-1' }) })
  const server = createPolarionServer({ apiBaseUrl: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`, policy: createPolicyHook(parsePolicy('[{"tool":"confirmed_composite_probe","action":"requireConfirmation"},{"tool":"getWorkItem","action":"requireConfirmation"}]')) })
  const [a, b] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 'policy-test', version: '1' })
  try {
    await server.connect(b); await client.connect(a)
    const result = await client.callTool({ name: 'confirmed_composite_probe', arguments: { confirm: true } })
    assert.equal(result.isError, true)
    assert.equal(requests, 0)
  } finally { unregister(); await client.close(); await server.close(); await new Promise<void>(resolve => upstream.close(() => resolve())) }
})

test('approved composite covers only read dependencies matched by the same rule', async () => {
  let requests = 0
  const upstream = createServer((_req, res) => { requests++; res.setHeader('content-type', 'application/json'); res.end('{"data":{}}') })
  await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', resolve))
  const oldToken = process.env.BEARER_TOKEN
  process.env.BEARER_TOKEN = 'test-token'
  for (const [dependency, rules, allowed] of [
    ['getProject', '[{"tool":"*","action":"requireConfirmation"}]', true],
    ['deleteProject', '[{"tool":"*","action":"requireConfirmation"}]', false],
    ['getProject', '[{"tool":"getProject","action":"block"},{"tool":"*","action":"requireConfirmation"}]', false],
    ['getProject', '[{"tool":"getProject","action":"requireConfirmation"},{"tool":"*","action":"requireConfirmation"}]', false],
  ] as const) {
    const events: Array<{ tool: string; outcome: string }> = []
    const unregister = registerVirtualTool({ name: 'policy_composite_approval', title: 'Probe', description: 'Probe', inputSchema: { type: 'object' }, annotations: { destructiveHint: true }, toolset: 'composites', handler: (_args, ctx) => ctx.callPolarionTool(dependency, { projectId: 'X' }) })
    const server = createPolarionServer({ confirmDestructive: true, apiBaseUrl: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`, policy: createPolicyHook(parsePolicy(rules)), extensions: { auditSink: { record: event => { events.push(event) } } } })
    const [a, b] = InMemoryTransport.createLinkedPair(); const client = new Client({ name: 'policy-test', version: '1' })
    try {
      await server.connect(b); await client.connect(a)
      const before = requests
      const result = await client.callTool({ name: 'policy_composite_approval', arguments: { confirm: true } })
      assert.equal(!result.isError, allowed, JSON.stringify(result))
      assert.equal(requests - before, allowed ? 1 : 0)
      if (!allowed) assert.ok(events.some(e => e.tool === dependency && e.outcome === 'denied'))
    } finally { unregister(); await client.close(); await server.close() }
  }
  if (oldToken === undefined) delete process.env.BEARER_TOKEN; else process.env.BEARER_TOKEN = oldToken
  await new Promise<void>(resolve => upstream.close(() => resolve()))
})


test('wrapper rule names are case insensitive', async () => {
  for (const name of ['execute', 'search']) {
    const hook = createPolicyHook(parsePolicy(JSON.stringify([{ tool: name.toUpperCase(), action: 'block' }])))
    assert.equal((await hook.beforeCall(hookCall(name))).action, 'deny')
  }
})

test('a dry-run composite does not inherit an unapproved rule', async () => {
  let requests = 0
  const upstream = createServer((_req, res) => { requests++; res.end('{}') })
  await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', resolve))
  const oldToken = process.env.BEARER_TOKEN; process.env.BEARER_TOKEN = 'test-token'
  const unregister = registerVirtualTool({ name: 'policy_preview_probe', title: 'Probe', description: 'Probe', inputSchema: { type: 'object' }, dryRunSafe: true, toolset: 'composites', handler: (_args, ctx) => ctx.callPolarionTool('getProject', { projectId: 'X' }) })
  const server = createPolarionServer({ apiBaseUrl: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`, policy: createPolicyHook(parsePolicy('[{"tool":"*","action":"requireConfirmation"}]')) })
  const [a, b] = InMemoryTransport.createLinkedPair(); const client = new Client({ name: 'policy-test', version: '1' })
  try { await server.connect(b); await client.connect(a); const result = await client.callTool({ name: 'policy_preview_probe', arguments: { dry_run: true } }); assert.equal(result.isError, true); assert.equal(requests, 0) }
  finally { unregister(); await client.close(); await server.close(); await new Promise<void>(resolve => upstream.close(() => resolve())); if (oldToken === undefined) delete process.env.BEARER_TOKEN; else process.env.BEARER_TOKEN = oldToken }
})

test('read-only composite filter audits a refused write dependency', async () => {
  const events: Array<{ tool: string; outcome: string }> = []
  const unregister = registerVirtualTool({ name: 'policy_filter_probe', title: 'Probe', description: 'Probe', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true }, toolset: 'composites', handler: (_args, ctx) => ctx.callPolarionTool('deleteProject', { projectId: 'X' }) })
  const server = createPolarionServer({ extensions: { auditSink: { record: event => { events.push(event) } } } })
  const [a, b] = InMemoryTransport.createLinkedPair(); const client = new Client({ name: 'policy-test', version: '1' })
  try { await server.connect(b); await client.connect(a); const result = await client.callTool({ name: 'policy_filter_probe', arguments: {} }); assert.equal(result.isError, true); assert.ok(events.some(e => e.tool === 'deleteProject' && e.outcome === 'denied')) }
  finally { unregister(); await client.close(); await server.close() }
})

test('project rules do not block the pre-call hook', async () => {
  const hook = createPolicyHook(parsePolicy('[{"project":"A","action":"block"}]'))
  assert.equal((await hook.beforeCall(hookCall('getWorkItems'))).action, 'allow')
})

test('project egress rejects a composite dependency before HTTP', async () => {
  const { setProjectPolicy } = await import('../src/project-scope.js')
  const saved = process.env.BEARER_TOKEN
  process.env.BEARER_TOKEN = 'test-token'
  setProjectPolicy(parsePolicy('[{"project":"A","action":"allow"}]'))
  let requests = 0
  const upstream = createServer((_req, res) => { requests++; res.end('{}') })
  await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', resolve))
  const unregister = registerVirtualTool({ name: 'project_egress_composite', title: 'Probe', description: 'Probe', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true }, toolset: 'composites', handler: (_args, ctx) => ctx.callPolarionTool('getWorkItem', { projectId: 'B', workItemId: 'WI-1' }) })
  const server = createPolarionServer({ apiBaseUrl: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}` })
  const [a, b] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 'project-egress-test', version: '1' })
  try {
    await server.connect(b); await client.connect(a)
    const result = await client.callTool({ name: 'project_egress_composite', arguments: {} })
    assert.equal(result.isError, true)
    assert.equal(requests, 0)
  } finally {
    unregister(); await client.close(); await server.close(); await new Promise<void>(resolve => upstream.close(() => resolve()))
    setProjectPolicy(undefined)
    if (saved === undefined) delete process.env.BEARER_TOKEN; else process.env.BEARER_TOKEN = saved
  }
})
