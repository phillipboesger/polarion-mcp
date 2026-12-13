import test from 'node:test'
import assert from 'node:assert/strict'
import { parsePolicy } from '../src/policy.js'
import { checkProjectEgress, setProjectPolicy } from '../src/project-scope.js'
import { sendWithRetry } from '../src/httpClient.js'

const base = 'https://example.test/polarion/rest/v1'
const context = { tool: 'getWorkItem', apiBaseUrl: base, body: undefined, dryRun: false }
const check = (path: string, method = 'GET') => checkProjectEgress({ url: base + path, method }, context)

test('project egress is fail closed and matches each project and tool', async () => {
  setProjectPolicy(parsePolicy('[{"project":"A","action":"allow"},{"project":"B","tool":"get*","action":"readOnly"}]'))
  try {
    assert.doesNotThrow(() => check('/projects/A/workitems/X'))
    assert.doesNotThrow(() => check('/metadata'))
    assert.throws(() => check('/projects', 'POST'))
    assert.throws(() => check('/jobs/actions/execute', 'POST'))
    assert.doesNotThrow(() => check('/projects/B/workitems/X'))
    for (const path of ['/projects/AB/workitems/X', '/projects/a/workitems/X', '/projects', '/all/workitems', '/jobs/actions/execute', '/projects/A/workitems/X/linkedworkitems/relates_to/C/Y', '/projects/A/testruns/T/testrecords/C/Y/0', '/projects/A%2FB/workitems/X', '/projects/A%252FB/workitems/X', '/projects/../workitems/X', '/projects/%2e%2e/workitems/X', '/projects//workitems/X', '/projects/A\\B/workitems/X', '/projects/A%3Ffoo/workitems/X']) {
      assert.throws(() => check(path), path)
    }
    assert.throws(() => checkProjectEgress({ url: 'https://other.test/polarion/rest/v1/projects/A', method: 'GET' }, context))
    assert.throws(() => checkProjectEgress({ url: base + 'x/projects/A', method: 'GET' }, context))
    assert.throws(() => check('/projects/B/workitems/X', 'PATCH'))
    assert.throws(() => checkProjectEgress({ url: base + '/projects/A/workitems', method: 'POST', data: {} }, context))
    let sent = false
    await assert.rejects(sendWithRetry({ url: base + '/projects/A', method: 'GET' }, { httpClient: async () => { sent = true; throw Error('sent') } }))
    assert.equal(sent, false)
  } finally { setProjectPolicy(undefined) }
})

test('tool-only policy leaves HTTP behavior unchanged and ordered project rules apply', async () => {
  setProjectPolicy(parsePolicy('[{"tool":"*","action":"block"}]'))
  let sent = 0
  try {
    await sendWithRetry({ url: base + '/projects/A', method: 'GET' }, { minIntervalMs: 0, httpClient: async config => { sent++; assert.equal(config.maxRedirects, undefined); return { data: {}, status: 200, statusText: 'OK', headers: {}, config: {} as never } } })
    assert.equal(sent, 1)
    setProjectPolicy(parsePolicy('[{"project":"A","tool":"GET*","action":"block"},{"project":"*","action":"allow"}]'))
    assert.throws(() => check('/projects/A/workitems/X'))
    assert.doesNotThrow(() => check('/projects/B/workitems/X'))
  } finally { setProjectPolicy(undefined) }
})

test('pre-write guard lookup cannot send to a disallowed project', async () => {
  const { checkWorkItemEnumFields } = await import('../src/guards.js')
  setProjectPolicy(parsePolicy('[{"project":"A","action":"allow"}]'))
  let sent = 0
  try {
    const result = await checkWorkItemEnumFields('B', 'WI-1', { status: 'open' }, { baseUrl: base, headers: {}, rejectUnauthorized: true }, { egress: context, minIntervalMs: 0, httpClient: async () => { sent++; throw Error('sent') } }, 0)
    assert.equal(result.ok, false)
    assert.equal(sent, 0)
  } finally { setProjectPolicy(undefined) }
})

test('mutation bodies enforce project access before sending', async () => {
  const resource = (type: string, id?: string) => ({ type, ...(id === undefined ? {} : { id }) })
  const body = (type: string, id?: string, relationships?: unknown) => ({ data: { ...resource(type, id), attributes: { title: 'Updated' }, ...(relationships ? { relationships } : {}) } })
  const relationship = (type: string, id: string) => ({ data: resource(type, id) })
  const cases: Array<[string, unknown, boolean]> = [
    ['/projects/A/workitems/WI-1', body('workitems', 'A/WI-1'), true],
    ['/projects/A/workitems', body('workitems'), true],
    ['/projects/A/spaces/S/documents/D', body('documents', 'A/S/D'), true],
    ['/projects/A/testruns/T/testrecords', body('testrecords', 'A/T/A/WI-1/0'), true],
    ['/projects/A', body('workitems', 'B/WI-1'), false],
    ['/projects/A/workitems/WI-1', body('workitems', 'b/WI-1'), false],
    ['/projects/A/workitems/WI-1', body('workitems', 'A/WI-1', { linkedWorkItems: relationship('workitems', 'B/WI-1') }), true],
    ['/projects/A/workitems/WI-1', body('workitems', 'A/WI-1', { targetDocument: relationship('documents', 'B/S/D') }), false],
    ['/projects/A/workitems/WI-1', body('workitems', 'A/WI-1', { linkedWorkItems: relationship('workitems', 'C/WI-1') }), false],
    ['/projects/A/workitems/WI-1', body('linkedworkitems', 'A/WI-1/relates_to/C/WI-2'), false],
    ['/projects/A/testruns/T/testrecords', body('testrecords', 'A/T/C/WI-1/0'), false],
    ['/projects/A', body('projects', 'B'), false],
    ['/projects/A', body('unknown', 'A/WI-1'), false],
    ['/projects/A', {}, false], ['/projects/A', null, false], ['/projects/A', [], false], ['/projects/A', 'secret-body', false],
    ['/projects/A', { ...body('workitems', 'A/WI-1'), targetDocument: 'secret-body' }, false],
    ['/projects/A', { data: { type: 'workitems', id: 'A/WI-1', attributes: { nested: { data: { type: 'workitems', id: 'C/WI-1' } } } } }, false],
  ]
  setProjectPolicy(parsePolicy('[{"project":"A","action":"allow"},{"project":"B","action":"readOnly"}]'))
  try {
    for (const [path, data, allowed] of cases) {
      let sent = 0
      const request = sendWithRetry({ url: base + path, method: 'PATCH', data }, { egress: context, minIntervalMs: 0, postMutationDelayMs: 0, httpClient: async () => { sent++; return { data: {}, status: 200, statusText: 'OK', headers: {}, config: {} as never } } })
      if (allowed) await assert.doesNotReject(request, path)
      else await assert.rejects(request, error => { assert.ok(error instanceof Error); assert.doesNotMatch(error.message, /secret-body/); return true }, path)
      assert.equal(sent, allowed ? 1 : 0, path)
    }
  } finally { setProjectPolicy(undefined) }
})

test('SQL query parameters are refused before sending only under project rules', async () => {
  const requests = [
    { method: 'GET', url: base + '/projects/A/workitems', params: { query: 'type:x OR SQL : select *' } },
    { method: 'POST', url: base + '/projects/A/workitems', data: { data: { type: 'workitems', attributes: { query: 'sQl:\nselect *' } } } },
  ]
  let sent = 0
  const options = { egress: context, minIntervalMs: 0, postMutationDelayMs: 0, httpClient: async () => { sent++; return { data: {}, status: 200, statusText: 'OK', headers: {}, config: {} as never } } }
  setProjectPolicy(parsePolicy('[{"project":"A","action":"allow"}]'))
  try {
    for (const request of requests) await assert.rejects(sendWithRetry(request, options), /SQL query/)
    assert.equal(sent, 0)
    assert.doesNotThrow(() => checkProjectEgress({ url: base + '/projects/A/workitems', params: { query: 'type:sqlserver' } }, context))
    setProjectPolicy(undefined)
    for (const request of requests) await assert.doesNotReject(sendWithRetry(request, options))
    assert.equal(sent, 2)
  } finally { setProjectPolicy(undefined) }
})
