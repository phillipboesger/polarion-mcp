import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AxiosError, type AxiosRequestConfig, type AxiosResponse } from 'axios'
import { checkStatusTransitions, MAX_STATUS_LOOKUPS } from '../src/guards.js'

const context = { baseUrl: 'http://example.test', headers: {}, rejectUnauthorized: true }
const target = { resource: 'workitem' as const, projectId: 'P', id: 'A/1', status: 'done' }
const action = { nativeActionId: 'finish', targetStatus: 'done', available: true, requiredFields: ['resolution'] }

test('status transitions enforce workflow and fail closed', async () => {
  let calls: string[] = []
  let current = 'open'
  let actions: unknown[] = [action]
  let fail = false
  const httpClient = async (config: AxiosRequestConfig): Promise<AxiosResponse> => {
    calls.push(String(config.url))
    if (fail) throw new Error('lookup failed')
    return { data: { data: String(config.url).includes('getWorkflowActions') ? actions : { attributes: { status: current } } }, status: 200, statusText: 'OK', headers: {}, config: {} as any }
  }
  const run = (t = target) => checkStatusTransitions([t], context, { httpClient })
  let result = await run()
  assert.equal(result.ok, false); if (!result.ok) assert.match(result.reason, /workflowAction=finish/)
  assert.match(calls[0], /A%2F1/)
  actions = [{ ...action, available: false, unavailableReason: 'blocked' }]
  result = await run(); if (!result.ok) assert.match(result.reason, /blocked/); else assert.fail()
  actions = []; result = await run(); if (!result.ok) assert.match(result.reason, /Workflow actions/); else assert.fail()
  current = 'done'; calls = []; assert.deepEqual(await run(), { ok: true }); assert.equal(calls.length, 1)
  calls = []; assert.deepEqual(await checkStatusTransitions([target], context, { httpClient }, { allowDirectStatusWrite: true }), { ok: true }); assert.equal(calls.length, 0)
  result = await checkStatusTransitions(Array(MAX_STATUS_LOOKUPS + 1).fill(target), context, { httpClient }); assert.equal(result.ok, false); assert.equal(calls.length, 0)
  current = 'open'; actions = [action]
  assert.deepEqual(await run({ ...target, resource: 'testrun' as any }), { ok: true })
  actions = []; assert.equal((await run({ ...target, resource: 'testrun' as any })).ok, false)
  assert.equal((await run({ ...target, resource: 'document' as any })).ok, false)
  current = 'done'; assert.deepEqual(await run({ ...target, resource: 'document' as any }), { ok: true })
  current = 'open'; fail = true; assert.equal((await run()).ok, false)
})

test('bulk and HTTP failures block with context', async () => {
  let lookupError = false
  let readError = false
  const httpClient = async (config: AxiosRequestConfig): Promise<AxiosResponse> => {
    const url = String(config.url)
    if (readError || (lookupError && url.includes('getWorkflowActions'))) throw new AxiosError('failure', undefined, undefined, undefined, { status: 500, statusText: 'Error', data: {}, headers: {}, config: {} as any })
    return { data: { data: url.includes('getWorkflowActions') ? [] : { attributes: { status: url.includes('first') ? 'done' : 'open' } } }, status: 200, statusText: 'OK', headers: {}, config: {} as any }
  }
  const opts = { httpClient, maxRetries: 0 }
  let result = await checkStatusTransitions([{ ...target, id: 'first' }, { ...target, id: 'second', status: 'unknown-id' }], context, opts)
  assert.equal(result.ok, false); if (!result.ok) assert.match(result.reason, /second.*unknown-id/)
  lookupError = true; result = await checkStatusTransitions([target], context, opts)
  assert.equal(result.ok, false); if (!result.ok) assert.match(result.reason, /500/)
  readError = true; result = await checkStatusTransitions([target], context, opts)
  assert.equal(result.ok, false); if (!result.ok) assert.match(result.reason, /unknown.*500/)
})
