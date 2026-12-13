import test from 'node:test'
import assert from 'node:assert/strict'
import { checkProjectEgress, setProjectPolicy } from '../src/project-scope.js'
import { parsePolicy } from '../src/policy.js'
import { toolDefinitionMap } from '../src/tools.js'

const base = 'https://example.test/polarion/rest/v1'
const policy = '[{"project":"A","action":"allow"},{"project":"R","action":"readOnly"}]'

function send(tool: string, data: unknown): void {
  const definition = toolDefinitionMap.get(tool)!
  const path = definition.pathTemplate.replace(/\{projectId\}/g, 'A').replace(/\{[^}]+\}/g, 'x')
  checkProjectEgress({ url: base + path, method: definition.method, data }, { tool, apiBaseUrl: base, body: data, dryRun: false })
}

function scoped(run: () => void): void {
  setProjectPolicy(parsePolicy(policy))
  try { run() } finally { setProjectPolicy(undefined) }
}

test('copy, branch and reuse need write access on the target project', () => scoped(() => {
  for (const tool of ['copyDocument', 'branchDocument', 'reuseCollection']) {
    assert.doesNotThrow(() => send(tool, { targetProjectId: 'A' }), tool)
    assert.doesNotThrow(() => send(tool, {}), tool)
    for (const targetProjectId of ['B', 'R', '', 'A/B', null, 1, ['A']]) assert.throws(() => send(tool, { targetProjectId }), tool)
    assert.throws(() => send(tool, { targetProjectId: 'A', secret: 'x' }), tool)
    assert.throws(() => send(tool, null), tool)
    assert.throws(() => send(tool, 'targetProjectId=A'), tool)
  }
}))

test('bulk branching authorizes every source and target', () => scoped(() => {
  const entry = { sourceDocument: 'A/S/D', targetProjectId: 'A' }
  assert.doesNotThrow(() => send('branchDocuments', { documentConfigurations: [entry, { ...entry, sourceDocument: 'R/S/D' }] }))
  for (const bad of [
    { ...entry, sourceDocument: 'B/S/D' }, { ...entry, sourceDocument: 'S/D' }, { ...entry, sourceDocument: 'D' },
    { ...entry, targetProjectId: 'B' }, { ...entry, targetProjectId: 'R' }, { sourceDocument: 'A/S/D' }, { targetProjectId: 'A' },
    { ...entry, query: 'type:x' }, { ...entry, unknown: 'x' },
  ]) assert.throws(() => send('branchDocuments', { documentConfigurations: [entry, bad] }), JSON.stringify(bad))
  for (const body of [{}, { documentConfigurations: [] }, { documentConfigurations: entry }, { documentConfigurations: [null] }, undefined]) assert.throws(() => send('branchDocuments', body))
}))

test('document, part and work item references are qualified or take the URL project', () => scoped(() => {
  assert.doesNotThrow(() => send('moveToDocument', { targetDocument: 'A/S/D', nextPart: 'A/S/D/workitem_X', previousPart: 'workitem_Y' }))
  for (const targetDocument of ['B/S/D', 'R/S/D', 'S/D', 'A//D', 'A/S/D/x']) assert.throws(() => send('moveToDocument', { targetDocument }), targetDocument)
  assert.throws(() => send('moveToDocument', { targetDocument: 'A/S/D', nextPart: 'B/S/D/workitem_X' }))
  assert.doesNotThrow(() => send('moveWorkItemsToDocument', { targetDocument: 'A/S/D', workItemGroups: [{ workItemIds: ['A/WI-1', 'WI-2'] }] }))
  for (const id of ['B/WI-1', 'R/WI-1', 'A/x/WI-1']) assert.throws(() => send('moveWorkItemsToDocument', { targetDocument: 'A/S/D', workItemGroups: [{ workItemIds: ['A/WI-1', id] }] }), id)
  assert.doesNotThrow(() => send('moveDocumentParts', { after: 'workitem_X' }))
  assert.throws(() => send('moveDocumentParts', { parent: 'B/S/D/workitem_X' }))
  assert.doesNotThrow(() => send('overwriteDocumentParts', { partIds: ['workitem_X'] }))
  assert.throws(() => send('overwriteDocumentParts', { partIds: ['B/S/D/workitem_X'] }))
}))

test('operations with an unknowable project stay refused and echo nothing', () => scoped(() => {
  for (const tool of ['mergeDocumentToMaster', 'mergeDocumentFromMaster']) {
    assert.throws(() => send(tool, undefined), tool)
    assert.throws(() => send(tool, { createBaseline: true }), tool)
  }
  assert.throws(() => send('copyDocument', { targetProjectId: 'secretproject' }), error => {
    assert.ok(error instanceof Error)
    assert.doesNotMatch(error.message, /secretproject/)
    return true
  })
}))
