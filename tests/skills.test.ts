/**
 * Skills over MCP (SEP-2640): the bundled plugin skills are served through the
 * SDK's skills extension. Offline tests over in-memory transports; transport
 * and entry-point coverage lives in tests/e2e/skills.test.ts.
 */

import test from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"

import { createPolarionServer } from "../src/server.js"
import { bundledSkillsDir, loadBundledSkills } from "../src/skills.js"
import { listPolarionResources } from "../src/polarion.js"

const SKILL_URIS = ["skill://polarion-query-syntax/SKILL.md", "skill://requirement-authoring/SKILL.md", "skill://traceability-audit/SKILL.md"]

/** Minimal raw JSON-RPC client side, so old-era requests need no client SDK. */
async function rawSession(server: ReturnType<typeof createPolarionServer>, protocolVersion = "2025-06-18") {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
  await server.connect(serverSide)
  let nextId = 0
  const pending = new Map<number, (response: { result?: any; error?: { code: number; message: string; data?: unknown } }) => void>()
  const responseFor = (id: number) => new Promise<{ result?: any; error?: { code: number; message: string; data?: unknown } }>(resolve => pending.set(id, resolve))
  clientSide.onmessage = message => {
    if ("id" in message && typeof message.id === "number" && pending.has(message.id)) {
      pending.get(message.id)!(message as { result?: any; error?: { code: number; message: string } })
      pending.delete(message.id)
    }
  }
  const rpc = async (method: string, params?: Record<string, unknown>, id?: number) => {
    const requestId = id ?? ++nextId
    // Register the response handler before sending: InMemoryTransport delivers
    // synchronously, so a handler attached after the send would miss the reply.
    const response = responseFor(requestId)
    await clientSide.send({ jsonrpc: "2.0", method, params, id: requestId })
    return await response
  }
  const initialize = await rpc("initialize", { protocolVersion, capabilities: {}, clientInfo: { name: "skills-test", version: "0" } }, 1)
  await clientSide.send({ jsonrpc: "2.0", method: "notifications/initialized" })
  return {
    initializeCapabilities: initialize.result?.capabilities,
    rpc: (method: string, params?: Record<string, unknown>) => rpc(method, params),
    close: async () => { await clientSide.close(); await server.close() },
  }
}

test("loadBundledSkills loads the three bundled plugin skills", async () => {
  const warnings: string[] = []
  const skills = await loadBundledSkills(message => warnings.push(message))
  assert.equal(warnings.length, 0)
  assert.deepEqual(skills?.entries.map(entry => entry.uri).sort(), SKILL_URIS)
})

test("a missing skills folder logs one warning and yields no catalog", async () => {
  const warnings: string[] = []
  const skills = await loadBundledSkills(message => warnings.push(message), "does-not-exist/skills")
  assert.equal(skills, undefined)
  assert.equal(warnings.length, 1)
})

test("without a catalog the server starts unchanged: bare capabilities and no skill URIs", async () => {
  const session = await rawSession(createPolarionServer())
  try {
    assert.deepEqual(session.initializeCapabilities, { tools: {}, resources: {}, prompts: {} })
    const resources = await session.rpc("resources/list")
    assert.deepEqual(resources.result.resources.map((resource: { uri: string }) => resource.uri), listPolarionResources().map(resource => resource.uri))
    const templates = await session.rpc("resources/templates/list")
    assert.deepEqual(templates.result.resourceTemplates.map((template: { uriTemplate: string }) => template.uriTemplate), [
      "polarion://project/{projectId}/workitem/{workItemId}",
      "polarion://project/{projectId}/document/{spaceId}/{documentName}",
      "polarion://project/{projectId}",
    ])
    assert.deepEqual((await session.rpc("skills/list")).error?.code, -32601)
  } finally { await session.close() }
})

test("with a catalog: exact capabilities, skills/list, skills/get and SKILL.md reads", async () => {
  const skills = await loadBundledSkills(() => undefined)
  const session = await rawSession(createPolarionServer({ skills }))
  try {
    assert.deepEqual(session.initializeCapabilities, {
      tools: {}, resources: {}, prompts: {},
      extensions: { "io.modelcontextprotocol/skills": { directoryRead: true } },
    })

    const list = await session.rpc("skills/list")
    assert.deepEqual(list.result.skills.map((skill: { uri: string }) => skill.uri).sort(), SKILL_URIS)

    const get = await session.rpc("skills/get", { uri: SKILL_URIS[0] })
    assert.equal(get.result.skill.frontmatter.name, "polarion-query-syntax")

    for (const uri of SKILL_URIS) {
      const read = await session.rpc("resources/read", { uri })
      assert.equal(read.error, undefined, uri)
      const content = read.result.contents[0]
      assert.equal(content.mimeType, "text/markdown")
      assert.match(content.text, /^---\nname: /)
    }

    // resources/list keeps today's entries and adds the three SKILL.md files.
    const resources = await session.rpc("resources/list")
    const uris = resources.result.resources.map((resource: { uri: string }) => resource.uri)
    for (const guide of listPolarionResources()) assert.ok(uris.includes(guide.uri), guide.uri)
    for (const uri of SKILL_URIS) assert.ok(uris.includes(uri), uri)

    // templates/list keeps the three polarion templates (in today's order, after
    // the skill template attach registered first); the skill template is extra.
    const templates = await session.rpc("resources/templates/list")
    const uriTemplates = templates.result.resourceTemplates.map((template: { uriTemplate: string; name: string }) => template.uriTemplate)
    assert.deepEqual(uriTemplates.filter((template: string) => template.startsWith("polarion://")), [
      "polarion://project/{projectId}/workitem/{workItemId}",
      "polarion://project/{projectId}/document/{spaceId}/{documentName}",
      "polarion://project/{projectId}",
    ])
    assert.ok(uriTemplates.includes("skill://{+path}"))
  } finally { await session.close() }
})

test("unknown skill URIs and path traversal attempts are errors, never file content", async () => {
  const skills = await loadBundledSkills(() => undefined)
  const session = await rawSession(createPolarionServer({ skills }))
  try {
    const badUris = ["skill://nope/SKILL.md", "skill://../../package.json", "skill://%2e%2e/package.json", "skill://polarion-query-syntax/../../../package.json"]
    for (const uri of badUris) {
      const read = await session.rpc("resources/read", { uri })
      assert.ok(read.error, `resources/read ${uri} must fail`)
      assert.equal(read.result, undefined)
      const get = await session.rpc("skills/get", { uri })
      assert.ok(get.error, `skills/get ${uri} must fail`)
      assert.equal(get.result, undefined)
    }
    // The real skill content is still served, so the assertions above mean something.
    const read = await session.rpc("resources/read", { uri: SKILL_URIS[0] })
    assert.equal(read.error, undefined)
  } finally { await session.close() }
})

test("the skills folder never comes from outside the server's own package", () => {
  const outer = mkdtempSync(path.join(os.tmpdir(), "polarion-skills-"))
  try {
    mkdirSync(path.join(outer, "plugin", "skills"), { recursive: true })
    writeFileSync(path.join(outer, "package.json"), "{}")
    const own = path.join(outer, "node_modules", "polarion-mcp")
    mkdirSync(path.join(own, "build"), { recursive: true })
    writeFileSync(path.join(own, "package.json"), "{}")
    assert.equal(bundledSkillsDir(path.join(own, "build")), path.join(own, "plugin", "skills"))
  } finally { rmSync(outer, { recursive: true, force: true }) }
})

test("project resource URIs with commas still match their template", async () => {
  const session = await rawSession(createPolarionServer({ apiBaseUrl: "http://127.0.0.1:9/polarion/rest/v1" }))
  try {
    for (const uri of ["polarion://project/a,b", "polarion://project/P/workitem/P-1,P-2", "polarion://project/P/document/Sp,ace/Reqs, v2"]) {
      const read = await session.rpc("resources/read", { uri })
      // Nothing listens on that port: any outcome but "not found" means the handler took the URI.
      assert.doesNotMatch(JSON.stringify(read), /Resource not found/, uri)
    }
    const nested = await session.rpc("resources/read", { uri: "polarion://project/P/other/x" })
    assert.match(nested.error?.message ?? "", /Resource not found/)
  } finally { await session.close() }
})
