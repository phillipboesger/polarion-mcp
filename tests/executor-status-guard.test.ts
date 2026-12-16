import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { AxiosRequestConfig, InternalAxiosRequestConfig } from 'axios'
import { executeApiTool } from '../src/executor.js'
import { toolDefinitionMap, securitySchemes } from '../src/tools.js'
import { writeLimitsFromEnv, type WriteLimits } from '../src/write-verification.js'
import { _optionsCache } from '../src/guards.js'

async function run(name: string, args: Record<string, unknown>, reachable = false, limits: WriteLimits = {}) {
  _optionsCache.clear()
  const calls: AxiosRequestConfig[] = []
  const httpClient = async (config: AxiosRequestConfig) => {
    calls.push(config)
    const url = String(config.url)
    const data = url.includes('getAvailableOptions') ? [{ id: 'done' }, { id: 'open' }] : url.includes('getWorkflowActions') ? (reachable ? [{ nativeActionId: 'finish', targetStatus: 'done', available: true }] : []) : { attributes: { status: 'open' } }
    return { data: { data }, status: 200, statusText: 'OK', headers: {}, config: {} as InternalAxiosRequestConfig }
  }
  const definition = toolDefinitionMap.get(name)
  assert.ok(definition)
  const previous = process.env.BEARER_TOKEN
  process.env.BEARER_TOKEN = 'test-token'
  let result
  try {
    result = await executeApiTool(name, definition, args, securitySchemes, { httpClient, minIntervalMs: 0, maxRetries: 0 }, undefined, 'http://example.test', false, limits)
  } finally {
    if (previous === undefined) delete process.env.BEARER_TOKEN
    else process.env.BEARER_TOKEN = previous
  }
  return { result, calls, text: (result.content[0] as { text: string }).text }
}
const body = { data: { attributes: { status: 'done' } } }
const item = { projectId: 'P', workItemId: 'W', requestBody: body }
const patch = (calls: AxiosRequestConfig[]) => calls.some(c => String(c.method).toUpperCase() === 'PATCH')
const guardCalls = (calls: AxiosRequestConfig[]) => calls.filter(c => String(c.url).includes('getWorkflowActions') || Boolean(c.params?.['fields[workitems]']) || Boolean(c.params?.['fields[testruns]']))

test('direct work item status is refused', async () => {
  const r = await run('patchWorkItem', item)
  assert.match(r.text, /^Write refused: Status write refused:/)
  assert.equal(patch(r.calls), false)
})
test('workflowAction without body status makes no status-guard requests', async () => {
  const r = await run('patchWorkItem', { ...item, workflowAction: 'finish', requestBody: { data: { attributes: { title: 'new' } } } })
  assert.equal(guardCalls(r.calls).length, 0)
  assert.equal(patch(r.calls), true)
})
test('workflowAction combined with a body status is refused', async () => {
  const r = await run('patchWorkItem', { ...item, workflowAction: 'finish' })
  assert.match(r.text, /^Write refused: Status write refused:.*not both/)
  assert.equal(patch(r.calls), false)
})
test('override permits workflowAction with a body status', async () => {
  const r = await run('patchWorkItem', { ...item, workflowAction: 'finish' }, false, { allowDirectStatusWrite: true })
  assert.equal(patch(r.calls), true)
})
test('override permits direct status write', async () => {
  const r = await run('patchWorkItem', item, false, { allowDirectStatusWrite: true })
  assert.equal(patch(r.calls), true)
})
test('dry run includes refusal warning', async () => {
  const r = await run('patchWorkItem', { ...item, dry_run: true })
  assert.match(r.text, /Status write refused:/)
  assert.equal(patch(r.calls), false)
})
test('bulk refusal blocks the write', async () => {
  const r = await run('patchWorkItems', { projectId: 'P', requestBody: { data: [{ id: 'P/W1', attributes: { status: 'open' } }, { id: 'P/W2', attributes: { status: 'done' } }] } })
  assert.match(r.text, /Status write refused:/)
  assert.equal(patch(r.calls), false)
})
test('reachable test run permits write', async () => {
  const r = await run('patchTestRun', { projectId: 'P', testRunId: 'T', requestBody: body }, true)
  assert.equal(patch(r.calls), true)
})
test('unreachable test run is refused', async () => {
  const r = await run('patchTestRun', { projectId: 'P', testRunId: 'T', requestBody: body })
  assert.match(r.text, /Status write refused:/)
  assert.equal(patch(r.calls), false)
})
test('document status change is refused', async () => {
  const r = await run('patchDocument', { projectId: 'P', spaceId: 'S', documentName: 'D', requestBody: body })
  assert.match(r.text, /Status write refused:/)
  assert.equal(patch(r.calls), false)
})
test('changeTypeTo skips status guard', async () => {
  const r = await run('patchWorkItem', { ...item, changeTypeTo: 'task' })
  assert.equal(guardCalls(r.calls).length, 0)
  assert.equal(patch(r.calls), true)
})
test('patch without status skips status guard', async () => {
  const r = await run('patchWorkItem', { ...item, requestBody: { data: { attributes: { title: 'new' } } } })
  assert.equal(guardCalls(r.calls).length, 0)
  assert.equal(patch(r.calls), true)
})
test('direct status override environment flag is opt-in', () => {
  assert.equal(writeLimitsFromEnv({ MCP_ALLOW_DIRECT_STATUS_WRITE: 'true' }).allowDirectStatusWrite, true)
  assert.equal('allowDirectStatusWrite' in writeLimitsFromEnv({}), false)
})
