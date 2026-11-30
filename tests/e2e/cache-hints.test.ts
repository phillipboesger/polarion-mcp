/**
 * End-to-end coverage for MCP 2026-07-28 cache hints (SEP-2549): the four list
 * results carry a 5-minute private hint over HTTP, `resources/read` is marked
 * uncacheable, and 2025-era clients see no hint fields at all.
 */

import test, { after } from "node:test"
import assert from "node:assert/strict"
import { createServer } from "node:http"
import { once } from "node:events"
import type { AddressInfo } from "node:net"
import { createFakePolarion, rawRpc, PAT, SECRET, GUIDE_URI } from "./compat-helpers.js"

const fake = await createFakePolarion()
process.env.API_BASE_URL = fake.base
const { createMcpHttpApp } = await import("../../src/mcp-http-server.js")

after(async () => { await fake.close() })

const LIST_METHODS = ["tools/list", "prompts/list", "resources/list", "resources/templates/list"] as const

const MODERN_META = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientCapabilities": {},
  "io.modelcontextprotocol/clientInfo": { name: "cache-hints-e2e", version: "0" },
}

async function httpApp() {
  const instance = createMcpHttpApp({ tokenSecret: SECRET, validateToken: async token => token === PAT, apiBaseUrl: fake.base })
  const server = createServer(instance.app)
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: async () => { await instance.closeAllSessions(); await new Promise<void>(resolve => server.close(() => resolve())) } }
}

test("modern HTTP client: the four list results carry the 5-minute private cache hint", async () => {
  const server = await httpApp()
  try {
    for (const [id, method] of LIST_METHODS.entries()) {
      const response = await rawRpc(server.base, PAT, { jsonrpc: "2.0", id: id + 1, method, params: { _meta: MODERN_META } }, { "mcp-protocol-version": "2026-07-28", "mcp-method": method })
      assert.equal(response.status, 200, method)
      const result = response.json?.result as Record<string, unknown> | undefined
      assert.ok(result, method)
      assert.equal(result.ttlMs, 300_000, method)
      assert.equal(result.cacheScope, "private", method)
    }
  } finally { await server.close() }
})

test("modern HTTP client: resource reads are marked uncacheable", async () => {
  const server = await httpApp()
  try {
    for (const [id, uri] of [[1, GUIDE_URI], [2, "polarion://project/demo"]] as const) {
      const response = await rawRpc(server.base, PAT, { jsonrpc: "2.0", id, method: "resources/read", params: { uri, _meta: MODERN_META } }, { "mcp-protocol-version": "2026-07-28", "mcp-method": "resources/read", "mcp-name": uri })
      assert.equal(response.status, 200, uri)
      const result = response.json?.result as Record<string, unknown> | undefined
      assert.ok(result, uri)
      assert.ok(Array.isArray(result.contents) && result.contents.length > 0, uri)
      assert.equal(result.ttlMs, 0, uri)
      assert.equal(result.cacheScope, "private", uri)
    }
  } finally { await server.close() }
})

test("old HTTP client on a 2025-06-18 session sees no cache hint fields", async () => {
  const server = await httpApp()
  try {
    const initialize = await rawRpc(server.base, PAT, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "cache-hints-e2e-old", version: "0" } } })
    assert.equal(initialize.status, 200)
    const session: Record<string, string> = {}
    if (initialize.sessionId) session["mcp-session-id"] = initialize.sessionId
    await rawRpc(server.base, PAT, { jsonrpc: "2.0", method: "notifications/initialized" }, session)
    for (const [id, method] of LIST_METHODS.entries()) {
      const response = await rawRpc(server.base, PAT, { jsonrpc: "2.0", id: id + 2, method }, session)
      assert.equal(response.status, 200, method)
      const result = response.json?.result as Record<string, unknown> | undefined
      assert.ok(result, method)
      assert.equal("ttlMs" in result, false, `${method}: no ttlMs for old clients`)
      assert.equal("cacheScope" in result, false, `${method}: no cacheScope for old clients`)
    }
  } finally { await server.close() }
})
