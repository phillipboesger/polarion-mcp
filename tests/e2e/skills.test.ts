/**
 * End-to-end coverage for Skills over MCP (SEP-2640): both transports, both
 * client eras. The unit-level behaviour lives in tests/skills.test.ts; here the
 * real entry points and the real HTTP app serve the bundled plugin skills.
 */

import test, { after } from "node:test"
import assert from "node:assert/strict"
import { createServer } from "node:http"
import { spawn } from "node:child_process"
import { createInterface } from "node:readline"
import { once } from "node:events"
import type { AddressInfo } from "node:net"
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client"
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio"
import { SkillsClient } from "@modelcontextprotocol/client/ext/skills"
import { createFakePolarion, stdioEnv, rawRpc, connectStdio, PAT, SECRET, GUIDE_URI } from "./compat-helpers.js"

const fake = await createFakePolarion()
process.env.API_BASE_URL = fake.base
const { createMcpHttpApp } = await import("../../src/mcp-http-server.js")
const { loadBundledSkills } = await import("../../src/skills.js")

after(async () => { await fake.close() })

const SKILL_URIS = [
  "skill://document-review/SKILL.md",
  "skill://polarion-query-syntax/SKILL.md",
  "skill://reporting-and-bulk-queries/SKILL.md",
  "skill://requirement-authoring/SKILL.md",
  "skill://safe-writes/SKILL.md",
  "skill://test-management/SKILL.md",
  "skill://traceability-audit/SKILL.md",
  "skill://work-item-and-document-editing/SKILL.md",
  "skill://workflow-actions-and-status/SKILL.md",
]
const EXTENSION = { tools: {}, resources: {}, prompts: {}, extensions: { "io.modelcontextprotocol/skills": { directoryRead: true } } }

/** A raw JSON-RPC client over the built stdio entry point (an old, 2025-era client). */
async function rawStdio() {
  const child = spawn(process.execPath, ["build/index.js"], { env: stdioEnv(fake.base), stdio: ["pipe", "pipe", "pipe"] })
  const lines = createInterface({ input: child.stdout })
  const errors: string[] = []
  createInterface({ input: child.stderr }).on("line", line => errors.push(line))
  let nextId = 0
  const pending = new Map<number, (line: string) => void>()
  lines.on("line", line => {
    const parsed = JSON.parse(line) as { id?: number }
    if (typeof parsed.id === "number" && pending.has(parsed.id)) { pending.get(parsed.id)!(line); pending.delete(parsed.id) }
  })
  const rpc = async (method: string, params?: Record<string, unknown>) => {
    const id = ++nextId
    // Register the reader, then write the request; stdio lines are async.
    const line = await new Promise<string>(resolve => {
      pending.set(id, resolve)
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params, id }) + "\n")
    })
    return JSON.parse(line) as { result?: any; error?: { code: number; message: string } }
  }
  const initialize = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "skills-e2e", version: "0" } })
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n")
  return {
    initializeCapabilities: initialize.result?.capabilities as unknown,
    rpc,
    warnings: errors,
    close: () => { lines.close(); child.kill() },
  }
}

test("stdio, old client: bare initialize capabilities, skills/list, skills/get and SKILL.md reads", async () => {
  const session = await rawStdio()
  try {
    assert.deepEqual(session.initializeCapabilities, EXTENSION)
    const list = await session.rpc("skills/list")
    assert.deepEqual(list.result.skills.map((skill: { uri: string }) => skill.uri).sort(), SKILL_URIS)
    const get = await session.rpc("skills/get", { uri: "skill://polarion-query-syntax/SKILL.md" })
    assert.equal(get.result.skill.frontmatter.name, "polarion-query-syntax")
    for (const uri of SKILL_URIS) {
      const read = await session.rpc("resources/read", { uri })
      assert.equal(read.error, undefined, uri)
      assert.match(read.result.contents[0].text, /^---\nname: /)
    }
  } finally { session.close() }
})

test("stdio, modern client: SkillsClient lists, gets and verifies the bundled skills", async () => {
  const transport = new StdioClientTransport({ command: process.execPath, args: ["build/index.js"], env: stdioEnv(fake.base) })
  const c = new Client({ name: "skills-e2e-modern", version: "1" }, { versionNegotiation: { mode: "auto" } })
  const host = new SkillsClient(c)
  try {
    await c.connect(transport)
    assert.equal(c.getNegotiatedProtocolVersion(), "2026-07-28")
    assert.equal(host.supported, true)
    assert.deepEqual(c.getServerCapabilities(), EXTENSION)
    const { skills } = await host.list()
    assert.deepEqual(skills.map(skill => skill.uri).sort(), SKILL_URIS)
    const manifest = await host.read(skills.find(skill => skill.uri === "skill://polarion-query-syntax/SKILL.md")!)
    assert.match(manifest.text ?? "", /Lucene/)
    const resources = await c.listResources()
    for (const uri of SKILL_URIS) assert.ok(resources.resources.some(resource => resource.uri === uri), uri)
  } finally { await c.close() }
})

async function httpApp() {
  const instance = createMcpHttpApp({
    tokenSecret: SECRET, validateToken: async token => token === PAT, apiBaseUrl: fake.base,
    // The real entry point loads once per process and passes the promise in.
    skills: loadBundledSkills(() => undefined),
  })
  const server = createServer(instance.app)
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: async () => { await instance.closeAllSessions(); await new Promise<void>(resolve => server.close(() => resolve())) } }
}

test("HTTP, old client: exact initialize capabilities, skills over a raw session", async () => {
  const server = await httpApp()
  try {
    const initialize = await rawRpc(server.base, PAT, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "skills-e2e", version: "0" } } })
    assert.deepEqual((initialize.json?.result as { capabilities?: unknown } | undefined)?.capabilities, EXTENSION)
    const session: Record<string, string> = {}
    if (initialize.sessionId) session["mcp-session-id"] = initialize.sessionId
    await rawRpc(server.base, PAT, { jsonrpc: "2.0", method: "notifications/initialized" }, session)
    const list = await rawRpc(server.base, PAT, { jsonrpc: "2.0", id: 2, method: "skills/list" }, session)
    assert.deepEqual((list.json?.result as { skills: Array<{ uri: string }> })?.skills.map(skill => skill.uri).sort(), SKILL_URIS)
    const read = await rawRpc(server.base, PAT, { jsonrpc: "2.0", id: 3, method: "resources/read", params: { uri: "skill://polarion-query-syntax/SKILL.md" } }, session)
    assert.match(JSON.stringify(read.json?.result), /^{"contents":\[\{"uri":"skill:\/\/polarion-query-syntax\/SKILL\.md"/)
    const traversal = await rawRpc(server.base, PAT, { jsonrpc: "2.0", id: 4, method: "resources/read", params: { uri: "skill://../../package.json" } }, session)
    assert.ok(traversal.json?.error, "traversal must fail")
    assert.doesNotMatch(JSON.stringify(traversal.json), /name: polarion/)
  } finally { await server.close() }
})

test("HTTP, modern client: SkillsClient over Streamable HTTP", async () => {
  const server = await httpApp()
  const c = new Client({ name: "skills-e2e-modern", version: "1" })
  const host = new SkillsClient(c)
  try {
    await c.connect(new StreamableHTTPClientTransport(new URL(`${server.base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${PAT}` } } }))
    const { skills } = await host.list()
    assert.equal(skills.length, SKILL_URIS.length)
    assert.ok((await host.get("skill://requirement-authoring/SKILL.md")).skill.frontmatter.name === "requirement-authoring")
  } finally { await c.close(); await server.close() }
})

test("HTTP: no token and a wrong token get no skill content", async () => {
  const server = await httpApp()
  try {
    for (const token of ["", "wrong-token"]) {
      const list = await rawRpc(server.base, token, { jsonrpc: "2.0", id: 1, method: "skills/list" })
      assert.equal(list.status, 401, token)
      assert.equal(JSON.stringify(list.json?.result), undefined)
      const read = await rawRpc(server.base, token, { jsonrpc: "2.0", id: 2, method: "resources/read", params: { uri: SKILL_URIS[0] } })
      assert.equal(read.status, 401, token)
      assert.doesNotMatch(JSON.stringify(read.json), /name: polarion/)
      const directory = await rawRpc(server.base, token, { jsonrpc: "2.0", id: 3, method: "resources/directory/read", params: { uri: "skill://polarion-query-syntax" } })
      assert.equal(directory.status, 401, token)
      assert.doesNotMatch(JSON.stringify(directory.json), /SKILL\.md/)
    }
  } finally { await server.close() }
})

test("old v1 SDK client over stdio keeps reading the polarion guides alongside the skills", async () => {
  const stdio = await connectStdio(stdioEnv(fake.base))
  try {
    const resources = await stdio.client.listResources()
    assert.ok(resources.resources.some(resource => resource.uri === GUIDE_URI))
    for (const uri of SKILL_URIS) assert.ok(resources.resources.some(resource => resource.uri === uri), uri)
    const guide = await stdio.client.readResource({ uri: GUIDE_URI })
    assert.match((guide.contents[0] as { text: string }).text, /query syntax \(Lucene\)/)
  } finally { await stdio.close() }
})
