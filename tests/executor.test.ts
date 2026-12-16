import test from "node:test"
import assert from "node:assert/strict"
import { AxiosError } from "axios"
import type { AxiosRequestConfig, AxiosResponse } from "axios"
import type { McpToolDefinition } from "../src/types.js"
import { executeApiTool, sendWithRetry, capToolResponseText, CUSTOM_FIELD_TOOL_SPECS, DEFAULT_MAX_RESPONSE_CHARS, parseMaxResponseChars } from "../src/executor.js"
import { _optionsCache, _fieldKeyCache } from "../src/guards.js"
import { toolDefinitionMap } from "../src/tools.js"
import { requestBearerToken } from "../src/config.js"
import { compileZodSchema } from "../src/utils.js"
import { lenientOutputSchema } from "../src/output-schema.js"

const patchWorkItemDefinition: McpToolDefinition = {
  name: "patchWorkItem",
  description: "Updates the specified Work Item.",
  method: "patch",
  pathTemplate: "/projects/{projectId}/workitems/{workItemId}",
  executionParameters: [{ name: "projectId", in: "path" }, { name: "workItemId", in: "path" }],
  requestBodyContentType: "application/json",
  securityRequirements: [],
  inputSchema: {
    type: "object",
    properties: {
      projectId: { type: "string" },
      workItemId: { type: "string" },
      requestBody: { type: "object" },
    },
    required: ["projectId", "workItemId", "requestBody"],
  },
}

const postWorkItemsDefinition: McpToolDefinition = {
  name: "postWorkItems",
  description: "Creates a list of Work Items.",
  method: "post",
  pathTemplate: "/projects/{projectId}/workitems",
  executionParameters: [{ name: "projectId", in: "path" }],
  requestBodyContentType: "application/json",
  securityRequirements: [],
  inputSchema: {
    type: "object",
    properties: { projectId: { type: "string" }, requestBody: { type: "object" } },
    required: ["projectId", "requestBody"],
  },
}

const patchWorkItemsDefinition: McpToolDefinition = {
  name: "patchWorkItems",
  description: "Updates a list of Work Items.",
  method: "patch",
  pathTemplate: "/projects/{projectId}/workitems",
  executionParameters: [{ name: "projectId", in: "path" }],
  requestBodyContentType: "application/json",
  securityRequirements: [],
  inputSchema: {
    type: "object",
    properties: { projectId: { type: "string" }, requestBody: { type: "object" } },
    required: ["projectId", "requestBody"],
  },
}

const patchAllWorkItemsDefinition: McpToolDefinition = {
  name: "patchAllWorkItems",
  description: "Updates a list of Work Items in the Global context.",
  method: "patch",
  pathTemplate: "/all/workitems",
  executionParameters: [],
  requestBodyContentType: "application/json",
  securityRequirements: [],
  inputSchema: {
    type: "object",
    properties: { requestBody: { type: "object" } },
    required: ["requestBody"],
  },
}

const postDocumentsDefinition: McpToolDefinition = {
  name: "postDocuments",
  description: "Creates a list of Documents.",
  method: "post",
  pathTemplate: "/projects/{projectId}/spaces/{spaceId}/documents",
  executionParameters: [{ name: "projectId", in: "path" }, { name: "spaceId", in: "path" }],
  requestBodyContentType: "application/json",
  securityRequirements: [],
  inputSchema: {
    type: "object",
    properties: { projectId: { type: "string" }, spaceId: { type: "string" }, requestBody: { type: "object" } },
    required: ["projectId", "spaceId", "requestBody"],
  },
}

const patchPlanDefinition: McpToolDefinition = {
  name: "patchPlan",
  description: "Updates the specified Plan.",
  method: "patch",
  pathTemplate: "/projects/{projectId}/plans/{planId}",
  executionParameters: [{ name: "projectId", in: "path" }, { name: "planId", in: "path" }],
  requestBodyContentType: "application/json",
  securityRequirements: [],
  inputSchema: {
    type: "object",
    properties: { projectId: { type: "string" }, planId: { type: "string" }, requestBody: { type: "object" } },
    required: ["projectId", "planId", "requestBody"],
  },
}

const patchDocumentDefinition: McpToolDefinition = {
  name: "patchDocument",
  description: "Updates the specified Document.",
  method: "patch",
  pathTemplate: "/projects/{projectId}/spaces/{spaceId}/documents/{documentName}",
  executionParameters: [{ name: "projectId", in: "path" }, { name: "spaceId", in: "path" }, { name: "documentName", in: "path" }],
  requestBodyContentType: "application/json",
  securityRequirements: [],
  inputSchema: {
    type: "object",
    properties: { projectId: { type: "string" }, spaceId: { type: "string" }, documentName: { type: "string" }, requestBody: { type: "object" } },
    required: ["projectId", "spaceId", "documentName", "requestBody"],
  },
}

const patchTestRecordsDefinition: McpToolDefinition = {
  name: "patchTestRecords",
  description: "Updates a list of Test Records.",
  method: "patch",
  pathTemplate: "/projects/{projectId}/testruns/{testRunId}/testrecords",
  executionParameters: [{ name: "projectId", in: "path" }, { name: "testRunId", in: "path" }],
  requestBodyContentType: "application/json",
  securityRequirements: [],
  inputSchema: {
    type: "object",
    properties: { projectId: { type: "string" }, testRunId: { type: "string" }, requestBody: { type: "object" } },
    required: ["projectId", "testRunId", "requestBody"],
  },
}

function makeAxiosError(status: number): AxiosError {
  const config = { headers: {} } as any
  const response: AxiosResponse = {
    data: {},
    status,
    statusText: String(status),
    headers: {},
    config,
  }
  const error = new AxiosError("request failed", String(status), config, undefined, response)
  return error
}

const emptyDefinition: McpToolDefinition = {
  name: "placeholder",
  description: "placeholder",
  inputSchema: { type: "object", properties: {} },
  method: "get",
  pathTemplate: "/placeholder",
  executionParameters: [],
  securityRequirements: [],
}

test("MCP_MAX_RESPONSE_CHARS defaults to 100000 and accepts only usable integer caps", () => {
  assert.equal(parseMaxResponseChars(undefined), DEFAULT_MAX_RESPONSE_CHARS)
  assert.equal(parseMaxResponseChars("2048"), 2048)
  assert.equal(parseMaxResponseChars("not-a-number"), DEFAULT_MAX_RESPONSE_CHARS)
  assert.equal(parseMaxResponseChars("10"), DEFAULT_MAX_RESPONSE_CHARS)
})

const postWorkItemAttachmentsDefinition: McpToolDefinition = {
  name: "postWorkItemAttachments",
  description: "Creates one or more Work Item Attachments.",
  method: "post",
  pathTemplate: "/projects/{projectId}/workitems/{workItemId}/attachments",
  executionParameters: [{ name: "projectId", in: "path" }, { name: "workItemId", in: "path" }],
  requestBodyContentType: "multipart/form-data",
  securityRequirements: [],
  inputSchema: {
    type: "object",
    properties: {
      projectId: { type: "string" },
      workItemId: { type: "string" },
      requestBody: { type: "string" },
    },
    required: ["projectId", "workItemId", "requestBody"],
  },
}

const importWordDocumentDefinition: McpToolDefinition = {
  name: "importWordDocument",
  description: "Imports a Word document to create a new Polarion Document.",
  method: "post",
  pathTemplate: "/projects/{projectId}/spaces/{spaceId}/documents/actions/importWordDocument",
  executionParameters: [{ name: "projectId", in: "path" }, { name: "spaceId", in: "path" }],
  requestBodyContentType: "multipart/form-data",
  securityRequirements: [],
  inputSchema: {
    type: "object",
    properties: {
      projectId: { type: "string" },
      spaceId: { type: "string" },
      requestBody: { type: "string" },
    },
    required: ["projectId", "spaceId", "requestBody"],
  },
}

const patchWorkItemAttachmentDefinition: McpToolDefinition = {
  name: "patchWorkItemAttachment",
  description: "Updates the specified Work Item Attachment.",
  method: "patch",
  pathTemplate: "/projects/{projectId}/workitems/{workItemId}/attachments/{attachmentId}",
  executionParameters: [{ name: "projectId", in: "path" }, { name: "workItemId", in: "path" }, { name: "attachmentId", in: "path" }],
  requestBodyContentType: "multipart/form-data",
  securityRequirements: [],
  inputSchema: {
    type: "object",
    properties: {
      projectId: { type: "string" },
      workItemId: { type: "string" },
      attachmentId: { type: "string" },
      requestBody: { type: "string" },
    },
    required: ["projectId", "workItemId", "attachmentId", "requestBody"],
  },
}

const updateAvatarDefinition: McpToolDefinition = {
  name: "updateAvatar",
  description: "Updates the specified User Avatar.",
  method: "post",
  pathTemplate: "/users/{userId}/actions/updateAvatar",
  executionParameters: [{ name: "userId", in: "path" }],
  requestBodyContentType: "multipart/form-data",
  securityRequirements: [],
  inputSchema: {
    type: "object",
    properties: {
      userId: { type: "string" },
      requestBody: { type: "string" },
    },
    required: ["userId"],
  },
}

test("executeApiTool returns validation errors before making an API request", async () => {
  const definition: McpToolDefinition = {
    ...emptyDefinition,
    name: "count_tool",
    inputSchema: {
      type: "object",
      properties: {
        count: { type: "number" },
      },
      required: ["count"],
    },
  }

  const result = await executeApiTool("count_tool", definition, { count: "three" }, {})
  const message = result.content[0]
  assert.equal(message.type, "text")
  if (message.type === "text") {
    assert.match(message.text, /Invalid arguments for tool 'count_tool'/)
  }
})

test("a wrong type inside attributes still names the expected type although null is also allowed", async () => {
  const definition: McpToolDefinition = {
    ...emptyDefinition,
    name: "patch_item",
    method: "patch",
    inputSchema: {
      type: "object",
      properties: {
        requestBody: {
          type: "object",
          properties: { data: { type: "object", properties: { attributes: { type: "object", properties: { dueDate: { type: "string" } } } } } },
        },
      },
    },
  }
  const result = await executeApiTool("patch_item", definition, { requestBody: { data: { attributes: { dueDate: 5 } } } }, {})
  const message = result.content[0]
  assert.equal(message.type, "text")
  if (message.type === "text") {
    assert.match(message.text, /requestBody\.data\.attributes\.dueDate/)
    assert.match(message.text, /Invalid input: expected string, received number/)
    assert.doesNotMatch(message.text, /invalid_union/)
  }
})

test("executeApiTool reports unresolved path parameters before any network request", async () => {
  const definition: McpToolDefinition = {
    ...emptyDefinition,
    name: "project_lookup",
    pathTemplate: "/projects/{projectId}",
    executionParameters: [{ name: "projectId", in: "path" }],
  }

  const result = await executeApiTool("project_lookup", definition, {}, {})
  const message = result.content[0]
  assert.equal(message.type, "text")
  if (message.type === "text") {
    assert.match(message.text, /Failed to resolve path parameters/)
  }
})

test('executeApiTool percent-encodes path parameters before dispatch', async () => {
  const definition: McpToolDefinition = {
    ...emptyDefinition,
    name: 'project_lookup',
    method: 'get',
    pathTemplate: '/projects/{projectId}',
    executionParameters: [{ name: 'projectId', in: 'path' }],
    inputSchema: { type: 'object', properties: { projectId: { type: 'string' } }, required: ['projectId'] },
  };
  let requestUrl = '';
  await executeApiTool('project_lookup', definition, { projectId: 'P/1' }, {}, {
    httpClient: async config => { requestUrl = String(config.url); return { data: { data: [] }, status: 200, statusText: 'OK', headers: {}, config: {} as any }; },
    minIntervalMs: 0,
  });
  assert.match(requestUrl, /\/projects\/P%2F1$/);
});

test("sendWithRetry retries once on a 503-then-200 sequence and returns the successful response", async () => {
  let calls = 0
  const httpClient = async (_config: AxiosRequestConfig): Promise<AxiosResponse> => {
    calls++
    if (calls === 1) throw makeAxiosError(503)
    return { data: { ok: true }, status: 200, statusText: "OK", headers: {}, config: {} as any }
  }

  const response = await sendWithRetry({}, { httpClient, minIntervalMs: 0, initialBackoffMs: 10 })
  assert.equal(calls, 2)
  assert.equal(response.status, 200)
})

test("sendWithRetry gives up after maxRetries and rethrows the last error", async () => {
  let calls = 0
  const httpClient = async (_config: AxiosRequestConfig): Promise<AxiosResponse> => {
    calls++
    throw makeAxiosError(503)
  }

  await assert.rejects(() =>
    sendWithRetry({}, { httpClient, minIntervalMs: 0, initialBackoffMs: 10, maxRetries: 2 })
  )
  assert.equal(calls, 3) // initial attempt + 2 retries
})

test("sendWithRetry does not retry on a non-retryable 400 error", async () => {
  let calls = 0
  const httpClient = async (_config: AxiosRequestConfig): Promise<AxiosResponse> => {
    calls++
    throw makeAxiosError(400)
  }

  await assert.rejects(() =>
    sendWithRetry({}, { httpClient, minIntervalMs: 0, initialBackoffMs: 10 })
  )
  assert.equal(calls, 1)
})

test("executeApiTool with dry_run true on a mutating tool returns a preview without calling the network", async () => {
  const definition: McpToolDefinition = {
    ...emptyDefinition,
    name: "create_thing",
    method: "post",
    pathTemplate: "/things",
    inputSchema: {
      type: "object",
      properties: { requestBody: { type: "object" } },
    },
    requestBodyContentType: "application/json",
    securityRequirements: [{ bearerAuth: [] }],
  }
  const securitySchemes = { bearerAuth: { type: "http", scheme: "bearer" } }

  const previous = process.env.BEARER_TOKEN
  process.env.BEARER_TOKEN = "super-secret-token"

  const httpClient = async (): Promise<AxiosResponse> => {
    throw new Error("network should never be called during a dry run")
  }

  try {
    const result = await executeApiTool(
      "create_thing",
      definition,
      { requestBody: { title: "hello" }, dry_run: true },
      securitySchemes,
      { httpClient }
    )
    const message = result.content[0]
    assert.equal(message.type, "text")
    if (message.type === "text") {
      assert.match(message.text, /\/things/)
      assert.match(message.text, /POST/i)
      assert.doesNotMatch(message.text, /super-secret-token/)
    }
    for (const dry_run of ["true", 1]) {
      const compatiblePreview = await executeApiTool("create_thing", definition, { requestBody: { title: "hello" }, dry_run }, securitySchemes, { httpClient })
      assert.equal(compatiblePreview.isError, undefined)
    }
    for (const dry_run of ["yes", 2]) {
      const invalidPreview = await executeApiTool("create_thing", definition, { requestBody: { title: "hello" }, dry_run }, securitySchemes, { httpClient })
      assert.equal(invalidPreview.isError, true)
      assert.match((invalidPreview.content[0] as { text: string }).text, /dry_run must be true or false/)
    }
  } finally {
    if (typeof previous === "undefined") delete process.env.BEARER_TOKEN
    else process.env.BEARER_TOKEN = previous
  }
})

test("executeApiTool ignores dry_run on GET tools and executes the request live", async () => {
  const definition: McpToolDefinition = {
    ...emptyDefinition,
    name: "get_thing",
    method: "get",
    pathTemplate: "/things/1",
  }

  let called = false
  const httpClient = async (): Promise<AxiosResponse> => {
    called = true
    return { data: { ok: true }, status: 200, statusText: "OK", headers: { "content-type": "application/json" }, config: {} as any }
  }

  const result = await executeApiTool("get_thing", definition, { dry_run: true }, {}, { httpClient, minIntervalMs: 0 })
  assert.ok(called, "expected the GET request to actually be executed")
  const message = result.content[0]
  assert.equal(message.type, "text")
  if (message.type === "text") {
    assert.match(message.text, /API Response/)
  }
})

test("executeApiTool renders text/html rich-text fields as Markdown alongside the raw HTML in the response", async () => {
  const definition: McpToolDefinition = { ...emptyDefinition, name: "get_thing", method: "get", pathTemplate: "/things/1" }
  const httpClient = async (): Promise<AxiosResponse> => ({
    data: { data: { type: "workitems", id: "A-1", attributes: { description: { type: "text/html", value: "<p>Hello <strong>world</strong></p>" } } } },
    status: 200,
    statusText: "OK",
    headers: { "content-type": "application/json" },
    config: {} as any,
  })

  const result = await executeApiTool("get_thing", definition, {}, {}, { httpClient, minIntervalMs: 0 })
  const message = result.content[0]
  assert.equal(message.type, "text")
  if (message.type === "text") {
    assert.match(message.text, /"value":"<p>Hello <strong>world<\/strong><\/p>"/, "original HTML value must still be present, byte-identical")
    assert.match(message.text, /"value_markdown":"Hello \*\*world\*\*"/)
  }
})

test("detailed remains the byte-identical default while concise shapes the body and uses list defaults", async () => {
  const body = {
    links: { self: "/items?page=1", next: "/items?page=2" }, meta: { totalCount: 1, trace: "noise" },
    data: [{ type: "workitems", id: "WI-1", links: { self: "/items/WI-1" }, attributes: {
      title: "Example", description: { type: "text/html", value: "<p>Hello</p>", value_markdown: "Hello" },
    } }],
  }
  const definition: McpToolDefinition = {
    ...emptyDefinition, name: "getWorkItems", method: "get", pathTemplate: "/projects/{projectId}/workitems",
    executionParameters: [{ name: "projectId", in: "path" }, { name: "fields", in: "query" }],
    inputSchema: { type: "object", properties: {
      projectId: { type: "string" }, fields: { type: "object", additionalProperties: { type: "string" } },
      response_format: { type: "string", enum: ["concise", "detailed"], default: "detailed" },
    }, required: ["projectId"] },
    outputSchema: { type: "object", properties: {} },
  }
  const requestUrls: string[] = []
  const requestParams: Record<string, unknown>[] = []
  const httpClient = async (config: AxiosRequestConfig): Promise<AxiosResponse> => {
    requestUrls.push(String(config.url))
    requestParams.push((config.params ?? {}) as Record<string, unknown>)
    return { data: body, status: 200, statusText: "OK", headers: { "content-type": "application/json" }, config: config as any }
  }

  const detailed = await executeApiTool("getWorkItems", definition, { projectId: "demo" }, {}, { httpClient, minIntervalMs: 0 })
  assert.equal((detailed.content[0] as { text: string }).text, `API Response (Status: 200):\n${JSON.stringify({
    ...body, data: [{ ...body.data[0], attributes: { title: "Example", description: { type: "text/html", value: "<p>Hello</p>", value_markdown: "Hello" } } }],
  })}`)
  assert.deepEqual(detailed.structuredContent, {
    ...body, data: [{ ...body.data[0], attributes: { title: "Example", description: { type: "text/html", value: "<p>Hello</p>", value_markdown: "Hello" } } }],
  })
  assert.doesNotMatch(requestUrls[0], /fields\[/)

  const concise = await executeApiTool("getWorkItems", definition, { projectId: "demo", response_format: "concise" }, {}, { httpClient, minIntervalMs: 0 })
  const expected = { links: { next: "/items?page=2" }, meta: { totalCount: 1 }, data: [{ type: "workitems", id: "WI-1", attributes: { title: "Example", description: { type: "text/html", value_markdown: "Hello" } } }] }
  assert.equal((concise.content[0] as { text: string }).text, `API Response (Status: 200):\n${JSON.stringify(expected)}`)
  assert.deepEqual(concise.structuredContent, expected)
  assert.deepEqual(requestParams[1], { "fields[workitems]": "id,title,type,status,updated,assignee,priority,severity" })

  await executeApiTool("getWorkItems", definition, { projectId: "demo", response_format: "concise", fields: { workitems: "id,title" } }, {}, { httpClient, minIntervalMs: 0 })
  assert.deepEqual(requestParams[2], { "fields[workitems]": "id,title" })
})

test("executeApiTool treats an HTML page as an error only for JSON-declared tools", async () => {
  const html = "<!doctype html><html><body>Login</body></html>"
  const httpClient = async (): Promise<AxiosResponse> => ({ data: html, status: 200, statusText: "OK", headers: { "content-type": "text/html" }, config: {} as any })
  const jsonTool = { ...emptyDefinition, name: "json_tool", responseContentType: "application/json", outputSchema: { type: "object", properties: {} } }
  const jsonResult = await executeApiTool("json_tool", jsonTool, {}, {}, { httpClient, minIntervalMs: 0 })
  assert.equal(jsonResult.isError, true)

  const htmlTool = { ...emptyDefinition, name: "export_tool", responseContentType: "text/html" }
  const htmlResult = await executeApiTool("export_tool", htmlTool, {}, {}, { httpClient, minIntervalMs: 0 })
  assert.equal(htmlResult.isError, undefined)
  assert.equal((htmlResult.content[0] as { text: string }).text, `API Response (Status: 200):\n${html}`)
})

test("executeApiTool includes structuredContent matching the JSON body when the tool declares an outputSchema (MCP spec requirement)", async () => {
  const definition: McpToolDefinition = {
    ...emptyDefinition,
    name: "get_thing",
    method: "get",
    pathTemplate: "/things/1",
    outputSchema: { type: "object", properties: { data: { type: "object" } } },
  }
  const body = { data: { type: "things", id: "1", attributes: { name: "Example" } } }
  const httpClient = async (): Promise<AxiosResponse> => ({
    data: body,
    status: 200,
    statusText: "OK",
    headers: { "content-type": "application/json" },
    config: {} as any,
  })

  const result = await executeApiTool("get_thing", definition, {}, {}, { httpClient, minIntervalMs: 0 })
  assert.deepEqual(result.structuredContent, body)
})

test("executeApiTool compacts JSON text and caps it while preserving schema-valid structuredContent", async () => {
  const definition: McpToolDefinition = {
    ...emptyDefinition, name: "get_thing", method: "get", pathTemplate: "/things/1",
    inputSchema: { type: "object", properties: { fields: { type: "string" }, "page[size]": { type: "number" }, response_format: { type: "string", enum: ["concise", "detailed"] } } },
    outputSchema: { type: "object", properties: { data: { type: "object", additionalProperties: true } } },
  }
  const body = { data: { description: "x".repeat(211_000) } }
  const httpClient = async (): Promise<AxiosResponse> => ({ data: body, status: 200, statusText: "OK", headers: { "content-type": "application/json" }, config: {} as any })
  const result = await executeApiTool("get_thing", definition, { response_format: "concise" }, {}, { httpClient, minIntervalMs: 0 }, 1_000)
  const message = result.content[0]
  assert.equal(message.type, "text")
  if (message.type === "text") {
    assert.ok(message.text.length <= 1_000)
    const envelope = JSON.parse(message.text) as { truncated: boolean; totalChars: number; preview: string; hint: string }
    assert.equal(envelope.truncated, true)
    assert.ok(envelope.totalChars > 1_000)
    assert.match(envelope.hint, /fields.*page_size_|page_size_.*fields/i)
    assert.doesNotMatch(message.text, /\n\s+"data"/)
  }
  assert.deepEqual(result.structuredContent, body)
  assert.deepEqual(compileZodSchema(lenientOutputSchema(definition.outputSchema) as Record<string, unknown>).parse(result.structuredContent), body)
})

test("executeApiTool truncation stays valid JSON, respects code points, and gives only applicable advice", async () => {
  const definition: McpToolDefinition = { ...emptyDefinition, name: "get_thing", method: "get", pathTemplate: "/things/1" }
  const body = { message: "😀".repeat(2_000) }
  const httpClient = async (): Promise<AxiosResponse> => ({ data: body, status: 200, statusText: "OK", headers: { "content-type": "application/json" }, config: {} as any })
  const result = await executeApiTool("get_thing", definition, {}, {}, { httpClient, minIntervalMs: 0 }, 1_000)
  const text = (result.content[0] as { text: string }).text
  const envelope = JSON.parse(text) as { truncated: boolean; preview: string; hint: string }
  assert.equal(envelope.truncated, true)
  assert.equal(/[\uD800-\uDBFF]$/.test(envelope.preview), false)
  assert.match(envelope.hint, /narrow the query/i)
  assert.doesNotMatch(envelope.hint, /fields|page_size_/)
})

test("executeApiTool leaves under-cap JSON response text unchanged except for compact formatting", async () => {
  const definition: McpToolDefinition = { ...emptyDefinition, name: "get_thing", method: "get", pathTemplate: "/things/1" }
  const body = { data: { id: "1", name: "Example" } }
  const httpClient = async (): Promise<AxiosResponse> => ({ data: body, status: 200, statusText: "OK", headers: { "content-type": "application/json" }, config: {} as any })
  const result = await executeApiTool("get_thing", definition, {}, {}, { httpClient, minIntervalMs: 0 }, 1_000)
  assert.equal((result.content[0] as any).text, `API Response (Status: 200):\n${JSON.stringify(body)}`)
})

test("executeApiTool omits structuredContent when the tool has no outputSchema, even for a JSON response", async () => {
  const definition: McpToolDefinition = { ...emptyDefinition, name: "get_thing", method: "get", pathTemplate: "/things/1" }
  const httpClient = async (): Promise<AxiosResponse> => ({
    data: { data: { type: "things", id: "1" } },
    status: 200,
    statusText: "OK",
    headers: { "content-type": "application/json" },
    config: {} as any,
  })

  const result = await executeApiTool("get_thing", definition, {}, {}, { httpClient, minIntervalMs: 0 })
  assert.equal(result.structuredContent, undefined)
})

test("executeApiTool answers an empty/204 success with empty structuredContent when the tool declares an outputSchema (a write that worked is not an error)", async () => {
  const definition: McpToolDefinition = {
    ...emptyDefinition,
    name: "get_thing",
    method: "get",
    pathTemplate: "/things/1",
    outputSchema: { type: "object", properties: {} },
  }
  const httpClient = async (): Promise<AxiosResponse> => ({
    data: undefined,
    status: 204,
    statusText: "No Content",
    headers: {},
    config: {} as any,
  })

  const result = await executeApiTool("get_thing", definition, {}, {}, { httpClient, minIntervalMs: 0 })
  assert.notEqual(result.isError, true)
  assert.deepEqual(result.structuredContent, {})
})

test("executeApiTool marks a Zod argument-validation failure as isError (MCP spec: structuredContent's MUST is scoped to non-error results)", async () => {
  const definition: McpToolDefinition = {
    ...emptyDefinition,
    name: "get_thing",
    method: "get",
    pathTemplate: "/things/{id}",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
    executionParameters: [{ name: "id", in: "path" }],
    outputSchema: { type: "object", properties: {} },
  }

  const result = await executeApiTool("get_thing", definition, {}, {})
  assert.equal(result.isError, true)
  assert.equal(result.structuredContent, undefined)
})

test("executeApiTool marks a pre-write guard refusal as isError", async () => {
  _optionsCache.clear()
  const definition: McpToolDefinition = { ...patchWorkItemDefinition, outputSchema: { type: "object", properties: {} } }
  // getAvailableOptions lookup errors -> the enum guard fails closed (refuses the write).
  const httpClient = async (config: AxiosRequestConfig): Promise<AxiosResponse> => {
    if (String(config.method).toLowerCase() === "get") throw new Error("Polarion unreachable")
    throw new Error("the actual write should never be reached when the guard's lookup fails")
  }

  const result = await executeApiTool(
    "patchWorkItem",
    definition,
    { projectId: "DEMO", workItemId: "DEMO-1", requestBody: { data: { type: "workitems", id: "DEMO/DEMO-1", attributes: { severity: "critical" } } } },
    {},
    { httpClient, minIntervalMs: 0, postMutationDelayMs: 0 },
  )
  assert.equal(result.isError, true)
  assert.match((result.content[0] as { type: "text", text: string }).text, /Write refused/)
})

test("executeApiTool returns a dry_run preview as structuredContent when the tool declares an outputSchema, and never as an error", async () => {
  const baseDefinition: McpToolDefinition = {
    ...emptyDefinition,
    name: "create_thing",
    method: "post",
    pathTemplate: "/things",
    inputSchema: { type: "object", properties: { requestBody: { type: "object" } } },
    requestBodyContentType: "application/json",
  }
  const httpClient = async (): Promise<AxiosResponse> => {
    throw new Error("network should never be called during a dry run")
  }

  const withSchema = await executeApiTool(
    "create_thing",
    { ...baseDefinition, outputSchema: { type: "object", properties: {} } },
    { requestBody: {}, dry_run: true },
    {},
    { httpClient, minIntervalMs: 0 },
  )
  assert.equal(withSchema.isError, undefined)
  assert.equal((withSchema.structuredContent as any).dry_run, true)
  assert.equal((withSchema.structuredContent as any).preview.method, "POST")

  const withoutSchema = await executeApiTool(
    "create_thing",
    baseDefinition,
    { requestBody: {}, dry_run: true },
    {},
    { httpClient, minIntervalMs: 0 },
  )
  assert.equal(withoutSchema.isError, undefined)
  assert.equal(withoutSchema.structuredContent, undefined)
})

test("executeApiTool refuses a patchWorkItem write with an invalid enum value, never sending the PATCH", async () => {
  _optionsCache.clear()
  let patchCalled = false
  const httpClient = async (config: AxiosRequestConfig): Promise<AxiosResponse> => {
    if (String(config.method).toLowerCase() === "get") {
      return { data: { data: [{ id: "open" }, { id: "closed" }] }, status: 200, statusText: "OK", headers: {}, config: {} as any }
    }
    patchCalled = true
    throw new Error("the actual write should never be reached when the guard refuses")
  }

  const result = await executeApiTool(
    "patchWorkItem",
    patchWorkItemDefinition,
    { projectId: "DEMO", workItemId: "DEMO-1", requestBody: { data: { type: "workitems", id: "DEMO/DEMO-1", attributes: { status: "bogus" } } } },
    {},
    { httpClient, minIntervalMs: 0, postMutationDelayMs: 0 }
  )

  assert.ok(!patchCalled, "PATCH must not be sent once the guard refuses the write")
  const message = result.content[0]
  assert.equal(message.type, "text")
  if (message.type === "text") {
    assert.match(message.text, /Write refused/)
    assert.match(message.text, /'status' value 'bogus'/)
    assert.match(message.text, /open/)
  }
})

test("executeApiTool sends a patchWorkItem write once the guard confirms a valid enum value", async () => {
  _optionsCache.clear()
  let patchCalled = false
  const httpClient = async (config: AxiosRequestConfig): Promise<AxiosResponse> => {
    if (String(config.method).toLowerCase() === "get") {
      return { data: { data: [{ id: "open" }, { id: "closed" }] }, status: 200, statusText: "OK", headers: {}, config: {} as any }
    }
    patchCalled = true
    return { data: {}, status: 204, statusText: "No Content", headers: {}, config: {} as any }
  }

  const result = await executeApiTool(
    "patchWorkItem",
    patchWorkItemDefinition,
    { projectId: "DEMO", workItemId: "DEMO-2", requestBody: { data: { type: "workitems", id: "DEMO/DEMO-2", attributes: { status: "closed" } } } },
    {},
    { httpClient, minIntervalMs: 0, postMutationDelayMs: 0 },
    undefined,
    undefined,
    true,
    { allowDirectStatusWrite: true } // this test covers the enum guard, not the status transition guard
  )

  assert.ok(patchCalled, "PATCH should be sent once the guard confirms the value is valid")
  const message = result.content[0]
  assert.equal(message.type, "text")
  if (message.type === "text") assert.match(message.text, /API Response/)
})

test("executeApiTool preserves a Work Item custom field through validation (GH feedback: custom fields never reach Polarion)", async () => {
  _optionsCache.clear()
  _fieldKeyCache.clear()
  // Mirrors the real generated patchWorkItem schema in src/tools.ts, where
  // `attributes` only lists the OOTB fields (title/status/severity/...) --
  // Polarion custom fields are additional, undeclared keys on the same
  // object. Before the getZodSchemaFromJsonSchema passthrough fix, Zod's
  // default "strip unknown keys" behavior silently dropped them here.
  const patchWorkItemWithRestrictiveAttributesSchema: McpToolDefinition = {
    ...patchWorkItemDefinition,
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        workItemId: { type: "string" },
        requestBody: {
          type: "object",
          properties: {
            data: {
              type: "object",
              properties: {
                type: { type: "string" },
                id: { type: "string" },
                attributes: {
                  type: "object",
                  properties: { title: { type: "string" }, status: { type: "string" } },
                },
              },
            },
          },
        },
      },
      required: ["projectId", "workItemId", "requestBody"],
    },
  }

  let sentBody: any
  const httpClient = async (config: AxiosRequestConfig): Promise<AxiosResponse> => {
    // The update-mode custom-field-key guard issues an instance-scoped
    // getFieldsMetadata GET before the real PATCH -- must resolve
    // myCustomField as a real field or the guard refuses the write and
    // the PATCH below is never reached.
    if (String(config.url).includes("/actions/getFieldsMetadata")) {
      return {
        data: { data: { attributes: { title: { label: "Title" }, myCustomField: { label: "My Custom Field", type: { kind: "string" } } } } },
        status: 200, statusText: "OK", headers: {}, config: {} as any,
      }
    }
    if (String(config.method).toLowerCase() === 'patch') sentBody = config.data
    return { data: {}, status: 204, statusText: "No Content", headers: {}, config: {} as any }
  }

  await executeApiTool(
    "patchWorkItem",
    patchWorkItemWithRestrictiveAttributesSchema,
    {
      projectId: "DEMO",
      workItemId: "DEMO-4",
      requestBody: {
        data: { type: "workitems", id: "DEMO/DEMO-4", attributes: { title: "Doc update", myCustomField: "released" } },
      },
    },
    {},
    { httpClient, minIntervalMs: 0, postMutationDelayMs: 0 }
  )

  assert.equal(sentBody.data.attributes.title, "Doc update", "the OOTB field still goes through")
  assert.equal(sentBody.data.attributes.myCustomField, "released", "the custom field must reach the actual PATCH body")
})

test("executeApiTool fails closed (refuses the write) when the guard's own lookup errors", async () => {
  _optionsCache.clear()
  let patchCalled = false
  const httpClient = async (config: AxiosRequestConfig): Promise<AxiosResponse> => {
    if (String(config.method).toLowerCase() === "get") throw new Error("Polarion unreachable")
    patchCalled = true
    throw new Error("the actual write should never be reached when the guard's lookup fails")
  }

  const result = await executeApiTool(
    "patchWorkItem",
    patchWorkItemDefinition,
    { projectId: "DEMO", workItemId: "DEMO-3", requestBody: { data: { type: "workitems", id: "DEMO/DEMO-3", attributes: { severity: "critical" } } } },
    {},
    { httpClient, minIntervalMs: 0, postMutationDelayMs: 0 }
  )

  assert.ok(!patchCalled)
  const message = result.content[0]
  assert.equal(message.type, "text")
  if (message.type === "text") {
    assert.match(message.text, /Write refused/)
    assert.match(message.text, /Polarion unreachable/)
  }
})

test("executeApiTool skips the guard entirely for a patchWorkItem write with no enum fields", async () => {
  _optionsCache.clear()
  let getCalled = false
  let patchCalled = false
  const httpClient = async (config: AxiosRequestConfig): Promise<AxiosResponse> => {
    if (String(config.method).toLowerCase() === "get") {
      getCalled = true
      return { data: { data: [] }, status: 200, statusText: "OK", headers: {}, config: {} as any }
    }
    patchCalled = true
    return { data: {}, status: 204, statusText: "No Content", headers: {}, config: {} as any }
  }

  await executeApiTool(
    "patchWorkItem",
    patchWorkItemDefinition,
    { projectId: "DEMO", workItemId: "DEMO-4", requestBody: { data: { type: "workitems", id: "DEMO/DEMO-4", attributes: { title: "Renamed" } } } },
    {},
    { httpClient, minIntervalMs: 0, postMutationDelayMs: 0 }
  )

  assert.ok(getCalled, "verification reads the written item")
  assert.ok(patchCalled)
})

test("executeApiTool refuses a postWorkItems bulk create when one new item has an invalid enum value", async () => {
  _optionsCache.clear()
  let postCalled = false
  const httpClient = async (config: AxiosRequestConfig): Promise<AxiosResponse> => {
    if (String(config.method).toLowerCase() === "get") {
      assert.equal((config.params as any)?.type, "defect", "should resolve options by the new item's type, not an existing instance")
      return { data: { data: [{ id: "new" }, { id: "open" }] }, status: 200, statusText: "OK", headers: {}, config: {} as any }
    }
    postCalled = true
    throw new Error("the actual create must never be reached when the guard refuses")
  }

  const result = await executeApiTool(
    "postWorkItems",
    postWorkItemsDefinition,
    {
      projectId: "DEMO",
      requestBody: {
        data: [
          { type: "workitems", attributes: { type: "defect", title: "One", status: "new" } },
          { type: "workitems", attributes: { type: "defect", title: "Two", status: "bogus" } },
        ],
      },
    },
    {},
    { httpClient, minIntervalMs: 0, postMutationDelayMs: 0 }
  )

  assert.ok(!postCalled)
  const message = result.content[0]
  assert.equal(message.type, "text")
  if (message.type === "text") {
    assert.match(message.text, /Write refused/)
    assert.match(message.text, /'status' value 'bogus'/)
    assert.match(message.text, /new 'defect' Work Item in DEMO/)
  }
})

test("executeApiTool sends a postWorkItems bulk create once all new items validate", async () => {
  _optionsCache.clear()
  let postCalled = false
  const httpClient = async (config: AxiosRequestConfig): Promise<AxiosResponse> => {
    if (String(config.method).toLowerCase() === "get") {
      return { data: { data: [{ id: "new" }] }, status: 200, statusText: "OK", headers: {}, config: {} as any }
    }
    postCalled = true
    return { data: {}, status: 201, statusText: "Created", headers: {}, config: {} as any }
  }

  await executeApiTool(
    "postWorkItems",
    postWorkItemsDefinition,
    { projectId: "DEMO", requestBody: { data: [{ type: "workitems", attributes: { type: "defect", status: "new" } }] } },
    {},
    { httpClient, minIntervalMs: 0, postMutationDelayMs: 0 }
  )

  assert.ok(postCalled)
})

test("executeApiTool refuses a postWorkItems create with an unknown custom field key", async () => {
  _optionsCache.clear()
  _fieldKeyCache.clear()
  let postCalled = false
  const httpClient = async (config: AxiosRequestConfig): Promise<AxiosResponse> => {
    const url = String(config.url)
    if (url.includes("/actions/getFieldsMetadata")) {
      assert.equal((config.params as any)?.targetType, "task")
      // Real shape (confirmed live against a stock Polarion 2606 instance):
      // {data: {attributes: {fieldId: {...}}}}, not a JSON:API {data:[{id}]} list.
      return { data: { data: { attributes: { realCustomField: { label: "Real Custom Field", type: { kind: "string" } } } } }, status: 200, statusText: "OK", headers: {}, config: {} as any }
    }
    postCalled = true
    throw new Error("create must never be reached once the field-key guard refuses")
  }

  const result = await executeApiTool(
    "postWorkItems",
    postWorkItemsDefinition,
    { projectId: "DEMO", requestBody: { data: [{ type: "workitems", attributes: { type: "task", title: "x", bogusCustomField: "y" } }] } },
    {},
    { httpClient, minIntervalMs: 0, postMutationDelayMs: 0 }
  )

  assert.ok(!postCalled)
  const message = result.content[0]
  assert.equal(message.type, "text")
  if (message.type === "text") {
    assert.match(message.text, /Write refused/)
    assert.match(message.text, /Unknown field key\(s\) bogusCustomField/)
  }
})

test("executeApiTool refuses a patchWorkItem UPDATE with an unknown custom field key, via the instance-scoped lookup -- this session's new coverage (previously updates were never checked at all)", async () => {
  _optionsCache.clear()
  _fieldKeyCache.clear()
  let patchCalled = false
  const httpClient = async (config: AxiosRequestConfig): Promise<AxiosResponse> => {
    const url = String(config.url)
    if (url.includes("/actions/getFieldsMetadata")) {
      assert.equal(url, "https://polarion.example.com/polarion/rest/v1/projects/DEMO/workitems/DEMO-1/actions/getFieldsMetadata")
      assert.equal(config.params, undefined, "instance-scoped lookup takes no resourceType/targetType params")
      return { data: { data: { attributes: { realCustomField: { label: "Real Custom Field", type: { kind: "string" } } } } }, status: 200, statusText: "OK", headers: {}, config: {} as any }
    }
    patchCalled = true
    throw new Error("patch must never be reached once the field-key guard refuses")
  }

  const result = await executeApiTool(
    "patchWorkItem",
    patchWorkItemDefinition,
    { projectId: "DEMO", workItemId: "DEMO-1", requestBody: { data: { type: "workitems", id: "DEMO/DEMO-1", attributes: { bogusCustomField: "y" } } } },
    {},
    { httpClient, minIntervalMs: 0, postMutationDelayMs: 0 }
  )

  assert.ok(!patchCalled)
  const message = result.content[0]
  assert.equal(message.type, "text")
  if (message.type === "text") {
    assert.match(message.text, /Write refused/)
    assert.match(message.text, /Unknown field key\(s\) bogusCustomField/)
  }
})

test("executeApiTool refuses a custom enumeration label", async () => {
  _optionsCache.clear(); _fieldKeyCache.clear()
  const httpClient = async (config: AxiosRequestConfig): Promise<AxiosResponse> => {
    const url = String(config.url)
    if (url.includes("getFieldsMetadata")) return { data: { data: { attributes: { asil: { type: { kind: "enumeration" } } } } }, status: 200, statusText: "OK", headers: {}, config: {} as any }
    if (url.includes("getAvailableOptions")) return { data: { data: [{ id: "asil_d", name: "ASIL D" }] }, status: 200, statusText: "OK", headers: {}, config: {} as any }
    throw new Error("PATCH must not be called")
  }
  const result = await executeApiTool("patchWorkItem", patchWorkItemDefinition, { projectId: "DEMO", workItemId: "DEMO-1", requestBody: { data: { type: "workitems", id: "DEMO/DEMO-1", attributes: { asil: "ASIL D" } } } }, {}, { httpClient, minIntervalMs: 0, postMutationDelayMs: 0 })
  const message = result.content[0]
  assert.equal(message.type, "text")
  if (message.type === "text") assert.match(message.text, /Write refused.*label of option 'asil_d'/s)
})

test("executeApiTool accepts a postDocuments create with a real registered custom field, refuses a bogus one -- new resource-type coverage (Document, typed)", async () => {
  _optionsCache.clear()
  _fieldKeyCache.clear()
  const httpClientAccept = async (config: AxiosRequestConfig): Promise<AxiosResponse> => {
    const url = String(config.url)
    if (url.includes("/actions/getFieldsMetadata")) {
      assert.equal((config.params as any)?.resourceType, "documents")
      assert.equal((config.params as any)?.targetType, "generic")
      return { data: { data: { attributes: { docCustomField: { label: "Doc Custom Field", type: { kind: "string" } } } } }, status: 200, statusText: "OK", headers: {}, config: {} as any }
    }
    return { data: {}, status: 201, statusText: "Created", headers: {}, config: {} as any }
  }
  const acceptResult = await executeApiTool(
    "postDocuments",
    postDocumentsDefinition,
    { projectId: "DEMO", spaceId: "_default", requestBody: { data: [{ type: "documents", attributes: { type: "generic", title: "x", docCustomField: "y" } }] } },
    {},
    { httpClient: httpClientAccept, minIntervalMs: 0, postMutationDelayMs: 0 }
  )
  const acceptMessage = acceptResult.content[0]
  assert.equal(acceptMessage.type, "text")
  if (acceptMessage.type === "text") assert.match(acceptMessage.text, /API Response \(Status: 201\)/)

  // The field-key cache, not the options cache: otherwise the refusal below
  // came from the first half's cached entry and this mock was never called.
  _fieldKeyCache.clear()
  let metadataCalled = false
  let postCalled = false
  const httpClientRefuse = async (config: AxiosRequestConfig): Promise<AxiosResponse> => {
    const url = String(config.url)
    if (url.includes("/actions/getFieldsMetadata")) {
      metadataCalled = true
      return { data: { data: { attributes: { otherField: {} } } }, status: 200, statusText: "OK", headers: {}, config: {} as any }
    }
    postCalled = true
    throw new Error("create must never be reached once the field-key guard refuses")
  }
  const refuseResult = await executeApiTool(
    "postDocuments",
    postDocumentsDefinition,
    { projectId: "DEMO", spaceId: "_default", requestBody: { data: [{ type: "documents", attributes: { type: "generic", title: "x", bogusDocField: "y" } }] } },
    {},
    { httpClient: httpClientRefuse, minIntervalMs: 0, postMutationDelayMs: 0 }
  )
  assert.ok(metadataCalled, "the refusal must come from a fresh lookup")
  assert.ok(!postCalled)
  const refuseMessage = refuseResult.content[0]
  assert.equal(refuseMessage.type, "text")
  if (refuseMessage.type === "text") {
    assert.match(refuseMessage.text, /Write refused/)
    assert.match(refuseMessage.text, /Unknown field key\(s\) bogusDocField/)
  }
})

test("executeApiTool accepts a patchPlan UPDATE with a real registered custom field -- new resource-type coverage (Plan, typeless)", async () => {
  _optionsCache.clear()
  _fieldKeyCache.clear()
  const httpClient = async (config: AxiosRequestConfig): Promise<AxiosResponse> => {
    const url = String(config.url)
    if (url.includes("/actions/getFieldsMetadata")) {
      assert.equal(url, "https://polarion.example.com/polarion/rest/v1/projects/DEMO/plans/MyPlan/actions/getFieldsMetadata")
      return { data: { data: { attributes: { planCustomField: { label: "Plan Custom Field", type: { kind: "string" } } } } }, status: 200, statusText: "OK", headers: {}, config: {} as any }
    }
    return { data: {}, status: 204, statusText: "No Content", headers: {}, config: {} as any }
  }
  const result = await executeApiTool(
    "patchPlan",
    patchPlanDefinition,
    { projectId: "DEMO", planId: "MyPlan", requestBody: { data: { type: "plans", attributes: { name: "x", planCustomField: "y" } } } },
    {},
    { httpClient, minIntervalMs: 0, postMutationDelayMs: 0 }
  )
  const message = result.content[0]
  assert.equal(message.type, "text")
  if (message.type === "text") assert.match(message.text, /API Response \(Status: 204\)/)
})

test("executeApiTool refuses a patchWorkItems BULK update when one item has an unknown custom field key, resolving each item's own instance-scoped lookup from its composite id", async () => {
  _optionsCache.clear()
  _fieldKeyCache.clear()
  let patchCalled = false
  const httpClient = async (config: AxiosRequestConfig): Promise<AxiosResponse> => {
    const url = String(config.url)
    if (url.includes("/actions/getFieldsMetadata")) {
      if (url.includes("/workitems/DEMO-1/")) {
        return { data: { data: { attributes: { realField: { label: "Real Field", type: { kind: "string" } } } } }, status: 200, statusText: "OK", headers: {}, config: {} as any }
      }
      if (url.includes("/workitems/DEMO-2/")) {
        return { data: { data: { attributes: { someOtherField: { label: "Some Other Field", type: { kind: "string" } } } } }, status: 200, statusText: "OK", headers: {}, config: {} as any }
      }
      throw new Error(`unexpected getFieldsMetadata lookup: ${url}`)
    }
    patchCalled = true
    throw new Error("bulk patch must never be reached once the field-key guard refuses")
  }

  const result = await executeApiTool(
    "patchWorkItems",
    patchWorkItemsDefinition,
    {
      projectId: "DEMO",
      requestBody: {
        data: [
          { type: "workitems", id: "DEMO/DEMO-1", attributes: { realField: "ok" } },
          { type: "workitems", id: "DEMO/DEMO-2", attributes: { bogusField: "y" } },
        ],
      },
    },
    {},
    { httpClient, minIntervalMs: 0, postMutationDelayMs: 0 }
  )

  assert.ok(!patchCalled)
  const message = result.content[0]
  assert.equal(message.type, "text")
  if (message.type === "text") {
    assert.match(message.text, /Write refused/)
    assert.match(message.text, /Unknown field key\(s\) bogusField/)
    assert.match(message.text, /DEMO\/DEMO-2/)
  }
})

test("executeApiTool refuses a patchWorkItems BULK update item whose composite id can't be resolved at all, rather than silently skipping validation for it", async () => {
  // Regression for a review finding: a bare id with no fallback projectId
  // (patchAllWorkItems has none in its own path) used to be silently
  // skipped by the custom-field-key guard, even though it still got full
  // enum + user-reference validation -- an inconsistency between guards on
  // the exact same item. Now it must refuse instead.
  _optionsCache.clear()
  _fieldKeyCache.clear()
  let patchCalled = false
  const httpClient = async (config: AxiosRequestConfig): Promise<AxiosResponse> => {
    if (String(config.url).includes("/actions/getFieldsMetadata")) {
      throw new Error("must never look up field metadata for an unresolvable id -- it should fail closed before any network call")
    }
    patchCalled = true
    throw new Error("bulk patch must never be reached once the field-key guard refuses")
  }

  const result = await executeApiTool(
    "patchAllWorkItems",
    patchAllWorkItemsDefinition,
    { requestBody: { data: [{ type: "workitems", id: "no-slash-and-no-fallback-projectid", attributes: { someCustomField: "y" } }] } },
    {},
    { httpClient, minIntervalMs: 0, postMutationDelayMs: 0 }
  )

  assert.ok(!patchCalled)
  const message = result.content[0]
  assert.equal(message.type, "text")
  if (message.type === "text") {
    assert.match(message.text, /Write refused/)
    assert.match(message.text, /Cannot resolve/)
  }
})

test("executeApiTool accepts a patchWorkItems BULK update item with a bare id (no slash), falling back to the tool's own projectId -- same fallback the enum guard already uses", async () => {
  _optionsCache.clear()
  _fieldKeyCache.clear()
  const httpClient = async (config: AxiosRequestConfig): Promise<AxiosResponse> => {
    const url = String(config.url)
    if (url.includes("/actions/getFieldsMetadata")) {
      assert.equal(url, "https://polarion.example.com/polarion/rest/v1/projects/DEMO/workitems/DEMO-1/actions/getFieldsMetadata")
      return { data: { data: { attributes: { realField: { label: "Real Field", type: { kind: "string" } } } } }, status: 200, statusText: "OK", headers: {}, config: {} as any }
    }
    return { data: {}, status: 204, statusText: "No Content", headers: {}, config: {} as any }
  }

  const result = await executeApiTool(
    "patchWorkItems",
    patchWorkItemsDefinition,
    { projectId: "DEMO", requestBody: { data: [{ type: "workitems", id: "DEMO-1", attributes: { realField: "ok" } }] } },
    {},
    { httpClient, minIntervalMs: 0, postMutationDelayMs: 0 }
  )

  const message = result.content[0]
  assert.equal(message.type, "text")
  if (message.type === "text") assert.match(message.text, /API Response \(Status: 204\)/)
})

test("executeApiTool accepts a patchDocument UPDATE with a real registered custom field -- new resource-type coverage (Document update, 3-segment instance path)", async () => {
  _optionsCache.clear()
  _fieldKeyCache.clear()
  const httpClient = async (config: AxiosRequestConfig): Promise<AxiosResponse> => {
    const url = String(config.url)
    if (url.includes("/actions/getFieldsMetadata")) {
      assert.equal(url, "https://polarion.example.com/polarion/rest/v1/projects/DEMO/spaces/_default/documents/MyDoc/actions/getFieldsMetadata")
      return { data: { data: { attributes: { docCustomField: { label: "Doc Custom Field", type: { kind: "string" } } } } }, status: 200, statusText: "OK", headers: {}, config: {} as any }
    }
    return { data: {}, status: 204, statusText: "No Content", headers: {}, config: {} as any }
  }
  const result = await executeApiTool(
    "patchDocument",
    patchDocumentDefinition,
    { projectId: "DEMO", spaceId: "_default", documentName: "MyDoc", requestBody: { data: { type: "documents", attributes: { title: "x", docCustomField: "y" } } } },
    {},
    { httpClient, minIntervalMs: 0, postMutationDelayMs: 0 }
  )
  const message = result.content[0]
  assert.equal(message.type, "text")
  if (message.type === "text") assert.match(message.text, /API Response \(Status: 204\)/)
})

test("executeApiTool refuses a patchTestRecords BULK update with an unknown custom field key, resolving the 5-segment composite id (project/testRun/testCaseProject/testCase/iteration) -- the single most error-prone table entry", async () => {
  _optionsCache.clear()
  _fieldKeyCache.clear()
  let patchCalled = false
  const httpClient = async (config: AxiosRequestConfig): Promise<AxiosResponse> => {
    const url = String(config.url)
    if (url.includes("/actions/getFieldsMetadata")) {
      assert.equal(url, "https://polarion.example.com/polarion/rest/v1/projects/A/testruns/B/testrecords/C/D/0/actions/getFieldsMetadata")
      return { data: { data: { attributes: { comment: { label: "Comment" } } } }, status: 200, statusText: "OK", headers: {}, config: {} as any }
    }
    patchCalled = true
    throw new Error("bulk patch must never be reached once the field-key guard refuses")
  }

  const result = await executeApiTool(
    "patchTestRecords",
    patchTestRecordsDefinition,
    {
      projectId: "A",
      testRunId: "B",
      requestBody: { data: [{ type: "testrecords", id: "A/B/C/D/0", attributes: { bogusTestRecordField: "y" } }] },
    },
    {},
    { httpClient, minIntervalMs: 0, postMutationDelayMs: 0 }
  )

  assert.ok(!patchCalled)
  const message = result.content[0]
  assert.equal(message.type, "text")
  if (message.type === "text") {
    assert.match(message.text, /Write refused/)
    assert.match(message.text, /Unknown field key\(s\) bogusTestRecordField/)
  }
})

test("CUSTOM_FIELD_TOOL_SPECS: every entry resolves to a real generated tool with a matching method and pathTemplate -- guards against src/tools.ts regeneration silently disabling custom-field-key protection for a tool", () => {
  for (const spec of CUSTOM_FIELD_TOOL_SPECS) {
    const matches = [...toolDefinitionMap.values()].filter(
      (def) => def.method.toLowerCase() === spec.method && def.pathTemplate === spec.pathTemplate
    )
    assert.equal(
      matches.length,
      1,
      `expected exactly one generated tool for ${spec.method.toUpperCase()} ${spec.pathTemplate} (resourceType=${spec.resourceType}, mode=${spec.mode}), found ${matches.length}`
    )
  }
})

test("executeApiTool refuses a postWorkItems create when the assignee does not exist", async () => {
  _optionsCache.clear()
  let postCalled = false
  const httpClient = async (config: AxiosRequestConfig): Promise<AxiosResponse> => {
    const url = String(config.url)
    if (url.includes("/users/")) {
      const cfg = { headers: {} } as any
      throw new AxiosError("Not Found", "404", cfg, undefined, { data: {}, status: 404, statusText: "Not Found", headers: {}, config: cfg })
    }
    postCalled = true
    throw new Error("create must never be reached once the user-reference guard refuses")
  }

  const result = await executeApiTool(
    "postWorkItems",
    postWorkItemsDefinition,
    {
      projectId: "DEMO",
      requestBody: {
        data: [
          {
            type: "workitems",
            attributes: { type: "task", title: "x" },
            relationships: { assignee: { data: [{ type: "users", id: "ghost" }] } },
          },
        ],
      },
    },
    {},
    { httpClient, minIntervalMs: 0, postMutationDelayMs: 0 }
  )

  assert.ok(!postCalled)
  const message = result.content[0]
  assert.equal(message.type, "text")
  if (message.type === "text") {
    assert.match(message.text, /Write refused/)
    assert.match(message.text, /User 'ghost' does not exist/)
  }
})

test("executeApiTool refuses a patchWorkItems bulk update using the composite PROJECT/WORKITEMID id", async () => {
  _optionsCache.clear()
  let patchCalled = false
  const lookups: string[] = []
  const httpClient = async (config: AxiosRequestConfig): Promise<AxiosResponse> => {
    if (String(config.method).toLowerCase() === "get") {
      // Recorded and asserted after the call: an assert thrown in here is
      // swallowed by the guard as a failed lookup, which also says "Write refused".
      lookups.push(String(config.url))
      return { data: { data: [{ id: "open" }, { id: "closed" }] }, status: 200, statusText: "OK", headers: {}, config: {} as any }
    }
    patchCalled = true
    throw new Error("must never be reached")
  }

  const result = await executeApiTool(
    "patchWorkItems",
    patchWorkItemsDefinition,
    { projectId: "DEMO", requestBody: { data: [{ type: "workitems", id: "DEMO/DEMO-2", attributes: { status: "bogus" } }] } },
    {},
    { httpClient, minIntervalMs: 0, postMutationDelayMs: 0 }
  )

  assert.ok(!patchCalled)
  assert.ok(lookups.length > 0 && lookups.every((u) => /\/projects\/DEMO\/workitems\/DEMO-2\//.test(u)), lookups.join(", "))
  const message = result.content[0]
  assert.equal(message.type, "text")
  if (message.type === "text") assert.match(message.text, /'status' value 'bogus'/)
})

test("executeApiTool refuses a patchAllWorkItems (global) update, parsing project from the composite id", async () => {
  _optionsCache.clear()
  const lookups: string[] = []
  const httpClient = async (config: AxiosRequestConfig): Promise<AxiosResponse> => {
    if (String(config.method).toLowerCase() === "get") {
      lookups.push(String(config.url))
      return { data: { data: [{ id: "open" }] }, status: 200, statusText: "OK", headers: {}, config: {} as any }
    }
    throw new Error("must never be reached")
  }

  const result = await executeApiTool(
    "patchAllWorkItems",
    patchAllWorkItemsDefinition,
    { requestBody: { data: [{ type: "workitems", id: "OTHERPROJ/OTHERPROJ-9", attributes: { status: "bogus" } }] } },
    {},
    { httpClient, minIntervalMs: 0, postMutationDelayMs: 0 }
  )

  assert.ok(lookups.length > 0 && lookups.every((u) => /\/projects\/OTHERPROJ\/workitems\/OTHERPROJ-9\//.test(u)), lookups.join(", "))
  const message = result.content[0]
  assert.equal(message.type, "text")
  if (message.type === "text") assert.match(message.text, /'status' value 'bogus'/)
})

test("regenerated tools.ts advertises dry_run on every mutating tool and no GET tool", async () => {
  const { toolDefinitionMap } = await import("../src/tools.js")
  const entries = Array.from(toolDefinitionMap.values())
  const mutating = entries.filter((t) => ["post", "put", "patch", "delete"].includes(t.method.toLowerCase()))
  const gets = entries.filter((t) => t.method.toLowerCase() === "get")

  assert.ok(mutating.length > 0, "expected at least one mutating tool in the generated tool set")
  assert.ok(gets.length > 0, "expected at least one GET tool in the generated tool set")

  for (const tool of mutating) {
    assert.ok(tool.inputSchema?.properties?.dry_run, `expected ${tool.name} (mutating) to advertise dry_run`)
  }

  const getWithDryRun = gets.find((t) => t.inputSchema?.properties?.dry_run)
  assert.equal(getWithDryRun, undefined, `GET tools should not advertise dry_run (found on ${getWithDryRun && (getWithDryRun as any).name})`)
})


test("executeApiTool sends a real multipart/form-data body (with boundary) for postWorkItemAttachments, not a raw JSON string", async () => {
  let capturedConfig: AxiosRequestConfig | undefined
  const httpClient = async (config: AxiosRequestConfig): Promise<AxiosResponse> => {
    capturedConfig = config
    return { data: {}, status: 201, statusText: "Created", headers: {}, config: {} as any }
  }

  const pngBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
  const requestBody = JSON.stringify({
    resource: { data: [{ type: "workitem_attachments", attributes: { fileName: "test.png", title: "Test attachment" } }] },
    files: [pngBase64],
  })

  const result = await executeApiTool(
    "postWorkItemAttachments",
    postWorkItemAttachmentsDefinition,
    { projectId: "DEMO", workItemId: "DEMO-1", requestBody },
    {},
    { httpClient, minIntervalMs: 0, postMutationDelayMs: 0 }
  )

  assert.ok(capturedConfig, "expected the HTTP client to be invoked")
  const contentType = String((capturedConfig!.headers as Record<string, string>)["content-type"])
  assert.match(contentType, /^multipart\/form-data; boundary=/, "Content-Type must include a real boundary")

  // Sent as the form's buffer, so a retry can resend the whole body.
  const buffer = capturedConfig!.data as Buffer
  assert.ok(Buffer.isBuffer(buffer), "the body must be the encoded multipart form, not a JSON string")
  const raw = buffer.toString("latin1")
  assert.match(raw, /name="resource"/)
  // Deliberately NOT "Content-Type: application/json" -- Polarion's server-side
  // ResourceContentProcessor reads this part via Jersey's FormDataBodyPart.getValue(),
  // which throws "IllegalStateException: Media type is not text/plain." for any part
  // whose Content-Type isn't text/plain (confirmed live against a stock Polarion 2606
  // instance: a well-formed multipart request with this header always 500s server-side).
  // Leaving it unset makes `form-data` omit the Content-Type header entirely;
  // the server then treats the untyped part as text/plain, which it requires.
  assert.match(
    raw,
    /Content-Disposition: form-data; name="resource"\r\n\r\n\{/,
    "the resource part must carry no Content-Type header at all -- Polarion's server rejects application/json with a 500"
  )
  assert.match(raw, /workitem_attachments/)
  assert.match(raw, /name="files"/)
  assert.match(raw, /filename="test.png"/, "the file part is named after resource.data[0].attributes.fileName")

  const message = result.content[0]
  assert.equal(message.type, "text")
  if (message.type === "text") assert.match(message.text, /API Response \(Status: 201\)/)
})

test("executeApiTool builds multipart parts for the 'file' + 'parameters' shape used by importWordDocument", async () => {
  let capturedConfig: AxiosRequestConfig | undefined
  const httpClient = async (config: AxiosRequestConfig): Promise<AxiosResponse> => {
    capturedConfig = config
    return { data: {}, status: 200, statusText: "OK", headers: {}, config: {} as any }
  }

  const docxBase64 = Buffer.from("fake docx bytes").toString("base64")
  const requestBody = JSON.stringify({
    file: docxBase64,
    parameters: { documentName: "MyDoc", title: "My Doc", documentType: "generic" },
  })

  await executeApiTool(
    "importWordDocument",
    importWordDocumentDefinition,
    { projectId: "DEMO", spaceId: "_default", requestBody },
    {},
    { httpClient, minIntervalMs: 0, postMutationDelayMs: 0 }
  )

  assert.ok(capturedConfig, "expected the HTTP client to be invoked")
  const raw = (capturedConfig!.data as Buffer).toString("latin1")
  assert.match(raw, /name="file"/)
  assert.match(raw, /filename="file"/)
  assert.match(raw, /name="parameters"/)
  // Deliberately left unchanged (application/json) -- importWordDocument uses a
  // different controller than the attachment/icon tools, not live-verified to
  // need the same Content-Type-omission fix. See buildMultipartFormData's JSDoc.
  assert.match(raw, /name="parameters"\r\nContent-Type: application\/json/)
  assert.match(raw, /documentName/)
  assert.match(raw, /MyDoc/)
})

test("executeApiTool rejects a non-JSON requestBody for a multipart tool without calling the network", async () => {
  const httpClient = async (): Promise<AxiosResponse> => {
    throw new Error("network should never be called for an unparseable multipart requestBody")
  }

  const result = await executeApiTool(
    "postWorkItemAttachments",
    postWorkItemAttachmentsDefinition,
    { projectId: "DEMO", workItemId: "DEMO-1", requestBody: "not json" },
    {},
    { httpClient, minIntervalMs: 0, postMutationDelayMs: 0 }
  )

  const message = result.content[0]
  assert.equal(message.type, "text")
  if (message.type === "text") assert.match(message.text, /requestBody for a multipart\/form-data tool must be a JSON string/)
})

test("executeApiTool dry_run on a multipart tool previews field names and byte lengths, never the raw base64 or a live call", async () => {
  const httpClient = async (): Promise<AxiosResponse> => {
    throw new Error("network should never be called during a dry run")
  }

  const pngBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
  const requestBody = JSON.stringify({
    resource: { data: [{ type: "workitem_attachments", attributes: { fileName: "test.png" } }] },
    files: [pngBase64],
  })

  const result = await executeApiTool(
    "postWorkItemAttachments",
    postWorkItemAttachmentsDefinition,
    { projectId: "DEMO", workItemId: "DEMO-1", requestBody, dry_run: true },
    {},
    { httpClient, minIntervalMs: 0 }
  )

  const message = result.content[0]
  assert.equal(message.type, "text")
  if (message.type === "text") {
    assert.match(message.text, /"size":\d+/)
    assert.match(message.text, /image\/png/)
    assert.match(message.text, /test\.png/)
    assert.doesNotMatch(message.text, new RegExp(pngBase64.replace(/[\\+/=]/g, "\\$&")))
  }
})


test("executeApiTool decodes the 'content' field (patch*Attachment replace-content shape) as binary, not raw base64 text", async () => {
  let capturedConfig: AxiosRequestConfig | undefined
  const httpClient = async (config: AxiosRequestConfig): Promise<AxiosResponse> => {
    capturedConfig = config
    return { data: {}, status: 200, statusText: "OK", headers: {}, config: {} as any }
  }

  const pngBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
  const requestBody = JSON.stringify({
    resource: { data: { type: "workitem_attachments", id: "att-1", attributes: { fileName: "test.png" } } },
    content: pngBase64,
  })

  await executeApiTool(
    "patchWorkItemAttachment",
    patchWorkItemAttachmentDefinition,
    { projectId: "DEMO", workItemId: "DEMO-1", attachmentId: "att-1", requestBody },
    {},
    { httpClient, minIntervalMs: 0, postMutationDelayMs: 0 }
  )

  assert.ok(capturedConfig, "expected the HTTP client to be invoked")
  const raw = (capturedConfig!.data as Buffer).toString("latin1")
  assert.match(raw, /name="content"/)
  assert.match(raw, /filename="content"/)
  // The decoded PNG signature bytes must appear as raw binary, not as the base64 text.
  assert.ok(raw.includes(Buffer.from(pngBase64, "base64").toString("latin1")), "expected decoded binary bytes in the body")
  assert.ok(!raw.includes(pngBase64), "the raw base64 string must not appear verbatim -- it must be decoded")
})

test("executeApiTool decodes a bare 'content' field (updateAvatar shape, no resource part) as binary", async () => {
  let capturedConfig: AxiosRequestConfig | undefined
  const httpClient = async (config: AxiosRequestConfig): Promise<AxiosResponse> => {
    capturedConfig = config
    return { data: {}, status: 200, statusText: "OK", headers: {}, config: {} as any }
  }

  const pngBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
  const requestBody = JSON.stringify({ content: pngBase64 })

  await executeApiTool(
    "updateAvatar",
    updateAvatarDefinition,
    { userId: "jdoe", requestBody },
    {},
    { httpClient, minIntervalMs: 0, postMutationDelayMs: 0 }
  )

  assert.ok(capturedConfig, "expected the HTTP client to be invoked")
  const raw = (capturedConfig!.data as Buffer).toString("latin1")
  assert.match(raw, /name="content"/)
  assert.ok(!raw.includes(pngBase64), "the raw base64 string must not appear verbatim -- it must be decoded")
})

test("executeApiTool rejects a non-string entry inside requestBody.files instead of silently dropping it", async () => {
  const httpClient = async () => {
    throw new Error("network should never be called when a files[] entry is malformed")
  }

  const requestBody = JSON.stringify({
    resource: { data: [{ type: "workitem_attachments", attributes: { fileName: "test.png" } }] },
    files: [12345],
  })

  const result = await executeApiTool(
    "postWorkItemAttachments",
    postWorkItemAttachmentsDefinition,
    { projectId: "DEMO", workItemId: "DEMO-1", requestBody },
    {},
    { httpClient, minIntervalMs: 0, postMutationDelayMs: 0 }
  )

  const message = result.content[0]
  assert.equal(message.type, "text")
  if (message.type === "text") assert.match(message.text, /requestBody\.files\[0\] must be a base64-encoded string/)
})

test("executeApiTool authenticates with the token of the current request, not the process-wide BEARER_TOKEN", async () => {
  const definition: McpToolDefinition = {
    ...emptyDefinition,
    name: "get_thing",
    method: "get",
    pathTemplate: "/things/1",
    securityRequirements: [{ bearerAuth: [] }],
  }
  const securitySchemes = { bearerAuth: { type: "http", scheme: "bearer" } }

  let seenAuthorization: unknown
  const httpClient = async (config: AxiosRequestConfig): Promise<AxiosResponse> => {
    seenAuthorization = (config.headers ?? {})["authorization"]
    return { data: { ok: true }, status: 200, statusText: "OK", headers: { "content-type": "application/json" }, config: {} as any }
  }

  const previous = process.env.BEARER_TOKEN
  process.env.BEARER_TOKEN = "server-wide-token"
  try {
    await requestBearerToken.run("pat-of-alice", async () => {
      await executeApiTool("get_thing", definition, {}, securitySchemes, { httpClient, minIntervalMs: 0 })
    })
    assert.equal(seenAuthorization, "Bearer pat-of-alice")
  } finally {
    if (typeof previous === "undefined") delete process.env.BEARER_TOKEN
    else process.env.BEARER_TOKEN = previous
  }
})

test("executeApiTool does not let a BEARER_TOKEN_<SCHEME> env var override the token of the current request", async () => {
  const definition: McpToolDefinition = {
    ...emptyDefinition,
    name: "get_thing",
    method: "get",
    pathTemplate: "/things/1",
    securityRequirements: [{ bearerAuth: [] }],
  }
  const securitySchemes = { bearerAuth: { type: "http", scheme: "bearer" } }

  let seenAuthorization: unknown
  const httpClient = async (config: AxiosRequestConfig): Promise<AxiosResponse> => {
    seenAuthorization = (config.headers ?? {})["authorization"]
    return { data: { ok: true }, status: 200, statusText: "OK", headers: { "content-type": "application/json" }, config: {} as any }
  }

  const previous = process.env.BEARER_TOKEN_BEARERAUTH
  process.env.BEARER_TOKEN_BEARERAUTH = "leftover-service-account-token"
  try {
    await requestBearerToken.run("pat-of-alice", async () => {
      await executeApiTool("get_thing", definition, {}, securitySchemes, { httpClient, minIntervalMs: 0 })
    })
    assert.equal(seenAuthorization, "Bearer pat-of-alice", "a stale scheme-specific env var must never make a request act as somebody else")
  } finally {
    if (typeof previous === "undefined") delete process.env.BEARER_TOKEN_BEARERAUTH
    else process.env.BEARER_TOKEN_BEARERAUTH = previous
  }
})

test("executeApiTool refuses a call that needs a token when none is configured, naming what to set, instead of sending it unauthenticated", async () => {
  const definition: McpToolDefinition = {
    ...emptyDefinition,
    name: "list_things",
    method: "get",
    pathTemplate: "/things",
    securityRequirements: [{ bearerAuth: [] }],
  }
  const securitySchemes = { bearerAuth: { type: "http", scheme: "bearer" } }
  const previous = process.env.BEARER_TOKEN
  delete process.env.BEARER_TOKEN
  let calls = 0
  const httpClient = async (): Promise<AxiosResponse> => {
    calls++
    throw new Error("an unauthenticated request must not be sent")
  }
  try {
    const result = await executeApiTool("list_things", definition, {}, securitySchemes, { httpClient })
    assert.equal(result.isError, true)
    const message = result.content[0]
    assert.equal(message.type, "text")
    if (message.type === "text") {
      assert.match(message.text, /BEARER_TOKEN/)
      assert.match(message.text, /Streamable HTTP/)
    }
    assert.equal(calls, 0)
    // A dry run needs the token too: the write guards call Polarion with it.
    const dry = await executeApiTool("list_things", { ...definition, method: "post" }, { dry_run: true }, securitySchemes, { httpClient })
    assert.equal(dry.isError, true)
    assert.equal(calls, 0)
  } finally {
    if (typeof previous === "undefined") delete process.env.BEARER_TOKEN
    else process.env.BEARER_TOKEN = previous
  }
})

test("capToolResponseText keeps the exact cap for escape-heavy, emoji and control-character text", () => {
  const schema = { inputSchema: { type: "object", properties: {} } }
  const samples = ['"'.repeat(5_000), "\\".repeat(5_000), "\u0001\n\t".repeat(3_000), "😀é".repeat(3_000)]
  for (const text of samples) {
    for (const maxChars of [120, 1_000, 4_096]) {
      const capped = capToolResponseText(text, maxChars, schema)
      assert.ok(capped.length <= maxChars, `cap ${maxChars} exceeded: ${capped.length}`)
      const envelope = JSON.parse(capped) as { truncated: boolean; totalChars: number; preview: string }
      assert.equal(envelope.truncated, true)
      assert.equal(envelope.totalChars, text.length)
      assert.equal(/[\uD800-\uDBFF]$/.test(envelope.preview), false)
    }
  }
})

test("capToolResponseText leaves small text unchanged and handles the minimum cap", () => {
  const schema = { inputSchema: { type: "object", properties: {} } }
  assert.equal(capToolResponseText("short", 100, schema), "short")
  const capped = capToolResponseText("x".repeat(10_000), 1, schema)
  assert.equal(JSON.parse(capped).preview, "")
})

test("capToolResponseText trims a 215k-character list quickly", () => {
  const schema = { inputSchema: { type: "object", properties: {} } }
  const items = Array.from({ length: 900 }, (_, index) => ({ id: `PROJ-${index}`, title: "Requirement " + "word ".repeat(40) + index }))
  const text = `API Response (Status: 200):\n${JSON.stringify({ data: items })}`
  assert.ok(text.length > 200_000)
  const started = Date.now()
  const capped = capToolResponseText(text, DEFAULT_MAX_RESPONSE_CHARS, schema)
  assert.ok(Date.now() - started < 2_000, "cap took longer than the regression budget")
  assert.ok(capped.length <= DEFAULT_MAX_RESPONSE_CHARS)
})

test("capToolResponseText shrinks an existing truncation envelope instead of nesting it", () => {
  const schema = { inputSchema: { type: "object", properties: {} } }
  const envelope = JSON.stringify({ truncated: true, totalChars: 99_999, preview: "a".repeat(2_000), hint: "h", _notice: "n" })
  const capped = capToolResponseText(envelope, 1_000, schema)
  assert.ok(capped.length <= 1_000)
  const parsed = JSON.parse(capped) as { truncated: boolean; totalChars: number; preview: string; _notice: string }
  assert.equal(parsed.truncated, true)
  assert.equal(parsed.totalChars, 99_999)
  assert.equal(parsed._notice, "n")
  assert.match(parsed.preview, /^a+$/)
})

test("capToolResponseText re-fit keeps the untrusted wrapper closed", () => {
  const schema = { inputSchema: { type: "object", properties: {} } }
  const preview = `<polarion-untrusted>${"b".repeat(2_000)}</polarion-untrusted>`
  const envelope = JSON.stringify({ truncated: true, totalChars: 5_000, preview, hint: "h", _notice: "n" })
  const capped = capToolResponseText(envelope, 1_000, schema)
  assert.ok(capped.length <= 1_000)
  const parsed = JSON.parse(capped) as { preview: string }
  assert.ok(parsed.preview.startsWith("<polarion-untrusted>"))
  assert.ok(parsed.preview.endsWith("</polarion-untrusted>"))
})

test("sendWithRetry stops without a request or a retry wait once its signal is aborted", async () => {
  const controller = new AbortController()
  controller.abort()
  let calls = 0
  const httpClient = async () => { calls++; return {} as any }
  await assert.rejects(sendWithRetry({}, { httpClient, minIntervalMs: 0, signal: controller.signal }))
  assert.equal(calls, 0)

  const live = new AbortController()
  let seen: AbortSignal | undefined
  await sendWithRetry({}, { httpClient: async (config: any) => { seen = config.signal; return { status: 200 } as any }, minIntervalMs: 0, signal: live.signal })
  assert.equal(seen, live.signal)
})
