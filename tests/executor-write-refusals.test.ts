import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { AxiosRequestConfig, AxiosResponse } from 'axios'
import { executeApiTool } from '../src/executor.js'
import { toolDefinitionMap, securitySchemes } from '../src/tools.js'
import { _optionsCache, _fieldKeyCache, _userExistsCache } from '../src/guards.js'

const WRITE_METHODS = new Set(['POST', 'PATCH', 'PUT', 'DELETE'])

type Responder = (config: AxiosRequestConfig) => unknown

// Runs one tool call against an injected HTTP client, with a bearer token set for the call.
// `respond` answers each request by URL/method; every request is recorded in `calls`.
async function attempt(name: string, args: Record<string, unknown>, respond: Responder = () => ({ data: { data: { attributes: {} } } })) {
  _optionsCache.clear()
  _fieldKeyCache.clear()
  _userExistsCache.clear()
  const calls: AxiosRequestConfig[] = []
  const httpClient = async (config: AxiosRequestConfig): Promise<AxiosResponse> => {
    calls.push(config)
    const body = respond(config)
    if (body instanceof Error) throw body
    // A non-Error value thrown by the transport: `{ thrown }` is the test-only marker for it.
    if (body && typeof body === 'object' && 'thrown' in body) throw (body as { thrown: unknown }).thrown
    return { data: body, status: 200, statusText: 'OK', headers: {}, config: config as any }
  }
  const definition = toolDefinitionMap.get(name)
  assert.ok(definition, `tool ${name} exists`)
  const previous = process.env.BEARER_TOKEN
  process.env.BEARER_TOKEN = 'test-token'
  try {
    const result = await executeApiTool(name, definition, args as any, securitySchemes, { httpClient, minIntervalMs: 0, maxRetries: 0 }, undefined, 'http://example.test', false, {})
    return { result, calls }
  } finally {
    if (previous === undefined) delete process.env.BEARER_TOKEN
    else process.env.BEARER_TOKEN = previous
  }
}

const writesSent = (calls: AxiosRequestConfig[]) => calls.filter(c => WRITE_METHODS.has(String(c.method).toUpperCase()))

// A refusal must be an error result whose only content is the exact refusal text.
function assertRefused(result: { isError?: boolean; content: unknown[] }, text: string) {
  assert.equal(result.isError, true, 'a refused write must set isError: true')
  assert.deepEqual(result.content, [{ type: 'text', text }])
}

// Answers the Work Item read that the expected_updated guard performs (fields[workitems]=updated).
const updatedReader = (updated: unknown) => (config: AxiosRequestConfig) => {
  if (String(config.method).toUpperCase() !== 'GET') return { data: {} }
  return { data: { attributes: { updated } } }
}

const titleBody = { data: { attributes: { title: 'new title' } } }

// ----- expected_updated: a write is refused when the item changed since it was read -----

test('expected_updated mismatch refuses the Work Item write with the exact message and sends no write', async () => {
  const { result, calls } = await attempt('patchWorkItem', {
    projectId: 'P', workItemId: 'W1', expected_updated: '2026-01-01T00:00:00Z', requestBody: titleBody,
  }, updatedReader('2026-02-02T10:00:00Z'))
  assertRefused(result, 'Write refused: W1 changed in Polarion since you read it (now 2026-02-02T10:00:00Z). Re-read and re-apply.')
  assert.equal(writesSent(calls).length, 0)
})

test('expected_updated refuses the write when the current updated value cannot be read', async () => {
  const { result, calls } = await attempt('patchWorkItem', {
    projectId: 'P', workItemId: 'W1', expected_updated: '2026-01-01T00:00:00Z', requestBody: titleBody,
  }, (config) => {
    if (String(config.method).toUpperCase() === 'GET') return new Error('Polarion unreachable')
    return { data: {} }
  })
  assertRefused(result, 'Write refused: could not read the current updated value for W1. Re-read and re-apply.')
  assert.equal(writesSent(calls).length, 0)
})

test('expected_updated refuses the write when Polarion returns no usable updated value', async () => {
  for (const current of [undefined, null, 42, 'not-a-date', '2026-13-45T00:00:00Z']) {
    const { result, calls } = await attempt('patchWorkItem', {
      projectId: 'P', workItemId: 'W1', expected_updated: '2026-01-01T00:00:00Z', requestBody: titleBody,
    }, updatedReader(current))
    assertRefused(result, 'Write refused: could not read the current updated value for W1. Re-read and re-apply.')
    assert.equal(writesSent(calls).length, 0, `no write for current=${String(current)}`)
  }
})

test('expected_updated still refuses with the exact message when the read throws a non-Error value', async () => {
  const { result, calls } = await attempt('patchWorkItem', {
    projectId: 'P', workItemId: 'W1', expected_updated: '2026-01-01T00:00:00Z', requestBody: titleBody,
  }, (config) => (String(config.method).toUpperCase() === 'GET' ? { thrown: 'socket hang up' } : { data: {} }))
  assertRefused(result, 'Write refused: could not read the current updated value for W1. Re-read and re-apply.')
  assert.equal(writesSent(calls).length, 0)
})

test('expected_updated that matches the current updated value lets the write through', async () => {
  // Same instant written with a different offset: the comparison is on the parsed time, not the string.
  const { result, calls } = await attempt('patchWorkItem', {
    projectId: 'P', workItemId: 'W1', expected_updated: '2026-01-01T01:00:00+01:00', requestBody: titleBody,
  }, updatedReader('2026-01-01T00:00:00Z'))
  assert.notEqual(result.isError, true, JSON.stringify(result.content))
  assert.equal(writesSent(calls).length, 1)
})

test('expected_updated refuses a Document write when the document changed, naming the document', async () => {
  const { result, calls } = await attempt('patchDocument', {
    projectId: 'P', spaceId: 'S', documentName: 'D1', expected_updated: '2026-01-01T00:00:00Z', requestBody: titleBody,
  }, updatedReader('2026-03-03T00:00:00Z'))
  assertRefused(result, 'Write refused: D1 changed in Polarion since you read it (now 2026-03-03T00:00:00Z). Re-read and re-apply.')
  assert.equal(writesSent(calls).length, 0)
})

test('dry_run still refuses on an expected_updated mismatch instead of previewing the write', async () => {
  const { result, calls } = await attempt('patchWorkItem', {
    projectId: 'P', workItemId: 'W1', dry_run: true, expected_updated: '2026-01-01T00:00:00Z', requestBody: titleBody,
  }, updatedReader('2026-02-02T10:00:00Z'))
  assertRefused(result, 'Write refused: W1 changed in Polarion since you read it (now 2026-02-02T10:00:00Z). Re-read and re-apply.')
  assert.equal(writesSent(calls).length, 0)
})

// ----- status guard: a direct status write is refused, with the exact message -----

test('workflowAction combined with a body status is refused with the exact message', async () => {
  const { result, calls } = await attempt('patchWorkItem', {
    projectId: 'P', workItemId: 'W1', workflowAction: 'finish', requestBody: { data: { attributes: { status: 'done' } } },
  }, () => ({ data: [{ id: 'open' }, { id: 'done' }] }))
  assertRefused(result, 'Write refused: Status write refused: W1. Send either workflowAction or attributes.status, not both: the body status is not validated against the action. Remove attributes.status; the action sets the target status.')
  assert.equal(writesSent(calls).length, 0)
})

// ----- custom field keys and user references: refusals name the offending value -----

test('an unknown custom field key refuses a Work Item update with the exact message', async () => {
  const { result, calls } = await attempt('patchWorkItem', {
    projectId: 'P', workItemId: 'W1', requestBody: { data: { type: 'workitems', id: 'P/W1', attributes: { bogusCustomField: 'y' } } },
  }, (config) => {
    if (String(config.url).includes('/actions/getFieldsMetadata')) {
      return { data: { attributes: { realCustomField: { label: 'Real Custom Field', type: { kind: 'string' } } } } }
    }
    return { data: {} }
  })
  assert.equal(result.isError, true)
  const text = (result.content[0] as { text: string }).text
  assert.match(text, /^Write refused: Unknown field key\(s\) bogusCustomField/)
  assert.equal(writesSent(calls).length, 0)
})

test('an assignee that does not exist refuses the Work Item write with the exact message', async () => {
  const { result, calls } = await attempt('patchWorkItem', {
    projectId: 'P', workItemId: 'W1', requestBody: { data: { type: 'workitems', id: 'P/W1', attributes: { title: 'x' }, relationships: { assignee: { data: [{ type: 'users', id: 'ghost' }] } } } },
  }, (config) => {
    if (String(config.method).toUpperCase() === 'GET' && String(config.url).includes('/users/')) {
      return Object.assign(new Error('404'), { isAxiosError: true, response: { status: 404, statusText: 'Not Found', headers: {}, data: {} } })
    }
    return { data: {} }
  })
  assertRefused(result, "Write refused: User 'ghost' does not exist. Refusing the write.")
  assert.equal(writesSent(calls).length, 0)
})

// ----- direct status and enum refusals: the exact refusal text, and the non-dry-run/dry-run split -----

const statusReads = (config: AxiosRequestConfig) => {
  const url = String(config.url)
  if (url.includes('getAvailableOptions')) return { data: [{ id: 'open' }, { id: 'done' }] }
  if (url.includes('getWorkflowActions')) return { data: [] }
  return { data: { attributes: { status: 'open' } } }
}

test('a direct status write is refused with the exact message and sends no write', async () => {
  const { result, calls } = await attempt('patchWorkItem', {
    projectId: 'P', workItemId: 'W1', requestBody: { data: { attributes: { status: 'done' } } },
  }, statusReads)
  assertRefused(result, 'Write refused: Status write refused: W1, current status open, requested status done. Workflow actions: []. Direct status writes skip transitions, conditions, functions and cleared fields and are only allowed through the admin override MCP_ALLOW_DIRECT_STATUS_WRITE=true.')
  assert.equal(writesSent(calls).length, 0)
})

test('dry_run turns a direct status refusal into a preview warning instead of an error, and sends no write', async () => {
  const { result, calls } = await attempt('patchWorkItem', {
    projectId: 'P', workItemId: 'W1', dry_run: true, requestBody: { data: { attributes: { status: 'done' } } },
  }, statusReads)
  assert.notEqual(result.isError, true, JSON.stringify(result.content))
  const text = (result.content[0] as { text: string }).text
  assert.ok(text.startsWith('Dry run: no mutating request was sent to Polarion. Preview:\n'), text)
  const preview = JSON.parse(text.slice(text.indexOf('\n') + 1))
  assert.deepEqual(preview.warnings, ['Status write refused: W1, current status open, requested status done. Workflow actions: []. Direct status writes skip transitions, conditions, functions and cleared fields and are only allowed through the admin override MCP_ALLOW_DIRECT_STATUS_WRITE=true.'])
  assert.equal(writesSent(calls).length, 0)
})

test('an enum value outside the allowed options is refused with the exact message and sends no write', async () => {
  const { result, calls } = await attempt('patchWorkItem', {
    projectId: 'P', workItemId: 'W1', requestBody: { data: { attributes: { status: 'bogus' } } },
  }, statusReads)
  assertRefused(result, "Write refused: 'status' value 'bogus' is not a valid option for Work Item P/W1. Valid options: open, done.")
  assert.equal(writesSent(calls).length, 0)
})

test('an enum value that is an allowed option passes the enum guard (negative control for the refusal above)', async () => {
  const { result, calls } = await attempt('patchWorkItem', {
    projectId: 'P', workItemId: 'W1', requestBody: { data: { attributes: { status: 'open' } } },
  }, (config) => {
    const url = String(config.url)
    if (url.includes('getAvailableOptions')) return { data: [{ id: 'open' }, { id: 'done' }] }
    if (url.includes('getWorkflowActions')) return { data: [] }
    return { data: { attributes: { status: 'open' } } }
  })
  // The status is unchanged, so the direct status guard refuses nothing and the write is sent.
  assert.notEqual(result.isError, true, JSON.stringify(result.content))
  assert.equal(writesSent(calls).length, 1)
})

// ----- custom field keys: the refusal names the unknown key and the valid alternatives -----

test('an unknown custom field key refusal lists the valid field ids for the type, with the exact message', async () => {
  const { result, calls } = await attempt('patchWorkItem', {
    projectId: 'P', workItemId: 'W1', requestBody: { data: { type: 'workitems', id: 'P/W1', attributes: { bogusCustomField: 'y' } } },
  }, (config) => {
    if (String(config.url).includes('/actions/getFieldsMetadata')) {
      return { data: { attributes: { realCustomField: { label: 'Real', type: { kind: 'string' } } } } }
    }
    return { data: {} }
  })
  assertRefused(result, "Write refused: Unknown field key(s) bogusCustomField for Work Item '/projects/P/workitems/W1', not defined for this type. Other field ids this type has: realCustomField.")
  assert.equal(writesSent(calls).length, 0)
})

// ----- dry_run preview: credentials that appear in the request are redacted -----

test('dry_run reports the unknown-error fallback in the diff when the before-read throws a non-Error value', async () => {
  const { result, calls } = await attempt('patchWorkItem', {
    projectId: 'P', workItemId: 'W1', dry_run: true, requestBody: titleBody,
  }, (config) => (String(config.method).toUpperCase() === 'GET' && String(config.url).endsWith('/workitems/W1') ? { thrown: 'boom' } : { data: {} }))
  assert.notEqual(result.isError, true, JSON.stringify(result.content))
  const text = (result.content[0] as { text: string }).text
  const preview = JSON.parse(text.slice(text.indexOf('\n') + 1))
  assert.deepEqual(preview.diff, { status: 'unavailable', reason: 'unknown error' })
  assert.equal(writesSent(calls).length, 0)
})

test('dry_run redacts the bearer token wherever it is echoed in the preview', async () => {
  const token = 'test-token'
  const { result, calls } = await attempt('patchWorkItem', {
    projectId: 'P', workItemId: 'W1', dry_run: true, requestBody: { data: { attributes: { title: token } } },
  }, () => ({ data: { attributes: { title: 'old' } } }))
  const text = (result.content[0] as { text: string }).text
  assert.ok(!text.includes(token), 'the bearer token must not appear in the preview')
  assert.ok(text.includes('"title":"[REDACTED]"'), text)
  assert.equal(writesSent(calls).length, 0)
})
