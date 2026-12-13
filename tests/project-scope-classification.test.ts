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

test('additional resource identifiers authorize every project segment', () => {
  setProjectPolicy(parsePolicy('[{"project":"A","action":"allow"}]'))
  try {
    const context = { tool: 'patchWorkItems', apiBaseUrl: base, body: undefined, dryRun: false }
    const check = (type: string, id: string) => checkProjectEgress({ url: `${base}/projects/A/workitems`, method: 'PATCH', data: { data: { type, id } } }, context)
    for (const [type, id] of [
      ['document_comments', 'B/space/doc/comment'],
      ['testrun_attachments', 'B/run/file'],
      ['testrecord_attachments', 'A/run/B/case/0/file'],
      ['teststep_results', 'A/run/B/case/0/1'],
      ['externallylinkedworkitems', 'A/item/role/host/B/item'],
    ]) assert.throws(() => check(type, id))
    assert.throws(() => check('teststep_results', 'ambiguous'))
    assert.doesNotThrow(() => check('document_comments', 'A/space/doc/comment'))
  } finally { setProjectPolicy(undefined) }
})
