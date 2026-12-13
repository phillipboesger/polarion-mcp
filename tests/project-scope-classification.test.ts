import test from 'node:test'
import assert from 'node:assert/strict'
import { checkProjectEgress, setProjectPolicy } from '../src/project-scope.js'
import { parsePolicy } from '../src/policy.js'

const base = 'https://example.test/polarion/rest/v1'

test('project-scoped work item writes authorize body resource IDs', () => {
  setProjectPolicy(parsePolicy('[{"project":"A","action":"allow"}]'))
  try {
    const context = { tool: 'patchWorkItems', apiBaseUrl: base, body: undefined, dryRun: false }
    const check = (id: string) => checkProjectEgress({ url: `${base}/projects/A/workitems`, method: 'PATCH', data: { data: [{ type: 'workitems', id, attributes: { title: 'Updated' } }] } }, context)
    assert.throws(() => check('B/WI-1'))
    assert.doesNotThrow(() => check('A/WI-1'))
  } finally { setProjectPolicy(undefined) }
})
