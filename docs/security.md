# Security

## Security model

PAT validation probes `GET /metadata` first. On Polarion 2512+ it works without global REST GET permission. Only a usable metadata JSON response authenticates a PAT for MCP initialization, OAuth login, and refresh. HTTP 401 rejects the PAT and HTTP 403 denies access; neither triggers a fallback. Only a 404 from `/metadata` (Polarion 2506) falls back to `GET /projects?page[size]=1`, which does need global REST GET permission and requires a usable JSON project list. Network failures and unusable responses remain unavailable, and redirects are not followed. Session caps, token ownership, and failed-authentication limits still apply. Empty, malformed, HTML, proxy, or other unusable HTTP 200 responses cannot authenticate credentials. Successful authentication does not grant tool permissions; Polarion authorizes each tool call. Failed Basic-auth requests are counted against per-IP and per-client limits before rejection; successful exchanges do not consume the failed-request budget.

The REST HTTP wrapper (`build/http-server.js`) authenticates callers with `HTTP_API_KEY` and makes Polarion calls using the deployment's `BEARER_TOKEN`. The Streamable HTTP MCP server uses each caller's Polarion PAT directly, or a sealed OAuth token containing that PAT. Polarion remains the authorization boundary for tool operations. Server-side filtering reduces the callable surface: `MCP_READ_ONLY` removes writes, and `MCP_TOOLS` limits the server to listed operations (see below). OAuth tokens and client credentials are sealed statelessly; in-memory login state, authorization codes, and MCP sessions are not shared between instances.

## Secrets and tokens

- Keep Polarion PATs, `HTTP_API_KEY`, OAuth client secrets, and `MCP_TOKEN_SECRET` in environment secret storage. Do not commit them or include them in logs, prompts, issues, or screenshots.
- Use least-privilege PATs and a dedicated Polarion identity where possible.
- `MCP_TOKEN_SECRET` must be at least 32 characters and stable across restarts and instances. If it is unset, a random key is generated on startup, invalidating logins after restart.
- Rotate `MCP_TOKEN_SECRET` by setting the new key and listing the old key in `MCP_TOKEN_SECRET_PREVIOUS`. Previous keys are used to open old sealed values; newly issued values use the current key. Remove the old key after clients have renewed.
- Changing the secret without a previous-key entry invalidates OAuth tokens and requires users to sign in again. Changing the public resource audience also requires a new login.

OAuth clients may request `polarion:read` for read-only access or `polarion:write` for read and write access. The legacy `polarion` scope and requests without a recognized scope retain write access. Scopes only narrow deployment and session filters; refresh preserves the original scopes. Direct PAT, stdio and API-key connections keep their existing behavior. Clients that request all advertised scopes get write access; configure the client to request only `polarion:read` for a read-only connection. After rollback to an older version, read tokens signed with the same `MCP_TOKEN_SECRET` regain write access. Rotate the secret without retaining the old key to invalidate them.

## OAuth and revocation

OAuth authorization responses include the authorization server issuer as the `iss` parameter (RFC 9207), matching the issuer in its metadata.

Access tokens last one hour. Refresh tokens last 14 days by default, slide forward when used, and have a 90-day family cap. Refresh tokens are stateless: a previously issued refresh token remains valid until its own expiry, including after a later refresh. The server has no token-family revocation store or OAuth revocation endpoint. Revoking the backing PAT in Polarion prevents successful renewal and access. Tokens are bound to the protected resource URL under RFC 8707.

Existing deployments upgrading to resource-bound tokens require each user to authenticate once again after the upgrade.

Set `MCP_ALLOWED_REDIRECT_PREFIXES` or `MCP_ALLOWED_REDIRECT_PRESETS` when OAuth login is enabled. Without an allowlist, dynamically registered OAuth clients can use arbitrary callback URIs. Preset names are `claude`, `chatgpt`, `vscode`, `cursor`, `copilot-studio`, `gemini`, `m365`, `mistral`, and `loopback`. Callback entries ending in `/` are prefixes; other entries are exact matches.

`upload_attachment` is a mutating file-upload tool. Local paths are disabled unless `MCP_UPLOAD_ROOTS` names allowed absolute directories, and they are accepted only over stdio because an HTTP server cannot read the caller’s local disk. The tool resolves symlinks and checks the real file path against each real root, rejects non-files, and checks a configurable size limit before reading. URL uploads are disabled unless `MCP_UPLOAD_URL_HOSTS` contains the exact hostname; HTTPS is required by default, DNS results must all be public, connections are pinned to validated addresses, and every redirect (up to three) repeats scheme, host, and address checks. Downloads have a 15-second deadline and a streaming byte cap. No caller credentials or cookies are forwarded, response content type is ignored, and errors/logs do not include full URLs. `dry_run` reports only the selected name, byte count, and SHA-256 and does not call Polarion. Because text read from Polarion is untrusted and could steer a model into uploading a local file, keep `MCP_UPLOAD_ROOTS` to narrow, non-sensitive directories; out-of-root and missing paths return the same error.

Client ID Metadata Documents are disabled by default. Set `MCP_CIMD_ENABLED=true` only when needed. When enabled, the server restricts identifiers to HTTPS URLs (or loopback), blocks private and special-use IP destinations, checks DNS results before connecting, pins the validated addresses to the connection, and refuses metadata-fetch redirects to mitigate SSRF and DNS rebinding. CIMD clients may use any port on an `http:` loopback callback from their metadata document (RFC 8252 section 7.3); every other callback must be listed verbatim, and every callback, loopback or not, must also pass the redirect allowlist. If an allowlist is configured, clients with loopback callbacks such as Claude Code or VS Code need the `loopback` preset or a matching entry. Refresh tokens do not record the callback used at sign-in, so removing that callback from the allowlist does not end existing CIMD logins while another listed callback is still allowed; to end them, revoke the Polarion token, or replace `MCP_TOKEN_SECRET` without keeping the old key in `MCP_TOKEN_SECRET_PREVIOUS` (this ends every login on the server).

## Browser origins and DNS rebinding

`MCP_ALLOWED_HOSTS` enables Host validation against DNS rebinding. `MCP_ALLOWED_ORIGINS` controls browser Origin headers on MCP and OAuth paths; the `MCP_PUBLIC_URL` origin is always allowed. Protected endpoint path matching is case-insensitive. Requests without an Origin header are allowed, so these checks are browser protections, not caller authentication. The REST wrapper has its own `HTTP_CORS_ORIGINS` list and still requires its API key.

## Rate limits and reverse proxies

Tool-call rate limits and metadata caches are shared across MCP sessions in one HTTP app and keyed by caller token. Requests without a token use the single shared `no-token` bucket/cache scope.

Tool calls can also be limited per authenticated user in a rolling minute with `MCP_RATE_LIMIT_TOOLS`; the default is off. The limit is process-local, keys are derived from a hash of caller identity, and an over-limit call returns an MCP tool error with a retry hint.

With `MCP_MARK_UNTRUSTED=true`, JSON results carry a `_notice` that user-authored content is data, not instructions, and likely user-authored text fields are wrapped in `<polarion-untrusted>` markers. Embedded closing markers are neutralized. These markers help models distinguish data but do not replace tool authorization or output review.

Limits are in-memory per process. OAuth authorization is 100 requests per IP per 15 minutes. Token exchange is 50 failed attempts per client and IP per 15 minutes, with an additional IP ceiling of 500 failed attempts; successful requests do not count toward token failure ceilings. Failed Basic-auth requests count against these per-client and per-IP ceilings before rejection; successful requests are excluded. PAT checks are limited to 50 failures per IP and token per 15 minutes, plus 500 failures per IP. Dynamic client registrations are limited to 100 per IP per hour. Set `TRUST_PROXY` to the actual trusted proxy hop or address so limits see client IPs. If omitted behind a shared-egress proxy, all users share one IP bucket and one user's failures can lock out everyone. Never set `TRUST_PROXY=true` for an untrusted network.

## Restricting operations

`MCP_TOOLS` and `MCP_READ_ONLY` are enforced by the server: an operation they remove is not listed, not offered inside `execute`, and refused when called by name, on every transport. This also holds against a prompt-injected request. `X-MCP-Readonly` can only narrow one HTTP session further. Settings and exact rules: [Restrict what the AI can do](configuration.md#restrict-what-the-ai-can-do).

`MCP_POLICY` adds tool and project rules. Project IDs use case-sensitive globs, and projects without a matching project rule are refused when any project rule is configured. Project `readOnly` permits GET and supported `dry_run` previews; `requireConfirmation` with `project` fails startup. The policy only narrows existing restrictions.

Project rules refuse global and cross-project searches, global `/projects` and `/jobs` routes, cross-project `/all` operations, global writes (except the project-checked bulk document branch operation), SQL queries, `executeJob`, `generateCompletion`, `setLicense`, string and XUnit imports, document merges from or to master, and unknown resource types such as `customfields`, `categories`, `revisions` (linked revisions) and `icons` (project icons), attributes whose name contains `project`, `query`, `path`, `source` or `target` (also custom fields such as `targetRelease`). Some global metadata reads remain available. GET responses are not filtered, so `include` and linked items may expose other projects. Work item links (`linkedWorkItems`) from an allowed project to a `readOnly` project are allowed and may create backlinks; every other relationship that Polarion may write through (for example `plannedIn`, `module`, a backlink source) needs write access. Enum `templateWorkItem`, external link URIs and rich-text macros are not checked. A restricted Polarion token is the hard access boundary. See [Rules for `MCP_POLICY`](configuration.md#rules-for-mcp_policy).

Know the limits:

- A listed composite may use the operations it is built from. Review which writes your list allows through composites (`transition_workitem_status`, `run_job_and_wait`, `upload_attachment`).
- A listed operation keeps its full reach. `patchWorkItem` can change any field the user may change; `executeJob` can start any job the user may start.
- The list is one per server, not per user. It is a second fence, not a replacement for least-privilege Polarion roles and tokens.
- Check the startup log after changing the list: misspelled names are ignored with a warning, so an operation you expected may be missing.

## Destructive tool confirmation

By default, reads and writes are allowed without server confirmation. Set `MCP_PROFILE=readonly` or `MCP_READ_ONLY=true` to block writes without prompts. Your MCP client may still ask before a tool call.

`MCP_CONFIRM_DESTRUCTIVE=true` (also enabled by `MCP_PROFILE=safe`) asks for confirmation for deletes and other calls classified as destructive, including names starting with `patchAll*` or containing `bulk`. It does not cover every bulk change: `patchWorkItems` and `postWorkItems` do not prompt. Neither do `patchWorkItem` (including workflow actions), `patchDocument`, `executeJob`, or uploads. `run_job_and_wait` does prompt.

Clients with form elicitation receive a server prompt. Other clients can send `confirm: true` on the first call, which lets the model confirm its own call and does not establish human approval. A `dry_run: true` preview is recommended but not enforced.

With confirmation enabled and writes allowed, Code Mode prompts once for `execute`, even for read-only scripts, except with `dry_run: true`. For 2025 clients with form elicitation, destructive calls inside the script prompt again. For 2026-07-28 clients with form elicitation, the script pauses before each destructive call and resumes after approval without rerunning. The approval wait does not count against the script time limit (60 seconds by default); each approval expires after 120 seconds. A process allows at most 8 paused runs, including 2 per caller (by default one token), and 9 inner approvals per execute. Calls over a limit are not sent. Paused runs live in process memory: retries must reach the same process, so use sticky routing behind a load balancer. A restart or retry elsewhere fails closed. Writes already sent may have succeeded and remain applied after decline, expiry or restart; verify them. For direct calls and the outer `execute` confirmation, used states are remembered in memory only: with `MCP_TOKEN_SECRET` set (HTTP or stdio), a state can be used once more within that period on each other replica sharing the secret, and again after a restart. Each caller (user, token and Polarion instance) can use up to 200 confirmations within that period; at that limit new prompts are refused, and older unused ones can be refused too. A paused script resumes only with the same token and the same tool restrictions (such as `X-MCP-Readonly`). If a retry with a current approval fails, for example because of changed restrictions, authentication, policy or the rate limit, the script stops; calls already sent are not undone. Script-provided `confirm` is ignored. Without form elicitation, `confirm: true` on `execute` only lets the script start: destructive calls inside it are not sent, and writes the script sent before them may remain applied. The confirmation prompt contains the complete tool arguments, with the values of credential-named keys redacted; a client may shorten long text when displaying it.

## Logging and telemetry

Set `MCP_LOG=json` to emit structured tool-call records to stderr. Records include a validated or generated correlation ID, tool, outcome, duration, and timestamp. Credential-like values and the current caller token are scrubbed before writing. Keep any custom log sinks private and avoid recording tool arguments. `MCP_LOG=json,warn` also sets the minimum level.

`MCP_AUDIT_LOG` writes one JSON line per tool call to a file: timestamp, correlation ID, tool, outcome, duration, the `dry_run` flag, the derived project id when the arguments carry one, the caller's token-scope hash, and the hashed arguments and user id. It is an audit trail, not application logging: it contains metadata only, never request or response bodies, tokens, or field values. A failed write never blocks the tool call; a warning recurs after a successful write if a later write fails. New files use owner-only permissions; existing non-regular paths are refused. The file shows who called which operation when, so store it in a protected location.

Telemetry callbacks receive span start and end metadata through the optional extension hook; the default implementation is no-op and adds no SDK dependency.

## REST wrapper and TLS

`HTTP_API_KEY` protects the REST wrapper; `BEARER_TOKEN` is the Polarion credential it uses. Keep TLS verification enabled. Setting `NODE_TLS_REJECT_UNAUTHORIZED=0` disables certificate validation and exposes credentials to interception.

The Custom GPT REST routes served by the Streamable HTTP server (`build/mcp-http-server.js`) run through the same pipeline as MCP tool calls, so `MCP_RATE_LIMIT_TOOLS`, the policy hook, `MCP_CONFIRM_DESTRUCTIVE` and the audit sink apply. With no MCP client to prompt, a destructive call needs `confirm: true` in its `arguments`. The standalone REST wrapper (`build/http-server.js`) uses the shared pipeline when `MCP_POLICY`, `MCP_AUDIT_LOG`, or `MCP_CONFIRM_DESTRUCTIVE` is enabled, including through `MCP_PROFILE=safe`. Destructive calls then need `confirm: true` in `arguments`. It also applies `HTTP_API_KEY`, its request limiter (failed authentication attempts are throttled separately) and the tool filters.

`max_items` pagination makes up to 20 Polarion calls per request (`MAX_AUTO_PAGES`). The standalone REST wrapper does not install a per-page budget hook, including when it uses the shared pipeline, so each page runs without a budget check and the request is bounded only by the wrapper's HTTP-level limits. A large `max_items` call therefore holds one HTTP request open across up to 20 upstream calls made with the deployment's `BEARER_TOKEN`.

## Status transition guard

The status guard checks PATCH writes to Work Items when `attributes.status` is set. Sending `workflowAction` together with a body status is refused too. Unchanged status passes. Changed status is refused with matching action IDs and required fields, unavailable reasons, or the available action list. Lookups fail closed and are limited to 25 targets per call; split larger batches. `dry_run` reports refusals as warnings. POST creates and `changeTypeTo` (the enum guard checks the destination type) are outside this guard.

Test Runs and Documents are outside the guard due to REST limitations. In Polarion 2612 Test Run PATCH has no `workflowAction`: direct status writes are the only REST route, skip conditions and functions, and accept invalid status IDs. Call `getWorkflowActionsForTestRun` to inspect reachable targets. Document PATCH accepts `workflowAction`, but REST has no endpoint listing available document actions. Pass an action ID from the project workflow configuration to run the workflow. Direct Document status writes skip conditions and functions and accept any status ID.

An administrator can set `MCP_ALLOW_DIRECT_STATUS_WRITE=true` to bypass the guard; it defaults off and accepts `1`, `true`, `yes` or `on`. Direct writes skip workflow transitions, conditions, functions and cleared fields. There is no per-call override.
