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
