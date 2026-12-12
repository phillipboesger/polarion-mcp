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
    await writeFile(file, '[{"project":"X","action":"readOnly"}]')
    assert.deepEqual(parsePolicy(file), { rules: [{ project: 'X', action: 'readOnly' }] })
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
  assert.throws(() => parsePolicy('[{"action":"block","severity":"high"}]'), /unknown key 'severity'/)
  assert.throws(() => parsePolicy('{"rules":[],"extra":true}'), /unknown top-level key 'extra'/)
  const root = await tempRoot()
  try {
    const file = path.join(root, 'policy.json')
    await writeFile(file, '[{"tool":"delete*","action":"nope"}]')
    assert.throws(() => parsePolicy(file), /action must be one of/)
    const missing = path.join(root, 'missing.json')
    // A missing file throws ENOENT naming the path and variable context.
    assert.throws(() => parsePolicy(missing), /missing\.json/)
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

test('the policy hook decides by first match and defaults to allow', async () => {
  const hook = createPolicyHook(parsePolicy('{"rules":[' +
    '{"tool":"get*","action":"allow"},' +
    '{"project":"SECRET","action":"readOnly"},' +
    '{"tool":"delete*","action":"block"}]}'))
  // First match wins: getProjects is allowed even though a later rule could match.
  assert.deepEqual(await hook.beforeCall(hookCall('getProjects', {}, true)), { action: 'allow' })
  // A project read-only rule denies a write tool call for that project.
  assert.equal((await hook.beforeCall(hookCall('patchWorkItem', { projectId: 'SECRET' }))).action, 'deny')
  assert.equal((await hook.beforeCall(hookCall('patchWorkItem', { project: 'SECRET', dry_run: 'true' }, false, true))).action, 'allow')
  assert.equal((await hook.beforeCall(hookCall('patchWorkItem', { project: 'OTHER' }))).action, 'allow')
  // Tool glob blocks deletes, including with a project the rule does not mention.
  assert.equal((await hook.beforeCall(hookCall('deleteWorkItems', { project: 'OTHER' }))).action, 'deny')
  // A project rule does not match calls whose project is not derivable.
  assert.equal((await hook.beforeCall(hookCall('executeJob'))).action, 'deny')
  // Read-only tools pass a readOnly rule without dry_run.
  assert.equal((await hook.beforeCall(hookCall('patchWorkItem', { projectId: 'SECRET' }, true))).action, 'allow')
  // No match at all: default allow.
  assert.equal((await hook.beforeCall(hookCall('patchWorkItem'))).action, 'deny')
})

test('readOnly rules deny malformed dry_run values and block reasons are customizable', async () => {
  const hook = createPolicyHook(parsePolicy('{"rules":[' +
    '{"project":"X","action":"readOnly"},' +
    '{"tool":"delete*","action":"block","reason":"Deletes run in Polarion only"}]}'))
  const denied = await hook.beforeCall(hookCall('patchWorkItem', { project: 'X', dry_run: 'maybe' }))
  assert.equal(denied.action, 'deny')
  const blocked = await hook.beforeCall(hookCall('deleteWorkItems', { project: 'Y' }))
  assert.deepEqual(blocked, { action: 'deny', reason: 'Deletes run in Polarion only' })
  const defaultReason = await createPolicyHook(parsePolicy('[{"tool":"delete*","action":"block"}]')).beforeCall(hookCall('deleteWorkItems'))
  assert.match((defaultReason as { reason: string }).reason, /MCP_POLICY/)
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
    env: { ...process.env, BEARER_TOKEN: 'test-token', MCP_POLICY: '{"rules":[{"tool":"delete*","action":"explode"}]}' },
    encoding: 'utf8', timeout: 20_000,
  })
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /MCP_POLICY rule 0: action must be one of/)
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

test('project rules fail closed across nested and unscoped calls', async () => {
  const hook = createPolicyHook(parsePolicy('[{"project":"X","action":"readOnly"},{"tool":"*","action":"allow"}]'))
  for (const [tool, args] of [
    ['upload_attachment', { target: { projectId: 'X' } }],
    ['patchAllWorkItems', { requestBody: { data: [{ type: 'workitems', id: 'X/WI-1' }] } }],
    ['patchWorkItems', { projectId: 'Y', requestBody: { data: [{ type: 'workitems', id: 'X/WI-1' }] } }],
    ['createProject', { requestBody: { data: { id: 'X' } } }],
    ['patchThing', { requestBody: { data: { relationships: { target: { projectId: 'X' } } } } }],
    ['executeJob', {}],
  ] as const) assert.equal((await hook.beforeCall(hookCall(tool, args))).action, 'deny', tool)
  const block = createPolicyHook(parsePolicy('[{"project":"X","action":"block"},{"tool":"*","action":"allow"}]'))
  assert.equal((await block.beforeCall(hookCall('getAllWorkItems', { query: 'project.id:X' }, true))).action, 'deny')
  assert.equal((await block.beforeCall(hookCall('getProjects', {}, true))).action, 'deny')
  assert.equal((await block.beforeCall(hookCall('getAllWorkItems', { projectId: 'Y', query: 'project.id:X' }, true))).action, 'deny')
})

test('only exact wrapper names apply and dry_run requires support', async () => {
  const hook = createPolicyHook(parsePolicy('[{"tool":"exe*","action":"block"},{"project":"X","action":"readOnly"},{"tool":"*","action":"block"}]'))
  assert.equal((await hook.beforeCall(hookCall('execute'))).action, 'allow')
  assert.equal((await hook.beforeCall(hookCall('patchWorkItem', { projectId: 'X', dry_run: true }))).action, 'deny')
  assert.equal((await hook.beforeCall(hookCall('patchWorkItem', { projectId: 'X', dry_run: true }, false, true))).action, 'allow')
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

test('project policy uses structured targets and applies every touched project', async () => {
  const policy = createPolicyHook(parsePolicy('[{"project":"SANDBOX","action":"allow"},{"project":"*","action":"block"}]'))
  const cases: Array<[string, Record<string, unknown>]> = [
    ['postWorkItems', { projectId: 'PROD', requestBody: { data: [{ type: 'workitems', attributes: { title: 'see SANDBOX/WI-1' } }] } }],
    ['deleteAllWorkItems', { requestBody: { data: [{ type: 'workitems', id: 'PROD/WI-1' }, { type: 'workitems', id: 'SANDBOX/WI-1' }] } }],
    ...['copyDocument', 'branchDocument', 'reuseCollection', 'branchDocuments'].map((name): [string, Record<string, unknown>] => [name, { projectId: 'SANDBOX', requestBody: { targetProjectId: 'PROD' } }]),
  ]
  for (const [tool, args] of cases) assert.equal((await policy.beforeCall(hookCall(tool, args))).action, 'deny', tool)
  const readOnly = createPolicyHook(parsePolicy('[{"project":"PROD","action":"readOnly"}]'))
  assert.equal((await readOnly.beforeCall(hookCall('executeJob', { requestBody: { scope: 'project:PROD', params: { param1: 'a/b' } } }))).action, 'deny')
  assert.equal((await readOnly.beforeCall(hookCall('postGlobalEnumeration', { requestBody: { data: { attributes: { option: 'and/or' } } } }))).action, 'deny')
  assert.equal((await readOnly.beforeCall(hookCall('postWorkItems', { projectId: 'SANDBOX', requestBody: { data: [{ type: 'workitems', attributes: { description: { type: 'text/html', value: 'PROD/x' } } }] } }))).action, 'allow')
})

test('a confirmed composite authorizes dependency confirmation only', async () => {
  const previousToken = process.env.BEARER_TOKEN
  process.env.BEARER_TOKEN = 'fixture-token'
  let requests = 0
  const upstream = createServer((_req, res) => { requests++; res.setHeader('content-type', 'application/json'); res.end('{"data":{}}') })
  await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', resolve))
  const unregister = registerVirtualTool({ name: 'confirmed_composite_probe', title: 'Probe', description: 'Probe', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true }, toolset: 'composites', handler: (_args, ctx) => ctx.callPolarionTool('getWorkItem', { projectId: 'PROD', workItemId: 'WI-1' }) })
  const server = createPolarionServer({ apiBaseUrl: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`, policy: createPolicyHook(parsePolicy('[{"project":"PROD","action":"requireConfirmation"}]')) })
  const [a, b] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 'policy-test', version: '1' })
  try {
    await server.connect(b); await client.connect(a)
    const result = await client.callTool({ name: 'confirmed_composite_probe', arguments: { projectId: 'PROD', confirm: true } })
    assert.notEqual(result.isError, true)
    assert.equal(requests, 1)
  } finally { if (previousToken === undefined) delete process.env.BEARER_TOKEN; else process.env.BEARER_TOKEN = previousToken; unregister(); await client.close(); await server.close(); await new Promise<void>(resolve => upstream.close(() => resolve())) }
})

test('test case project identifiers are evaluated separately', async () => {
  const hook = createPolicyHook(parsePolicy('[{"project":"SANDBOX","action":"allow"},{"project":"PROD","action":"block"}]'))
  assert.equal((await hook.beforeCall(hookCall('deleteTestRecord', { projectId: 'SANDBOX', testCaseProjectId: 'PROD' }))).action, 'deny')
})

test('confirmed named read composites reach their dependencies', async () => {
  const previousToken = process.env.BEARER_TOKEN
  process.env.BEARER_TOKEN = 'fixture-token'
  let requests = 0
  const upstream = createServer((req, res) => {
    requests++
    res.setHeader('content-type', 'application/json')
    const single = /\/workitems\/WI-1(?:\?|$)/.test(req.url ?? '')
    res.end(JSON.stringify({ data: single ? { id: 'PROD/WI-1', type: 'workitems', attributes: { title: 'Item', status: 'open' } } : [] }))
  })
  await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', resolve))
  const server = createPolarionServer({ apiBaseUrl: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`, policy: createPolicyHook(parsePolicy('[{"project":"PROD","action":"requireConfirmation"}]')) })
  const [a, b] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 'policy-test', version: '1' })
  try {
    await server.connect(b); await client.connect(a)
    for (const [name, args] of [
      ['get_workitem_actions', { projectId: 'PROD', workItemId: 'WI-1' }],
      ['read_document_markdown', { projectId: 'PROD', spaceId: 'S', document: 'D' }],
      ['trace_links', { projectId: 'PROD', workItemId: 'WI-1' }],
      ['search_work_items', { projectId: 'PROD' }],
    ] as Array<[string, Record<string, unknown>]>) {
      const before = requests
      const result = await client.callTool({ name, arguments: { ...args, confirm: true } })
      assert.notEqual(result.isError, true, `${name}: ${JSON.stringify(result.content)}`)
      assert.ok(requests > before, name)
    }
  } finally { if (previousToken === undefined) delete process.env.BEARER_TOKEN; else process.env.BEARER_TOKEN = previousToken; await client.close(); await server.close(); await new Promise<void>(resolve => upstream.close(() => resolve())) }
})

test('read-only project does not remove another project confirmation', async () => {
  const hook = createPolicyHook(parsePolicy('[{"project":"A","action":"readOnly"},{"project":"B","action":"requireConfirmation"}]'))
  assert.equal((await hook.beforeCall(hookCall('getWorkItem', { projectId: 'A', targetProjectId: 'B' }, true))).action, 'requireConfirmation')
})
