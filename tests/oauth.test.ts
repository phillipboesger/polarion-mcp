import test from "node:test"
import assert from "node:assert/strict"
import type { AddressInfo } from "node:net"
import { createServer } from "node:http"
import { createHash, randomBytes } from "node:crypto"

import { createMcpHttpApp } from "../src/mcp-http-server.js"

const PUBLIC_URL = "http://127.0.0.1"
const VALID_PAT = "a-real-looking-polarion-pat"

/** Starts the app with the OAuth login enabled and a stubbed Polarion check. */
async function startApp(extra: Partial<Parameters<typeof createMcpHttpApp>[0]> = {}) {
  const { app, closeAllSessions } = createMcpHttpApp({
    publicUrl: new URL(PUBLIC_URL),
    validateToken: async (token) => token === VALID_PAT,
    ...extra,
  })
  const server = app.listen(0, "127.0.0.1")
  await new Promise<void>((resolve) => server.once("listening", () => resolve()))
  const { port } = server.address() as AddressInfo
  const base = `http://127.0.0.1:${port}`
  const stop = async () => {
    await closeAllSessions()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
  return { base, stop }
}

/** Registers a client and opens the login page, returning its login_id. */
async function beginLogin(base: string, scope?: string) {
  const registration = await fetch(`${base}/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_name: "Test Client", redirect_uris: ["https://client.example/callback"], token_endpoint_auth_method: "none" }),
  })
  assert.equal(registration.status, 201)
  const { client_id } = (await registration.json()) as { client_id: string }

  const verifier = randomBytes(32).toString("base64url")
  const challenge = createHash("sha256").update(verifier).digest("base64url")
  const authorize = new URL(`${base}/authorize`)
  authorize.searchParams.set("response_type", "code")
  authorize.searchParams.set("client_id", client_id)
  authorize.searchParams.set("redirect_uri", "https://client.example/callback")
  authorize.searchParams.set("code_challenge", challenge)
  authorize.searchParams.set("code_challenge_method", "S256")
  authorize.searchParams.set("state", "state-123")
  if (scope !== undefined) authorize.searchParams.set("scope", scope)

  const page = await fetch(authorize, { redirect: "manual" })
  assert.equal(page.status, 200)
  const html = await page.text()
  const loginId = /name="login_id" value="([^"]+)"/.exec(html)?.[1]
  assert.ok(loginId, "login page should carry a login_id")
  return { clientId: client_id, verifier, loginId: loginId as string, html }
}

test("an unauthenticated /mcp request points the client at this server's login", async () => {
  const { base, stop } = await startApp()
  try {
    const res = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
    })
    assert.equal(res.status, 401)
    assert.equal(res.headers.get("www-authenticate"), `Bearer resource_metadata="${PUBLIC_URL}/.well-known/oauth-protected-resource/mcp"`)
  } finally {
    await stop()
  }
})

test("a rejected bearer gets an invalid_token Bearer challenge", async () => {
  const { base, stop } = await startApp()
  try {
    const res = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: "Bearer rejected-pat" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
    })
    assert.equal(res.status, 401)
    assert.equal(res.headers.get("www-authenticate"), `Bearer error="invalid_token", error_description="The access token is invalid or expired", resource_metadata="${PUBLIC_URL}/.well-known/oauth-protected-resource/mcp"`)
  } finally {
    await stop()
  }
})

test("the login page asks for a Polarion token and names the client that sent the user there", async () => {
  const { base, stop } = await startApp()
  try {
    const { html } = await beginLogin(base)
    assert.match(html, /Personal Access Token/)
    assert.match(html, /Test Client/)
  } finally {
    await stop()
  }
})

test("a token Polarion rejects does not end the login, it re-asks with the reason", async () => {
  const { base, stop } = await startApp()
  try {
    const { loginId } = await beginLogin(base)
    const res = await fetch(`${base}/polarion-login`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ login_id: loginId, token: "not-a-valid-pat" }),
      redirect: "manual",
    })
    assert.equal(res.status, 400)
    const html = await res.text()
    assert.match(html, /did not accept that token/)
    assert.match(html, /name="login_id"/, "the user must be able to try again")
  } finally {
    await stop()
  }
})

test("a valid Polarion token completes the login and the issued access token authenticates MCP calls as that user", async () => {
  const { base, stop } = await startApp()
  try {
    const { clientId, verifier, loginId } = await beginLogin(base)

    const submitted = await fetch(`${base}/polarion-login`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ login_id: loginId, token: VALID_PAT }),
      redirect: "manual",
    })
    assert.equal(submitted.status, 302)
    const redirect = new URL(submitted.headers.get("location") as string)
    assert.equal(redirect.searchParams.get("state"), "state-123")
    const code = redirect.searchParams.get("code")
    assert.ok(code, "a completed login must hand back an authorization code")

    const tokenRes = await fetch(`${base}/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: code as string,
        client_id: clientId,
        code_verifier: verifier,
        redirect_uri: "https://client.example/callback",
      }),
    })
    assert.equal(tokenRes.status, 200)
    const tokens = (await tokenRes.json()) as { access_token: string }
    assert.ok(tokens.access_token)
    assert.notEqual(tokens.access_token, VALID_PAT, "the Polarion PAT must never be handed to the client")

    const initRes = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${tokens.access_token}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "node-test", version: "1.0" } },
      }),
    })
    assert.equal(initRes.status, 200)
  } finally {
    await stop()
  }
})

/** Completes register -> authorize -> login and redeems the code, returning the token response. */
async function loginTokens(base: string, scope?: string) {
  const { clientId, verifier, loginId } = await beginLogin(base, scope)
  const submitted = await fetch(`${base}/polarion-login`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ login_id: loginId, token: VALID_PAT }),
    redirect: "manual",
  })
  const code = new URL(submitted.headers.get("location") as string).searchParams.get("code") as string
  const res = await fetch(`${base}/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code, client_id: clientId, code_verifier: verifier, redirect_uri: "https://client.example/callback" }),
  })
  return (await res.json()) as { access_token: string; scope: string }
}

test("the auth scheme is case-insensitive (RFC 7235): bearer and BEARER work like Bearer", async () => {
  const { base, stop } = await startApp()
  try {
    const { access_token } = await loginTokens(base)
    for (const scheme of ["bearer", "BEARER", "Bearer\t"]) {
      const res = await fetch(`${base}/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `${scheme} ${access_token}`.replace("\t ", "\t") },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } }),
      })
      assert.equal(res.status, 200, JSON.stringify(scheme))
    }
  } finally {
    await stop()
  }
})

test("a client that asks for no scope gets the polarion scope, not an empty one", async () => {
  const { base, stop } = await startApp()
  try {
    assert.equal((await loginTokens(base)).scope, "polarion")
  } finally {
    await stop()
  }
})

test("authorization drops requested scopes that the server does not support", async () => {
  const { base, stop } = await startApp()
  try {
    assert.equal((await loginTokens(base, "polarion unknown.scope")).scope, "polarion")
  } finally {
    await stop()
  }
})

test("an unknown-only requested scope falls back to the supported default", async () => {
  const { base, stop } = await startApp()
  try {
    assert.equal((await loginTokens(base, "unknown.scope")).scope, "polarion")
  } finally {
    await stop()
  }
})

test("the login page cannot be framed, so its return-host warning cannot be hidden", async () => {
  const { base, stop } = await startApp()
  try {
    const registration = await fetch(`${base}/register`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: "C", redirect_uris: ["https://client.example/callback"], token_endpoint_auth_method: "none" }),
    })
    const { client_id } = (await registration.json()) as { client_id: string }
    const url = new URL(`${base}/authorize`)
    for (const [k, v] of Object.entries({ response_type: "code", client_id, redirect_uri: "https://client.example/callback", code_challenge: "x".repeat(43), code_challenge_method: "S256" })) url.searchParams.set(k, v)
    const page = await fetch(url, { redirect: "manual" })
    assert.equal(page.headers.get("x-frame-options"), "DENY")
    assert.match(page.headers.get("content-security-policy") ?? "", /frame-ancestors 'none'/)
  } finally {
    await stop()
  }
})

test("/health does not disclose the internal Polarion URL", async () => {
  const { base, stop } = await startApp()
  try {
    const body = (await (await fetch(`${base}/health`)).json()) as Record<string, unknown>
    assert.equal(body.status, "ok")
    assert.equal("apiBaseUrl" in body, false)
  } finally {
    await stop()
  }
})


test("read OAuth sessions cannot be widened or reused by a write caller", async () => {
  const { base, stop } = await startApp()
  try {
    const read = await loginTokens(base, "polarion:read")
    const write = await loginTokens(base, "polarion:write")
    assert.equal(read.scope, "polarion:read")
    assert.equal(write.scope, "polarion:write")
    const headers = { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${read.access_token}`, "X-MCP-Readonly": "false" }
    const init = await fetch(`${base}/mcp`, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } }) })
    assert.equal(init.status, 200)
    const session = init.headers.get("mcp-session-id") as string
    assert.ok(session)
    const reused = await fetch(`${base}/mcp`, { method: "POST", headers: { ...headers, authorization: `Bearer ${write.access_token}`, "mcp-session-id": session }, body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }) })
    assert.equal(reused.status, 404)
    const reusedPat = await fetch(`${base}/mcp`, { method: "POST", headers: { ...headers, authorization: `Bearer ${VALID_PAT}`, "mcp-session-id": session }, body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list" }) })
    assert.equal(reusedPat.status, 404)
    const forged = await fetch(`${base}/mcp`, { method: "POST", headers: { ...headers, authorization: `Bearer ${read.access_token.slice(0, -1)}!` }, body: "{}" })
    assert.equal(forged.status, 401)
  } finally { await stop() }
})


test("read OAuth callers cannot execute writes in full or code mode", async () => {
  const methods: string[] = []
  const upstream = createServer((req, res) => { methods.push(req.method ?? ""); res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ data: [] })) })
  await new Promise<void>(resolve => upstream.listen(0, "127.0.0.1", resolve))
  const oldMode = process.env.MCP_MODE
  const audited: string[] = []
  try {
    for (const [mode, protocol] of [["full", "2025-06-18"], ["code", "2025-06-18"], ["full", "2026-07-28"]]) {
      process.env.MCP_MODE = mode
      const { base, stop } = await startApp({ apiBaseUrl: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`, extensions: { auditSink: { record: event => { audited.push(`${event.tool}:${event.outcome}`) } } } })
      try {
        const token = await loginTokens(base, "polarion:read")
        const headers = { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token.access_token}`, "X-MCP-Readonly": "false", "MCP-Protocol-Version": protocol }
        const init = await fetch(`${base}/mcp`, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: protocol, capabilities: {}, clientInfo: { name: "test", version: "1" } } }) })
        const session = init.headers.get("mcp-session-id") as string
        if (protocol !== "2026-07-28") assert.ok(session)
        const request = async (id: number, method: string, params: object = {}) => {
          const response = await fetch(`${base}/mcp`, { method: "POST", headers: { ...headers, ...(session ? { "mcp-session-id": session } : {}), ...(protocol === "2026-07-28" ? { "mcp-method": method, ...(method === "tools/call" ? { "mcp-name": String((params as { name?: string }).name) } : {}) } : {}) }, body: JSON.stringify({ jsonrpc: "2.0", id, method, params: { ...params, ...(protocol === "2026-07-28" ? { _meta: { "io.modelcontextprotocol/protocolVersion": protocol, "io.modelcontextprotocol/clientCapabilities": {}, "io.modelcontextprotocol/clientInfo": { name: "test", version: "1" } } } : {}) } }) })
          const body = await response.text()
          const line = body.split("\n").find(value => value.startsWith("data:"))
          return JSON.parse(line ? line.slice(5) : body)
        }
        const list = await request(2, "tools/list")
        assert.equal(JSON.stringify(list).includes('"name":"patchWorkItems"'), false)
        if (mode === "full") {
          const call = await request(3, "tools/call", { name: "patchWorkItems", arguments: { projectId: "P", requestBody: { data: [{ type: "workitems", id: "P/A-1", attributes: { title: "x" } }] } } })
          assert.equal(call.result?.content?.[0]?.text, "Error: Read-only caller cannot invoke write tools.")
          assert.ok(audited.includes("patchWorkItems:denied"))
        } else {
          const search = await request(3, "tools/call", { name: "search", arguments: { query: "patchWorkItems" } })
          assert.equal(JSON.stringify(search).includes('"name":"patchWorkItems"'), false)
          const call = await request(4, "tools/call", { name: "execute", arguments: { code: 'return await polarion.patchWorkItems({projectId:"P", requestBody:{data:[{type:"workitems", id:"P/A-1", attributes:{title:"x"}}]}})' } })
          assert.match(JSON.stringify(call), /patchWorkItems|not a function|error/i)
        }
      } finally { await stop() }
    }
    assert.deepEqual(methods.filter(method => method !== "GET"), [])
  } finally {
    if (oldMode === undefined) delete process.env.MCP_MODE; else process.env.MCP_MODE = oldMode
    await new Promise<void>(resolve => upstream.close(() => resolve()))
  }
})


test("authorize rejects malformed and repeated Polarion scopes", async () => {
  const { base, stop } = await startApp()
  try {
    const registration = await fetch(`${base}/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "Scope test", redirect_uris: ["https://client.example/callback"], token_endpoint_auth_method: "none" }) })
    const { client_id } = await registration.json() as { client_id: string }
    for (const scope of ["POLARION:READ", "polarion:readonly", "polarion:read,", "polarion:read\tpolarion:bad"]) {
      const url = new URL(`${base}/authorize`)
      for (const [k, v] of Object.entries({ response_type: "code", client_id, redirect_uri: "https://client.example/callback", code_challenge: "x".repeat(43), code_challenge_method: "S256", scope })) url.searchParams.set(k, v)
      const response = await fetch(url, { redirect: "manual" })
      assert.match(`${response.headers.get("location")} ${await response.text()}`, /invalid_scope/)
    }
    const url = new URL(`${base}/authorize?scope=polarion%3Aread&scope=polarion%3Awrite`)
    const response = await fetch(url, { redirect: "manual" })
    assert.match(`${response.headers.get("location")} ${await response.text()}`, /invalid_scope/)
  } finally { await stop() }
})
