/**
 * Skills over MCP (SEP-2640): the bundled plugin skills are served through the
 * SDK's skills extension. Offline tests over in-memory transports; transport
 * and entry-point coverage lives in tests/e2e/skills.test.ts.
 */

import test from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"

import { createPolarionServer } from "../src/server.js"
import { bundledSkillsDir, loadBundledSkills } from "../src/skills.js"
import { listPolarionResources } from "../src/polarion.js"
import { toolDefinitionMap } from "../src/tools.js"

const SKILL_URIS = [
  "skill://polarion-query-syntax/SKILL.md",
  "skill://requirement-authoring/SKILL.md",
  "skill://traceability-audit/SKILL.md",
  "skill://document-review/SKILL.md",
  "skill://test-management/SKILL.md",
  "skill://safe-writes/SKILL.md",
  "skill://work-item-and-document-editing/SKILL.md",
  "skill://workflow-actions-and-status/SKILL.md",
  "skill://reporting-and-bulk-queries/SKILL.md",
]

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

test("loadBundledSkills loads the bundled plugin skills", async () => {
  const warnings: string[] = []
  const skills = await loadBundledSkills(message => warnings.push(message))
  assert.equal(warnings.length, 0)
  assert.deepEqual(skills?.entries.map(entry => entry.uri).sort(), SKILL_URIS.slice().sort())
})

test("a missing skills folder logs one warning and yields no catalog", async () => {
  const warnings: string[] = []
  const skills = await loadBundledSkills(message => warnings.push(message), "does-not-exist/skills")
  assert.equal(skills, undefined)
  assert.equal(warnings.length, 1)
})

test("a skills folder without a single valid skill yields no catalog and one single-line warning", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "polarion-skills-"))
  try {
    const empty = path.join(root, "empty")
    const broken = path.join(root, "broken")
    mkdirSync(empty)
    for (const name of ["one", "two"]) {
      mkdirSync(path.join(broken, name), { recursive: true })
      writeFileSync(path.join(broken, name, "SKILL.md"), "no frontmatter\n")
    }
    for (const dir of [empty, broken, path.join(root, "missing")]) {
      const warnings: string[] = []
      assert.equal(await loadBundledSkills(message => warnings.push(message), dir), undefined, dir)
      assert.equal(warnings.length, 1, dir)
      assert.doesNotMatch(warnings[0], /[\r\n]/, dir)
      assert.match(warnings[0], /starting without the skills extension/, dir)
    }
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test("one broken skill is reported and the valid ones are still served", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "polarion-skills-"))
  try {
    mkdirSync(path.join(root, "good"))
    writeFileSync(path.join(root, "good", "SKILL.md"), "---\nname: good\ndescription: A valid skill.\n---\nBody\n")
    mkdirSync(path.join(root, "bad"))
    writeFileSync(path.join(root, "bad", "SKILL.md"), "no frontmatter\n")
    const warnings: string[] = []
    const skills = await loadBundledSkills(message => warnings.push(message), root)
    assert.deepEqual(skills?.entries.map(entry => entry.uri), ["skill://good/SKILL.md"])
    assert.equal(warnings.length, 1)
    assert.match(warnings[0], /^Skill warning \(bad/)
    assert.doesNotMatch(warnings[0], /[\r\n]/)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

// Argument and response-field names that appear backticked in skill bodies but
// are not tools; everything else camelCase in backticks must exist in src/tools.ts.
const NON_TOOL_TOKENS = new Set([
  "changeTypeTo", "documentName", "projectId", "spaceId", "unavailableReason", "workItemId", "workflowAction",
])

/** Extracts the tool names a skill mentions in backticks: camelCase identifiers with an uppercase letter. */
function toolReferencesIn(markdown: string): string[] {
  const tokens = [...markdown.matchAll(/`([^`\n]+)`/g)].map(match => match[1]!)
  return [...new Set(tokens.filter(token => /^[a-z][a-z0-9]*[A-Z][a-zA-Z0-9]*$/.test(token) && !NON_TOOL_TOKENS.has(token)))]
}

function assertKnownToolReferences(markdown: string, label: string) {
  for (const token of toolReferencesIn(markdown)) {
    assert.ok(toolDefinitionMap.has(token), `${label}: backticked name "${token}" is not a tool in src/tools.ts`)
  }
}

test("every bundled skill has valid frontmatter, stays short and only names real tools", () => {
  const dir = bundledSkillsDir()
  const names = readdirSync(dir).filter(name => !name.startsWith(".")).sort()
  assert.deepEqual(names.map(name => `skill://${name}/SKILL.md`), SKILL_URIS.slice().sort())
  for (const name of names) {
    const text = readFileSync(path.join(dir, name, "SKILL.md"), "utf8")
    const frontmatter = text.match(/^---\r?\nname: ([^\r\n]+)\r?\ndescription: ([^\r\n]+)\r?\n---/)
    assert.ok(frontmatter, `${name}: frontmatter with name and description`)
    assert.equal(frontmatter[1], name, `${name}: frontmatter name matches the folder`)
    assert.ok(frontmatter[2]!.length > 0 && frontmatter[2]!.length <= 200, `${name}: description is 1 to 200 characters`)
    assert.ok(text.split(/\r?\n/).length < 60, `${name}: SKILL.md stays under 60 lines`)
    assertKnownToolReferences(text, name)
  }
})

test("skill digests are stable and match the served SKILL.md bytes", async () => {
  const first = await loadBundledSkills(() => undefined)
  const second = await loadBundledSkills(() => undefined)
  assert.deepEqual(second?.entries, first?.entries)
  for (const entry of first?.entries ?? []) {
    const name = entry.uri.slice("skill://".length).split("/")[0]
    const bytes = readFileSync(path.join(bundledSkillsDir(), name, "SKILL.md"))
    const resource = entry.resources[0] as { digest: string; size: number }
    assert.equal(resource.digest, `sha256:${createHash("sha256").update(bytes).digest("hex")}`)
    assert.equal(resource.size, bytes.byteLength)
  }
})

test("the tool reference checker accepts real tools and rejects a fake name", () => {
  assert.doesNotThrow(() => assertKnownToolReferences("Use `getWorkItems` and `patchWorkItem` here.", "valid"))
  assert.throws(() => assertKnownToolReferences("Use `getFakeWorkItems` here.", "invalid"), /not a tool in src\/tools\.ts/)
})

test("tool filters keep the bundled skills listed next to the allowed guides", async () => {
  const skills = await loadBundledSkills(() => undefined)
  for (const filter of [{ readOnly: true }, { allow: new Set(["getProject"]) }]) {
    const session = await rawSession(createPolarionServer({ skills, filter }))
    try {
      const resources = await session.rpc("resources/list")
      const uris: string[] = resources.result.resources.map((resource: { uri: string }) => resource.uri)
      assert.deepEqual(uris.filter(uri => uri.startsWith("skill://")).sort(), SKILL_URIS.slice().sort())
    } finally { await session.close() }
  }
})

test("resources/directory/read lists a skill folder and never leaves the skills folder", async () => {
  const skills = await loadBundledSkills(() => undefined)
  const session = await rawSession(createPolarionServer({ skills }))
  try {
    const own = await session.rpc("resources/directory/read", { uri: "skill://polarion-query-syntax" })
    assert.deepEqual(own.result.resources.map((resource: { uri: string }) => resource.uri), ["skill://polarion-query-syntax/SKILL.md"])
    for (const uri of ["skill://..", "skill://../..", "skill://%2e%2e", "skill://polarion-query-syntax/%2e%2e/%2e%2e/src", "skill://polarion-query-syntax/../../package.json", "file:///etc"]) {
      const read = await session.rpc("resources/directory/read", { uri })
      assert.ok(read.error, `resources/directory/read ${uri} must fail`)
      assert.equal(read.result, undefined)
    }
    // Node versions normalise trailing dot segments differently (22: the skill
    // folder itself, 26: not found). Neither may ever climb above the skill.
    for (const uri of ["skill://polarion-query-syntax/..", "skill://polarion-query-syntax/../.."]) {
      const read = await session.rpc("resources/directory/read", { uri })
      if (read.error) continue
      assert.deepEqual(read.result.resources.map((resource: { uri: string }) => resource.uri), ["skill://polarion-query-syntax/SKILL.md"], uri)
    }
  } finally { await session.close() }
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
    assert.deepEqual(list.result.skills.map((skill: { uri: string }) => skill.uri).sort(), SKILL_URIS.slice().sort())

    const get = await session.rpc("skills/get", { uri: SKILL_URIS[0] })
    assert.equal(get.result.skill.frontmatter.name, "polarion-query-syntax")

    for (const uri of SKILL_URIS) {
      const read = await session.rpc("resources/read", { uri })
      assert.equal(read.error, undefined, uri)
      const content = read.result.contents[0]
      assert.equal(content.mimeType, "text/markdown")
      assert.match(content.text, /^---\nname: /)
    }

    // resources/list keeps today's entries and adds every SKILL.md file.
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
