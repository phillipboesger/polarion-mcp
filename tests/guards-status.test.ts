import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AxiosError, type AxiosRequestConfig, type InternalAxiosRequestConfig } from 'axios'
import { checkStatusTransitions, type StatusGuardTarget } from '../src/guards.js'

const context = { baseUrl: 'http://example.test', headers: {}, rejectUnauthorized: true }
const target: StatusGuardTarget = { resource: 'workitem', projectId: 'P', id: 'A/1', status: 'done' }
const action = { nativeActionId: 'finish', targetStatus: 'done', available: true, requiredFields: ['resolution'] }

function fake(options: { current?: string; actions?: unknown[]; fail?: 'read' | 'lookup' } = {}) {
  const calls: string[] = []
  const httpClient = async (config: AxiosRequestConfig) => {
    const url = String(config.url)
    calls.push(url)
    const lookup = url.includes('getWorkflowActions')
    if (options.fail === (lookup ? 'lookup' : 'read')) {
      throw new AxiosError('failure', undefined, undefined, undefined, { status: 500, statusText: 'Error', data: {}, headers: {}, config: {} as InternalAxiosRequestConfig })
    }
    return { data: { data: lookup ? (options.actions ?? []) : { attributes: { status: options.current ?? 'open' } } }, status: 200, statusText: 'OK', headers: {}, config: {} as InternalAxiosRequestConfig }
  }
  return { calls, opts: { httpClient, maxRetries: 0 } }
}

async function refused(targets: StatusGuardTarget[], options: ReturnType<typeof fake>['opts']) {
  const result = await checkStatusTransitions(targets, context, options)
  assert.equal(result.ok, false)
  if (result.ok) throw new Error('Expected refusal')
  return result.reason
}

test('no matching action lists available actions', async () => {
  const f = fake({ actions: [{ ...action, targetStatus: 'other' }] })
  assert.match(await refused([target], f.opts), /finish.*other/)
})
test('unknown status is refused', async () => {
  assert.match(await refused([{ ...target, status: 'unknown-id' }], fake().opts), /unknown-id/)
})
test('matching action recommends workflow action and required fields', async () => {
  const reason = await refused([target], fake({ actions: [action] }).opts)
  assert.match(reason, /workflowAction=finish/)
  assert.match(reason, /requiredFields.*resolution/)
})
test('unavailable action reports reason', async () => {
  assert.match(await refused([target], fake({ actions: [{ ...action, available: false, unavailableReason: 'blocked' }] }).opts), /blocked/)
})
test('unchanged status needs one request', async () => {
  const f = fake({ current: 'done' })
  assert.deepEqual(await checkStatusTransitions([target], context, f.opts), { ok: true })
  assert.equal(f.calls.length, 1)
})
test('override makes no requests', async () => {
  const f = fake()
  assert.deepEqual(await checkStatusTransitions([target], context, f.opts, { allowDirectStatusWrite: true }), { ok: true })
  assert.equal(f.calls.length, 0)
})
test('lookup cap refuses before requests', async () => {
  const f = fake()
  assert.match(await refused(Array.from({ length: 26 }, () => target), f.opts), /current status unknown.*cap/)
  assert.equal(f.calls.length, 0)
})
test('bulk checks subsequent items after unchanged item', async () => {
  const f = fake()
  const first = { ...target, status: 'open', id: 'first' }
  assert.match(await refused([first, { ...target, id: 'second' }], f.opts), /second/)
  assert.equal(f.calls.length, 3)
})
test('reachable test run passes', async () => {
  assert.deepEqual(await checkStatusTransitions([{ ...target, resource: 'testrun' }], context, fake({ actions: [action] }).opts), { ok: true })
})
test('unreachable test run is refused', async () => {
  assert.match(await refused([{ ...target, resource: 'testrun' }], fake().opts), /Workflow actions/)
})
test('changed document status is refused', async () => {
  assert.match(await refused([{ ...target, resource: 'document', spaceId: 'S' }], fake().opts), /Documents expose no workflow lookup/)
})
test('unchanged document status passes', async () => {
  assert.deepEqual(await checkStatusTransitions([{ ...target, resource: 'document', spaceId: 'S' }], context, fake({ current: 'done' }).opts), { ok: true })
})
test('workflow lookup failure fails closed', async () => {
  assert.match(await refused([target], fake({ fail: 'lookup' }).opts), /500/)
})
test('status read failure fails closed', async () => {
  assert.match(await refused([target], fake({ fail: 'read' }).opts), /unknown.*500/)
})
test('path segments are encoded', async () => {
  const f = fake({ current: 'done' })
  await checkStatusTransitions([{ ...target, projectId: 'P /', id: 'A/1', resource: 'document', spaceId: 'S /' }], context, f.opts)
  assert.match(f.calls[0], /P%20%2F\/spaces\/S%20%2F\/documents\/A%2F1/)
})
