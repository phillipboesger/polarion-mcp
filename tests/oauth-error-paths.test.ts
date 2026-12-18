// Error paths of PolarionOAuthProvider, pinned by exact OAuth error class, `errorCode` and message.
// Mutation testing showed that the earlier tests only checked that a call rejected, so a mutated
// message (for example an empty string) survived. Each assertion here fails on a changed message.
import test, { mock } from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { InvalidClientMetadataError, InvalidGrantError, InvalidRequestError, InvalidScopeError, InvalidTokenError, ServerError } from "@modelcontextprotocol/server-legacy/auth"
import type { OAuthClientInformationFull } from "@modelcontextprotocol/sdk/shared/auth.js"

import { PolarionOAuthProvider, formatTokenDiagnostic, parseRedirectAllowlist, type TokenCheck } from "../src/oauth.js"
import { Sealer } from "../src/sealed.js"

const SECRET = "oauth-error-paths-secret-long-enough-0123456789"
const REDIRECT = "https://client.example/callback"
const GPT_CALLBACK = "https://chatgpt.com/aip/g-x/oauth/callback"
const RESOURCE = "https://mcp.example/mcp"
const CHALLENGE = createHash("sha256").update("verifier").digest("base64url")
// Whole seconds, so sealed `iat`/`exp` values line up with the mocked clock.
const ALIGNED = 1_800_000_000_000
const DAY = 24 * 60 * 60 * 1000

type OAuthErrorClass = new (message: string) => Error

function checkOAuthError(err: unknown, ErrorClass: OAuthErrorClass, errorCode: string, message: string): true {
  assert.ok(err instanceof ErrorClass, `expected ${ErrorClass.name}, got ${String(err)}`)
  assert.equal((err as unknown as { errorCode: string }).errorCode, errorCode)
  assert.equal((err as Error).message, message)
  return true
}

/** Asserts the rejection's class, `errorCode` and exact message. */
async function assertOAuthError(promise: Promise<unknown>, ErrorClass: OAuthErrorClass, errorCode: string, message: string) {
  await assert.rejects(promise, (err: unknown) => checkOAuthError(err, ErrorClass, errorCode, message))
}

/** Same as assertOAuthError, for a synchronous call that throws. */
function assertThrowsOAuthError(fn: () => unknown, ErrorClass: OAuthErrorClass, errorCode: string, message: string) {
  assert.throws(fn, (err: unknown) => checkOAuthError(err, ErrorClass, errorCode, message))
}

function makeProvider(validate: () => Promise<TokenCheck> | TokenCheck = async () => true, options: { allowlist?: string[]; refreshTtl?: number; resource?: string } = {}) {
  return new PolarionOAuthProvider(
    "https://polarion.example",
    new Sealer(SECRET),
    async (token: string) => { void token; return validate() },
    options.allowlist ?? [],
    options.refreshTtl,
    options.resource,
  )
}

async function registerClient(provider: PolarionOAuthProvider, name: string, redirectUri = REDIRECT): Promise<OAuthClientInformationFull> {
  return provider.clientsStore.registerClient!({
    client_name: name,
    redirect_uris: [redirectUri],
    token_endpoint_auth_method: "none" as const,
    grant_types: ["authorization_code"],
    response_types: ["code"],
  })
}

/** Runs authorize and the Polarion login, returning the one-time MCP authorization code. */
async function loginCode(
  provider: PolarionOAuthProvider,
  client: OAuthClientInformationFull,
  options: { scopes?: string[]; resource?: URL; codeChallenge?: string } = {},
): Promise<string> {
  let loginId = ""
  await provider.authorize(client, {
    redirectUri: REDIRECT,
    state: "s",
    codeChallenge: options.codeChallenge ?? CHALLENGE,
    scopes: options.scopes ?? [],
    resource: options.resource,
  } as never, {
    set() {},
    send(html: string) { loginId = /name="login_id" value="([^"]+)"/.exec(html)![1] },
  } as never)
  const done = await provider.completeLogin(loginId, "pat")
  assert.equal(done.ok, true)
  if (!done.ok) throw new Error("login should issue an authorization code")
  return new URL(done.redirectTo).searchParams.get("code") as string
}

/** Starts a Custom GPT login and returns its authorization code. */
async function gptCode(provider: PolarionOAuthProvider, clientId = "gpt-client"): Promise<string> {
  let loginId = ""
  provider.authorizeGpt(clientId, GPT_CALLBACK, "gpt-state", {
    set() {},
    send(html: string) { loginId = /name="login_id" value="([^"]+)"/.exec(html)![1] },
  } as never)
  const done = await provider.completeLogin(loginId, "pat")
  assert.equal(done.ok, true)
  if (!done.ok) throw new Error("GPT login should issue an authorization code")
  return new URL(done.redirectTo).searchParams.get("code") as string
}

test("an unknown authorization code fails the PKCE lookup with invalid_grant and the exact message", async () => {
  const provider = makeProvider()
  const client = await registerClient(provider, "lookup client")
  await assertOAuthError(provider.challengeForAuthorizationCode(client, "no-such-code"), InvalidGrantError, "invalid_grant", "Invalid authorization code")
})

test("a second PKCE challenge of the same code fails and burns the code for the token exchange", async () => {
  const provider = makeProvider()
  const client = await registerClient(provider, "burn client")
  const code = await loginCode(provider, client)
  assert.equal(await provider.challengeForAuthorizationCode(client, code), CHALLENGE)
  await assertOAuthError(provider.challengeForAuthorizationCode(client, code), InvalidGrantError, "invalid_grant", "Invalid authorization code")
  await assertOAuthError(provider.exchangeAuthorizationCode(client, code, undefined, REDIRECT), InvalidGrantError, "invalid_grant", "Invalid authorization code")
})

test("the code exchange rejects a different redirect_uri with its own message and consumes the code", async () => {
  const provider = makeProvider()
  const client = await registerClient(provider, "redirect client")
  const code = await loginCode(provider, client)
  await assertOAuthError(
    provider.exchangeAuthorizationCode(client, code, undefined, "https://client.example/other"),
    InvalidGrantError, "invalid_grant", "Redirect URI does not match the authorization request",
  )
  await assertOAuthError(provider.exchangeAuthorizationCode(client, code, undefined, REDIRECT), InvalidGrantError, "invalid_grant", "Invalid authorization code")
})

test("the code exchange accepts an omitted redirect_uri and issues a bearer pair bound to the login", async () => {
  const provider = makeProvider()
  const client = await registerClient(provider, "omitted redirect client")
  const tokens = await provider.exchangeAuthorizationCode(client, await loginCode(provider, client, { scopes: ["polarion:read"] }))
  assert.equal(tokens.token_type, "Bearer")
  assert.equal(tokens.scope, "polarion:read")
  assert.ok(tokens.access_token && tokens.refresh_token)
})

test("an authorization code is refused for another client and expires after exactly 60 s", async () => {
  mock.timers.enable({ apis: ["Date"], now: ALIGNED })
  try {
    const provider = makeProvider()
    const owner = await registerClient(provider, "owner client")
    const other = await registerClient(provider, "other client")

    const foreign = await loginCode(provider, owner)
    await assertOAuthError(provider.exchangeAuthorizationCode(other, foreign, undefined, REDIRECT), InvalidGrantError, "invalid_grant", "Invalid authorization code")

    // Still redeemable at exactly its expiry instant (the check is strictly greater than).
    const atExpiry = await loginCode(provider, owner)
    mock.timers.tick(60_000)
    const tokens = await provider.exchangeAuthorizationCode(owner, atExpiry, undefined, REDIRECT)
    assert.ok(tokens.access_token)

    const late = await loginCode(provider, owner)
    mock.timers.tick(60_001)
    await assertOAuthError(provider.exchangeAuthorizationCode(owner, late, undefined, REDIRECT), InvalidGrantError, "invalid_grant", "Invalid authorization code")
  } finally { mock.timers.reset() }
})

test("the Custom GPT exchange refuses a wrong client, a wrong callback, and an MCP code, each with its message", async () => {
  const provider = makeProvider()
  const client = await registerClient(provider, "mcp client")

  const wrongClient = await gptCode(provider)
  assertThrowsOAuthError(() => provider.exchangeGptCode("other-client", wrongClient, GPT_CALLBACK), InvalidGrantError, "invalid_grant", "Invalid authorization code")
  const wrongCallback = await gptCode(provider)
  assertThrowsOAuthError(
    () => provider.exchangeGptCode("gpt-client", wrongCallback, "https://chatgpt.com/other/callback"),
    InvalidGrantError, "invalid_grant", "Redirect URI does not match the authorization request",
  )
  const mcpCode = await loginCode(provider, client)
  assertThrowsOAuthError(() => provider.exchangeGptCode("gpt-client", mcpCode, REDIRECT), InvalidGrantError, "invalid_grant", "Invalid authorization code")
  const gptOnMcp = await gptCode(provider)
  await assertOAuthError(provider.exchangeAuthorizationCode(client, gptOnMcp, undefined, GPT_CALLBACK), InvalidGrantError, "invalid_grant", "Invalid authorization code")

  const tokens = provider.exchangeGptCode("gpt-client", await gptCode(provider), GPT_CALLBACK)
  assert.ok(tokens.access_token && tokens.refresh_token)
})

test("an unknown, foreign, or wrong-audience refresh token fails with invalid_grant and the exact message", async () => {
  const provider = makeProvider()
  const client = await registerClient(provider, "refresh client")
  const other = await registerClient(provider, "refresh other")
  const tokens = await provider.exchangeAuthorizationCode(client, await loginCode(provider, client), undefined, REDIRECT)
  const invalid = "Invalid refresh token"

  await assertOAuthError(provider.exchangeRefreshToken(client, "pmcp1.r.not-a-real-token"), InvalidGrantError, "invalid_grant", invalid)
  await assertOAuthError(provider.exchangeRefreshToken(client, tokens.access_token), InvalidGrantError, "invalid_grant", invalid)
  await assertOAuthError(provider.exchangeRefreshToken(other, tokens.refresh_token!), InvalidGrantError, "invalid_grant", invalid)

  // A token issued without a resource carries an empty audience, which a resource-bound server refuses.
  const bound = makeProvider(async () => true, { resource: RESOURCE })
  await assertOAuthError(bound.exchangeRefreshToken(client, tokens.refresh_token!), InvalidGrantError, "invalid_grant", invalid)
})

test("a refresh token is valid one second before its exp and refused at exp", async () => {
  mock.timers.enable({ apis: ["Date"], now: ALIGNED })
  try {
    const provider = makeProvider(async () => true, { refreshTtl: 3600 })
    const client = await registerClient(provider, "expiry client")
    const tokens = await provider.exchangeAuthorizationCode(client, await loginCode(provider, client), undefined, REDIRECT)

    mock.timers.tick(3_600_000 - 1000)
    const renewed = await provider.exchangeRefreshToken(client, tokens.refresh_token!)
    assert.ok(renewed.access_token)

    mock.timers.tick(1000)
    await assertOAuthError(provider.exchangeRefreshToken(client, tokens.refresh_token!), InvalidGrantError, "invalid_grant", "Invalid refresh token")
  } finally { mock.timers.reset() }
})

test("a refreshed token cannot outlive the 90-day family cap, even when its own TTL is longer", async () => {
  mock.timers.enable({ apis: ["Date"], now: ALIGNED })
  try {
    const provider = makeProvider(async () => true, { refreshTtl: 60 * 24 * 60 * 60 })
    const client = await registerClient(provider, "family client")
    const first = await provider.exchangeAuthorizationCode(client, await loginCode(provider, client), undefined, REDIRECT)

    mock.timers.tick(59 * DAY)
    const second = await provider.exchangeRefreshToken(client, first.refresh_token!)
    assert.ok(second.refresh_token)

    // Day 90 from the first issue: the renewed token's own TTL would run to day 119.
    mock.timers.tick(31 * DAY)
    await assertOAuthError(provider.exchangeRefreshToken(client, second.refresh_token!), InvalidGrantError, "invalid_grant", "Invalid refresh token")
  } finally { mock.timers.reset() }
})

test("a refresh refused by Polarion carries the PAT diagnostic, and a Polarion outage is a server_error, not invalid_grant", async () => {
  let answer: TokenCheck = true
  const provider = makeProvider(() => answer)
  const client = await registerClient(provider, "pat client")
  const tokens = await provider.exchangeAuthorizationCode(client, await loginCode(provider, client), undefined, REDIRECT)

  answer = false
  await assertOAuthError(
    provider.exchangeRefreshToken(client, tokens.refresh_token!),
    InvalidGrantError, "invalid_grant",
    "[invalid_pat HTTP 401] Polarion did not accept that token. Check that you copied it completely and that it has not expired.",
  )

  answer = "forbidden"
  await assertOAuthError(
    provider.exchangeRefreshToken(client, tokens.refresh_token!),
    InvalidGrantError, "invalid_grant",
    "[permission_denied HTTP 403] Polarion recognized the token but denied access (HTTP 403). Your account may lack a license or permission to use the REST API; ask your Polarion administrator. A new token will not help.",
  )

  answer = "unavailable"
  await assertOAuthError(
    provider.exchangeRefreshToken(client, tokens.refresh_token!),
    ServerError, "server_error",
    "[network_error] Polarion could not be reached to check the token. Try again in a moment.",
  )

  // Neither failure ends the login: once Polarion answers again the same refresh token works.
  answer = true
  assert.ok((await provider.exchangeRefreshToken(client, tokens.refresh_token!)).access_token)
})

test("an access token is refused when garbage, a refresh token, or an expired token is presented", async () => {
  mock.timers.enable({ apis: ["Date"], now: ALIGNED })
  try {
    const provider = makeProvider()
    const client = await registerClient(provider, "access client")
    const tokens = await provider.exchangeAuthorizationCode(client, await loginCode(provider, client), undefined, REDIRECT)

    const live = await provider.verifyAccessToken(tokens.access_token)
    assert.equal(live.clientId, client.client_id)
    assert.equal(live.extra?.polarionToken, "pat")

    await assert.rejects(provider.verifyAccessToken("pmcp1.a.garbage"), (err: unknown) => {
      assert.ok(err instanceof InvalidTokenError)
      assert.equal((err as Error).message, "Invalid or expired access token")
      return true
    })
    // The refresh token is sealed under another kind and must not open as an access token.
    await assertOAuthError(provider.verifyAccessToken(tokens.refresh_token!), InvalidTokenError, "invalid_token", "Invalid or expired access token")

    // Valid up to one millisecond before the one-hour lifetime ends, refused at that instant.
    mock.timers.tick(60 * 60 * 1000 - 1)
    assert.ok(await provider.verifyAccessToken(tokens.access_token))
    mock.timers.tick(1)
    await assertOAuthError(provider.verifyAccessToken(tokens.access_token), InvalidTokenError, "invalid_token", "Invalid or expired access token")
  } finally { mock.timers.reset() }
})

test("authorize refuses a resource other than this server, but accepts it with a trailing slash", async () => {
  const provider = makeProvider(async () => true, { resource: RESOURCE })
  const client = await registerClient(provider, "resource client")
  const noop = { set() {}, send() {} } as never
  const params = { redirectUri: REDIRECT, state: "s", codeChallenge: CHALLENGE, scopes: [] }

  await assertOAuthError(
    provider.authorize(client, { ...params, resource: new URL("https://other.example/mcp") } as never, noop),
    InvalidRequestError, "invalid_request", "The requested resource does not match this MCP server",
  )
  await provider.authorize(client, { ...params, resource: new URL(`${RESOURCE}/`) } as never, noop)
})

test("authorize refuses an unsupported Polarion scope, matched case-insensitively, and drops unrelated scopes", async () => {
  const provider = makeProvider()
  const client = await registerClient(provider, "scope client")
  const noop = { set() {}, send() {} } as never
  const params = { redirectUri: REDIRECT, state: "s", codeChallenge: CHALLENGE }

  await assertOAuthError(provider.authorize(client, { ...params, scopes: ["polarion:admin"] } as never, noop), InvalidScopeError, "invalid_scope", "Unsupported Polarion scope")
  await assertOAuthError(provider.authorize(client, { ...params, scopes: ["Polarion:Write"] } as never, noop), InvalidScopeError, "invalid_scope", "Unsupported Polarion scope")
  assertThrowsOAuthError(() => provider.authorizeGpt("gpt-client", GPT_CALLBACK, "s", noop, "POLARION:READ extra"), InvalidScopeError, "invalid_scope", "Unsupported Polarion scope")

  // Scopes are split on whitespace; a non-Polarion scope is dropped rather than refused.
  const tokens = await provider.exchangeAuthorizationCode(client, await loginCode(provider, client, { scopes: ["openid polarion:read"] }), undefined, REDIRECT)
  assert.equal(tokens.scope, "polarion:read")
})

test("client registration refuses a redirect URI off the allowlist, logs it, and accepts an allowed one", async () => {
  const warnings: string[] = []
  const errorMock = mock.method(console, "error", (line: string) => { warnings.push(String(line)) })
  try {
    const provider = makeProvider(async () => true, { allowlist: ["https://allowed.example/callback"] })
    await assertOAuthError(
      registerClient(provider, "refused client"),
      InvalidClientMetadataError, "invalid_client_metadata", "redirect_uri is not allowed by this server",
    )
    assert.equal(warnings.length, 1)
    assert.match(warnings[0], /^\[WARN\] Refused client registration "refused client": redirect URIs \["https:\/\/client\.example\/callback"\] not on the allowlist$/)

    const allowed = await registerClient(provider, "allowed client", "https://allowed.example/callback")
    assert.ok(allowed.client_id)
  } finally { errorMock.mock.restore() }
})

test("the redirect allowlist rejects an entry that is not an absolute URL, naming the entry", () => {
  assert.throws(() => parseRedirectAllowlist("https://ok.example/cb, not-a-url"), {
    message: "Redirect URI allowlist entry is not an absolute URL: not-a-url",
  })
})

test("formatTokenDiagnostic keeps the category, status, message and action in one line", () => {
  assert.equal(
    formatTokenDiagnostic({ category: "invalid_pat", upstreamStatus: 401, message: "M.", action: "A." } as never),
    "[invalid_pat HTTP 401] M. A.",
  )
  assert.equal(
    formatTokenDiagnostic({ category: "network_error", message: "M.", action: "A." } as never),
    "[network_error] M. A.",
  )
})
