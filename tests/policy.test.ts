import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { composePolicyHook, createPolicyHook, globToRegExp, parsePolicy } from '../src/policy.js'
import type { PolicyDecision, PolicyHook } from '../src/extensions.js'
import { createPolarionServer } from '../src/server.js'
import { registerVirtualTool } from '../src/virtual-tools.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'

// Direct composite calls need the full catalogue; code mode exposes only search and execute.
process.env.MCP_MODE = 'full'

function hookCall(tool: string, args: Record<string, unknown> = {}, readOnly = false) {
  return { tool, args, user: { id: 'anonymous' }, readOnly, destructive: false }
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
  assert.deepEqual(await hook.beforeCall(hookCall('getProjects')), { action: 'allow' })
  // A project read-only rule denies a write tool call for that project.
  assert.equal((await hook.beforeCall(hookCall('patchWorkItem', { projectId: 'SECRET' }))).action, 'deny')
  assert.equal((await hook.beforeCall(hookCall('patchWorkItem', { project: 'SECRET', dry_run: 'true' }))).action, 'allow')
  assert.equal((await hook.beforeCall(hookCall('patchWorkItem', { project: 'OTHER' }))).action, 'allow')
  // Tool glob blocks deletes, including with a project the rule does not mention.
  assert.equal((await hook.beforeCall(hookCall('deleteWorkItems', { project: 'OTHER' }))).action, 'deny')
  // A project rule does not match calls whose project is not derivable.
  assert.equal((await hook.beforeCall(hookCall('executeJob'))).action, 'allow')
  // Read-only tools pass a readOnly rule without dry_run.
  assert.equal((await hook.beforeCall(hookCall('patchWorkItem', { projectId: 'SECRET' }, true))).action, 'allow')
  // No match at all: default allow.
  assert.equal((await hook.beforeCall(hookCall('patchWorkItem'))).action, 'allow')
})

test('readOnly rules deny malformed dry_run values and block reasons are customizable', async () => {
  const hook = createPolicyHook(parsePolicy('{"rules":[' +
    '{"project":"X","action":"readOnly"},' +
    '{"tool":"delete*","action":"block","reason":"Deletes run in Polarion only"}]}'))
  const denied = await hook.beforeCall(hookCall('patchWorkItem', { project: 'X', dry_run: 'maybe' }))
  assert.equal(denied.action, 'deny')
  const blocked = await hook.beforeCall(hookCall('deleteWorkItems'))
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
    // A dry_run preview of the write tool stays allowed under a readOnly rule.
    const preview = await client.callTool({ name: 'policy_write_probe', arguments: { dry_run: true } })
    assert.notEqual(preview.isError, true)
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
