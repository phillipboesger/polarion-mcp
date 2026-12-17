import test from "node:test"
import assert from "node:assert/strict"
import type { AddressInfo } from "node:net"
import express from "express"

// Each test file runs in its own process: configure the filter before the
// modules that read it at import time are loaded.
process.env.MCP_READ_ONLY = "true"
process.env.MCP_MODE = "full"
const { filterTools, parseToolFilter, parseFlag, enabledTools, dependencyTools, toolFilterWarnings } = await import("../src/tool-filter.js")
const { toolDefinitionMap } = await import("../src/tools.js")
const { createMcpHttpApp } = await import("../src/mcp-http-server.js")
const { createRestToolsRouter } = await import("../src/rest-api.js")

const HEADERS = { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: "Bearer pat" }

function parseRpc(body: string): any {
  const line = body.split("\n").find((l) => l.startsWith("data:"))
  return JSON.parse(line ? line.slice("data:".length).trim() : body)
}

async function listen(app: express.Express) {
  const server = app.listen(0, "127.0.0.1")
  await new Promise<void>((resolve) => server.once("listening", () => resolve()))
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server }
}

test("parseToolFilter: flags accept 1/true/yes/on in any case, and a value that is neither on nor off is an error, never a silent no-op", () => {
  for (const v of ["1", "TRUE", "yes", "True", "on", " ON "]) assert.equal(parseToolFilter({ MCP_READ_ONLY: v }).readOnly, true, v)
  for (const v of ["0", "false", "No", "off", "", "  "]) assert.equal(parseToolFilter({ MCP_READ_ONLY: v }).readOnly, false, v)
  for (const v of ["enabled", "y", "2", "read-only"]) assert.throws(() => parseToolFilter({ MCP_READ_ONLY: v }), /MCP_READ_ONLY must be true or false/, v)
  assert.equal(parseFlag("MCP_LOG", "1"), true)
  assert.throws(() => parseFlag("MCP_LOG", "maybe"), /MCP_LOG/)
})

test("parseToolFilter: parses the allowlist", () => {
  assert.deepEqual(parseToolFilter({}), { readOnly: false })
  assert.deepEqual(parseToolFilter({ MCP_TOOLS: "a, b", MCP_READ_ONLY: "true" }), { readOnly: true, allow: new Set(["a", "b"]) })
})

test("filterTools: no filter keeps every tool", () => {
  assert.equal(filterTools(toolDefinitionMap, {}).size, toolDefinitionMap.size)
})

test("filterTools: read-only keeps exactly the readOnlyHint tools", () => {
  const tools = filterTools(toolDefinitionMap, { readOnly: true })
  assert.ok(tools.size > 0 && tools.size < toolDefinitionMap.size)
  for (const def of tools.values()) assert.equal(def.annotations?.readOnlyHint, true, def.name)
  assert.ok(!tools.has("deleteWorkItems"))
})

test("filterTools treats missing annotations as non-read-only", () => {
  const readOnly = [...toolDefinitionMap.values()].find((def) => def.annotations?.readOnlyHint === true)
  const write = [...toolDefinitionMap.values()].find((def) => def.annotations?.readOnlyHint !== true)
  assert.ok(readOnly && write, "generated tools should include read and write definitions")
  const unannotated = { ...readOnly, annotations: undefined }
  const fixture = new Map([
    ["reader", readOnly],
    ["writer", write],
    ["unannotated", unannotated],
  ])

  const filtered = filterTools(fixture, { readOnly: true })
  assert.deepEqual([...filtered.keys()], ["reader"])
})

test("parseToolFilter trims flags", () => {
  assert.equal(parseFlag("FLAG", "  YeS  "), true)
  assert.equal(parseFlag("FLAG", "  OFF  "), false)
  for (const value of ["enabled-on", "maybeon", "off-ish", "disabled-off"]) {
    assert.throws(() => parseFlag("FLAG", value), /must be true or false/, value)
  }
})

test("over MCP with MCP_READ_ONLY a write tool is neither listed nor callable", async () => {
  const { app, closeAllSessions } = createMcpHttpApp({ validateToken: async () => true })
  const { base, server } = await listen(app)
  try {
    const init = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: HEADERS,
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } }),
    })
    const session = { ...HEADERS, "mcp-session-id": init.headers.get("mcp-session-id") as string }
    await fetch(`${base}/mcp`, { method: "POST", headers: session, body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) })

    const list = parseRpc(await (await fetch(`${base}/mcp`, {
      method: "POST", headers: session, body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
    })).text())
    const names = list.result.tools.map((t: { name: string }) => t.name)
    assert.ok(names.includes("getWorkItem") && !names.includes("deleteWorkItems"))

    const call = parseRpc(await (await fetch(`${base}/mcp`, {
      method: "POST", headers: session,
      body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "deleteWorkItems", arguments: { projectId: "p" } } }),
    })).text())
    assert.match(call.result.content[0].text, /Unknown tool/)
    assert.equal(call.result.isError, true)
  } finally {
    await closeAllSessions()
    server.close()
  }
})

test("over the REST wrapper a filtered tool is neither listed nor callable", async () => {
  const app = express()
  app.use(express.json())
  app.use(createRestToolsRouter({ authenticate: (_req, _res, next) => next(), serverUrl: () => "http://x", securityScheme: {}, unauthorizedDescription: "" }))
  const { base, server } = await listen(app)
  try {
    const list = (await (await fetch(`${base}/api/tools`)).json()) as { count: number }
    assert.equal(list.count, enabledTools.size)
    const call = await fetch(`${base}/api/tools/deleteWorkItems`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })
    assert.equal(call.status, 404)
    const spec = (await (await fetch(`${base}/openapi.json`)).json()) as { paths: Record<string, unknown> }
    assert.equal(spec.paths["/api/tools/deleteWorkItems"], undefined)
  } finally {
    server.close()
  }
})

test("startup fails loudly on an invalid flag and ignores removed variables", async () => {
  const { spawnSync } = await import("node:child_process")
  const load = (env: Record<string, string>) =>
    spawnSync(process.execPath, ["-e", "import('./build-tests/src/server.js').then(m => { m.createPolarionServer(); console.log('1') })"], {
      env: { ...process.env, MCP_TOOLS: "", MCP_READ_ONLY: "", MCP_MODE: "full", ...env },
      encoding: "utf8",
    })
  const badFlag = load({ MCP_READ_ONLY: "on-ish" })
  assert.notEqual(badFlag.status, 0)
  assert.match(badFlag.stderr, /MCP_READ_ONLY must be true or false/)
  const removed = load({ MCP_TOOLS: "getWorkItem" })
  assert.equal(removed.status, 0)
  assert.equal(removed.stdout.trim(), "1")
})

test("parseToolFilter: a blank or whitespace-only MCP_TOOLS is no allowlist, and names split on commas and any whitespace", () => {
  assert.equal(parseToolFilter({ MCP_TOOLS: "  " }).allow, undefined)
  assert.equal("allow" in parseToolFilter({ MCP_TOOLS: "\t" }), false)
  assert.deepEqual(parseToolFilter({ MCP_TOOLS: "a\tb\nc,d  e" }).allow, new Set(["a", "b", "c", "d", "e"]))
  assert.deepEqual(parseToolFilter({ MCP_TOOLS: ",a,,b," }).allow, new Set(["a", "b"]))
  assert.deepEqual(parseToolFilter({ MCP_TOOLS: ",," }).allow, new Set())
  assert.deepEqual(parseToolFilter({ MCP_TOOLS: "getWorkItem" }), { readOnly: false, allow: new Set(["getWorkItem"]) })
})

test("filterTools: an allowlist keeps exactly the named tools, and an empty or unknown one keeps none", () => {
  assert.deepEqual([...filterTools(toolDefinitionMap, { allow: new Set(["getWorkItem", "deleteWorkItems"]) }).keys()].sort(), ["deleteWorkItems", "getWorkItem"])
  assert.deepEqual([...filterTools(toolDefinitionMap, { allow: new Set() }).keys()], [])
  assert.deepEqual([...filterTools(toolDefinitionMap, { allow: new Set(["noSuchTool"]) }).keys()], [])
})

test("filterTools: the read-only flag still applies to an allowlist", () => {
  assert.deepEqual([...filterTools(toolDefinitionMap, { readOnly: true, allow: new Set(["getWorkItem", "deleteWorkItems"]) }).keys()], ["getWorkItem"])
  assert.deepEqual([...filterTools(toolDefinitionMap, { readOnly: true, allow: new Set(["deleteWorkItems"]) }).keys()], [])
})

test("filterTools: all-reads admits every read-only tool and no write tool", () => {
  const readOnly = [...filterTools(toolDefinitionMap, { readOnly: true }).keys()].sort()
  const reads = [...filterTools(toolDefinitionMap, { allow: new Set(["all-reads"]) }).keys()].sort()
  assert.deepEqual(reads, readOnly)
  assert.deepEqual([...filterTools(toolDefinitionMap, { allow: new Set(["all-reads", "deleteWorkItems"]) }).keys()].sort(), [...readOnly, "deleteWorkItems"].sort())
  assert.deepEqual([...filterTools(toolDefinitionMap, { readOnly: true, allow: new Set(["all-reads", "deleteWorkItems"]) }).keys()].sort(), readOnly)
})

test("filterTools: all-reads never admits an unannotated tool", () => {
  const reader = [...toolDefinitionMap.values()].find((def) => def.annotations?.readOnlyHint === true)
  const writer = [...toolDefinitionMap.values()].find((def) => def.annotations?.readOnlyHint !== true)
  assert.ok(reader && writer, "generated tools should include read and write definitions")
  const fixture = new Map([
    ["reader", reader],
    ["writer", writer],
    ["unannotated", { ...reader, annotations: undefined }],
  ])
  assert.deepEqual([...filterTools(fixture, { allow: new Set(["all-reads"]) }).keys()], ["reader"])
  assert.deepEqual([...filterTools(fixture, { readOnly: true, allow: new Set(["unannotated"]) }).keys()], [])
  assert.deepEqual([...filterTools(fixture, { allow: new Set(["unannotated", "writer"]) }).keys()].sort(), ["unannotated", "writer"])
})

test("dependencyTools is the read-only catalogue when MCP_READ_ONLY is set", () => {
  assert.ok(dependencyTools.size > 0 && dependencyTools.size < toolDefinitionMap.size)
  assert.equal(dependencyTools.size, filterTools(toolDefinitionMap, { readOnly: true }).size)
  assert.ok(!dependencyTools.has("deleteWorkItems"))
  for (const def of dependencyTools.values()) assert.equal(def.annotations?.readOnlyHint, true, def.name)
})

test("startup logs how many tools the filter enabled, and stays silent when nothing is filtered", async () => {
  const { spawnSync } = await import("node:child_process")
  const run = (env: Record<string, string>) =>
    spawnSync(process.execPath, ["-e", "import('./build-tests/src/tool-filter.js')"], {
      env: { ...process.env, MCP_MODE: "full", MCP_TOOLS: "", MCP_READ_ONLY: "", ...env },
      encoding: "utf8",
    })
  const filtered = run({ MCP_READ_ONLY: "true" })
  assert.equal(filtered.status, 0, filtered.stderr)
  const enabled = filterTools(toolDefinitionMap, { readOnly: true }).size
  assert.ok(filtered.stderr.includes(`[INFO] Tool filter: ${enabled}/${toolDefinitionMap.size} tools enabled`), filtered.stderr)
  const open = run({})
  assert.equal(open.status, 0, open.stderr)
  assert.doesNotMatch(open.stderr, /Tool filter:/)
})

test("toolFilterWarnings: no allowlist reports nothing", () => {
  assert.deepEqual(toolFilterWarnings([], { readOnly: true }), [])
  assert.deepEqual(toolFilterWarnings([], { readOnly: false }), [])
  assert.deepEqual(toolFilterWarnings([]), [])
})

test("toolFilterWarnings: an existing name is not unknown, a typo is reported with its exact message", () => {
  assert.deepEqual(toolFilterWarnings([], { readOnly: false, allow: new Set(["getWorkItem", "deleteWorkItems"]) }), [])
  assert.deepEqual(toolFilterWarnings([], { readOnly: false, allow: new Set(["getWorkItem", "getWorkItm"]) }), ["Unknown MCP_TOOLS names: getWorkItm"])
  assert.deepEqual(toolFilterWarnings([], { readOnly: false, allow: new Set(["bogus", "bogus2"]) }), ["Unknown MCP_TOOLS names: bogus, bogus2", "WARNING: MCP_TOOLS enables zero operations"])
})

test("toolFilterWarnings: the reserved names all-reads, search and execute are never unknown", () => {
  assert.deepEqual(toolFilterWarnings([], { readOnly: true, allow: new Set(["all-reads"]) }), [])
  assert.deepEqual(toolFilterWarnings([], { readOnly: false, allow: new Set(["all-reads"]) }), [])
  for (const name of ["search", "execute"]) {
    assert.doesNotMatch(toolFilterWarnings([], { readOnly: false, allow: new Set([name]) }).join(" "), /Unknown/, name)
  }
})

test("toolFilterWarnings: under MCP_READ_ONLY a write name is reported as dropped, a read name is not", () => {
  assert.deepEqual(toolFilterWarnings([], { readOnly: true, allow: new Set(["getWorkItem", "deleteWorkItems"]) }), ["MCP_READ_ONLY dropped writes: deleteWorkItems"])
  assert.deepEqual(toolFilterWarnings([], { readOnly: true, allow: new Set(["deleteWorkItems"]) }), ["MCP_READ_ONLY dropped writes: deleteWorkItems", "WARNING: MCP_TOOLS enables zero operations"])
  assert.deepEqual(toolFilterWarnings([], { readOnly: false, allow: new Set(["deleteWorkItems"]) }), [])
})

test("toolFilterWarnings: warns that the allowlist enables zero operations only when nothing survives", () => {
  assert.deepEqual(toolFilterWarnings([], { readOnly: true, allow: new Set(["getWorkItem"]) }), [])
  assert.deepEqual(toolFilterWarnings([], { readOnly: false, allow: new Set(["getWorkItem"]) }), [])
  assert.deepEqual(toolFilterWarnings([], { readOnly: true, allow: new Set(["all-reads"]) }), [])
  assert.deepEqual(toolFilterWarnings([], { readOnly: true, allow: new Set(["nothing"]) }), ["Unknown MCP_TOOLS names: nothing", "WARNING: MCP_TOOLS enables zero operations"])
  assert.deepEqual(toolFilterWarnings([], { readOnly: false, allow: new Set() }), ["WARNING: MCP_TOOLS enables zero operations"])
})

test("toolFilterWarnings: a composite tool is judged by its own annotations and must be served to count", () => {
  const search = { name: "search", annotations: { readOnlyHint: true } }
  const run = { name: "run", annotations: { readOnlyHint: false } }
  assert.deepEqual(toolFilterWarnings([search], { readOnly: true, allow: new Set(["search"]) }), [])
  assert.deepEqual(toolFilterWarnings([run], { readOnly: true, allow: new Set(["run"]) }), ["MCP_READ_ONLY dropped writes: run", "WARNING: MCP_TOOLS enables zero operations"])
  assert.deepEqual(toolFilterWarnings([{ name: "bare" }], { readOnly: true, allow: new Set(["bare"]) }), ["MCP_READ_ONLY dropped writes: bare", "WARNING: MCP_TOOLS enables zero operations"])
  assert.deepEqual(toolFilterWarnings([run], { readOnly: false, allow: new Set(["run"]) }), [])
  assert.deepEqual(toolFilterWarnings([search], { readOnly: false, allow: new Set(["search"]) }, []), ["WARNING: MCP_TOOLS enables zero operations"])
})
