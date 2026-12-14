import test from 'node:test'
import assert from 'node:assert/strict'
import { checkProjectEgress, setProjectPolicy } from '../src/project-scope.js'
import { parsePolicy } from '../src/policy.js'
import { toolDefinitionMap } from '../src/tools.js'
import { allowedAttributes, bodyFields, multipartParts, refusedTools } from '../src/project-scope-fields.js'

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

/** Body strings of project-route write tools that are deliberately refused. An empty path is the whole body. */
const refusedFields = new Set([
  'postProjectIcons:',
  'branchDocument:query',
  'branchDocuments:documentConfigurations[].query',
  'postTestRuns:data[].attributes.query',
  'patchTestRuns:data[].attributes.query',
  'patchTestRun:data.attributes.query',
  'mergeDocumentFromMaster:userFilter',
  'mergeDocumentToMaster:userFilter',
  'moveProjectAction:location',
  // The `customfields` resource type is not in the identifier table, so the whole write is refused.
  'postProjectCustomFields:data[].attributes.resourceType',
  'postProjectCustomFields:data[].attributes.targetType',
  'importXUnitTestResults:',
])

type Schema = { type?: string | string[]; properties?: Record<string, Schema>; items?: Schema; additionalProperties?: Schema | boolean; oneOf?: Schema[]; anyOf?: Schema[]; allOf?: Schema[] }

/** String leaves that could name a project: resource identity members and ordinary attributes are not among them. */
function bodyStrings(schema: Schema, path = '', attribute: string | undefined = undefined, found = new Set<string>()): Set<string> {
  if ([schema.type].flat().includes('string') && (attribute === undefined || /project|query|path|source|target/i.test(attribute))) found.add(path)
  for (const [key, child] of Object.entries(schema.properties ?? {})) {
    if (schema.properties!.type && ['type', 'id', 'revision'].includes(key) && !path.includes('.attributes')) continue
    const inAttributes = attribute !== undefined || /(^|\.)attributes$/.test(path.replace(/\[\]/g, ''))
    bodyStrings(child, path ? `${path}.${key}` : key, inAttributes ? `${attribute ?? ''}.${key}` : undefined, found)
  }
  if (schema.items) bodyStrings(schema.items, `${path}[]`, attribute, found)
  if (typeof schema.additionalProperties === 'object') bodyStrings(schema.additionalProperties, `${path}.*`, attribute, found)
  for (const branch of [...schema.oneOf ?? [], ...schema.anyOf ?? [], ...schema.allOf ?? []]) bodyStrings(branch, path, attribute, found)
  return found
}

const writeTools = [...toolDefinitionMap.values()].filter(def => def.method.toLowerCase() !== 'get')
const urlScoped = (path: string): boolean => path.includes('{projectId}')
const concrete = (path: string): string => path.replace(/\{projectId\}/g, 'A').replace(/\{[^}]+\}/g, 'x')

test('every project-bearing body string of every write tool is classified or explicitly refused', () => {
  const unclassified: string[] = []
  const used = new Set<string>()
  for (const def of writeTools) {
    const body = (def.inputSchema as Schema).properties?.requestBody
    // Global routes are refused as a whole (asserted below), except the body-scoped bulk branch.
    if (!body || (!urlScoped(def.pathTemplate) && def.name !== 'branchDocuments')) continue
    for (const path of bodyStrings(body)) {
      const entry = `${def.name}:${path}`
      if (refusedFields.has(entry)) { used.add(entry); continue }
      if (path === '' && Object.hasOwn(multipartParts, def.name)) continue
      if (Object.hasOwn(bodyFields[def.name] ?? {}, path.replace(/\[\]$/, ''))) continue
      const attribute = /^data(?:\[\])?\.attributes\.([^.[]+)$/.exec(path)?.[1]
      if (attribute && allowedAttributes[def.name]?.includes(attribute)) continue
      unclassified.push(entry)
    }
  }
  assert.deepEqual(unclassified, [])
  assert.deepEqual([...refusedFields].filter(entry => !used.has(entry)), [], 'stale refused entries')
  for (const table of [bodyFields, multipartParts, allowedAttributes]) {
    for (const name of Object.keys(table)) assert.ok(toolDefinitionMap.has(name), `unknown tool ${name}`)
  }
})

test('refused fields, refused tools and global write routes are refused at runtime', () => {
  setProjectPolicy(parsePolicy('[{"project":"*","action":"allow"}]'))
  try {
    const check = (name: string, data: unknown): void => {
      const def = toolDefinitionMap.get(name)!
      checkProjectEgress({ url: base + concrete(def.pathTemplate), method: def.method, data }, { tool: name, apiBaseUrl: base, body: data, dryRun: false })
    }
    const build = (parts: string[], value: unknown): unknown => {
      if (!parts.length) return value
      const [head, ...rest] = parts
      const list = head.endsWith('[]')
      const child = build(rest, value)
      return { [head.replace('[]', '')]: list ? [child] : child }
    }
    for (const entry of refusedFields) {
      const [name, path] = entry.split(':')
      assert.throws(() => check(name, path ? build(path.split('.'), 'B') : '<testsuite/>'), /MCP_POLICY project scope/, entry)
    }
    for (const def of writeTools) {
      if (urlScoped(def.pathTemplate) || def.name === 'branchDocuments') continue
      assert.throws(() => check(def.name, { data: [] }), /MCP_POLICY project scope/, def.name)
    }
    for (const name of [...refusedTools, 'setLicense']) assert.throws(() => check(name, { data: [] }), /MCP_POLICY project scope/, name)
    for (const data of ['B', { data: [], targetFooProjectId: 'B' }, { targetFooProjectId: 'B' }, { data: { type: 'workitems', targetFooProjectId: 'B' } }]) {
      assert.throws(() => checkProjectEgress({ url: `${base}/projects/A/workitems`, method: 'POST', data }, { tool: 'syntheticTool', apiBaseUrl: base, body: data, dryRun: false }), /MCP_POLICY project scope/)
    }
  } finally { setProjectPolicy(undefined) }
})

test('the resource type name of a project enumeration is not a project reference', () => {
  setProjectPolicy(parsePolicy('[{"project":"A","action":"allow"}]'))
  try {
    const data = { data: [{ type: 'enumerations', attributes: { targetType: '~' } }] }
    const send = (tool: string) => checkProjectEgress({ url: `${base}/projects/A/enumerations`, method: 'POST', data }, { tool, apiBaseUrl: base, body: data, dryRun: false })
    assert.throws(() => send('postWorkItems'))
    assert.doesNotThrow(() => send('postProjectEnumeration'))
  } finally { setProjectPolicy(undefined) }
})
