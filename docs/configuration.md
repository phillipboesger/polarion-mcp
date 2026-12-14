# Configuration

OAuth clients may request `polarion:read` for read-only access or `polarion:write` for read and write access. The legacy `polarion` scope and requests without a recognized scope retain write access. Scopes only narrow deployment and session filters; refresh preserves the original scopes. Direct PAT, stdio and API-key connections keep their existing behavior. Clients that request all advertised scopes get write access; configure the client to request only `polarion:read` for a read-only connection. After rollback to an older version, read tokens signed with the same `MCP_TOKEN_SECRET` regain write access. Rotate the secret without retaining the old key to invalidate them.

## What you need

**Using the server on your computer (stdio):** two variables, your Polarion REST URL (`API_BASE_URL`, ending in `/polarion/rest/v1`) and your personal access token (`BEARER_TOKEN`).

Everything else has a working default. The server lists two tools, `search` and `execute` (see [Code Mode](code-mode.md)), and reaches the whole Polarion API through them.

**Running a shared server (Streamable HTTP):** each user sends their own token, so `BEARER_TOKEN` is not set. You need `API_BASE_URL`, and `MCP_ALLOWED_HOSTS` with the server's own public hostname. For claude.ai, ChatGPT and other cloud clients add `MCP_PUBLIC_URL`, `MCP_TOKEN_SECRET` and the OAuth redirect allowlist, and put the server behind TLS with `TRUST_PROXY` set. See [deployment](deployment.md).

By default, reads and writes are allowed without server confirmation. Set `MCP_PROFILE=readonly` or `MCP_READ_ONLY=true` to block writes without prompts, and `MCP_TOOLS` to limit the server to selected operations (see [Restrict what the AI can do](#restrict-what-the-ai-can-do)). Your MCP client may still ask before a tool call. `MCP_PROFILE=safe` enables optional confirmation for calls classified as destructive and marks user-written text as untrusted.

The table below is the complete reference for operators.

## Restrict what the AI can do

By default the server allows every read and every write your Polarion token allows, without asking per call. Two settings narrow that, and you only need them if you want less:

- `MCP_READ_ONLY=true` removes every write.
- `MCP_TOOLS` limits the server to the operations you list.

An operation is available only if **both** allow it: it is in `MCP_TOOLS` (or `MCP_TOOLS` is unset), and read-only does not remove it. There is no separate list of allowed writes: a write is allowed when it is listed and the server is not read-only.

| You want | Settings |
|---|---|
| Read and write everything (default) | none |
| Read only | `MCP_READ_ONLY=true` |
| Only certain operations | `MCP_TOOLS=getWorkItem,search_work_items,patchWorkItem` |
| Only certain operations, and no writes | the same list plus `MCP_READ_ONLY=true` |
| Read everything, write only selected operations | `MCP_TOOLS=all-reads,patchWorkItem,transition_workitem_status` |

In an MCP client configuration the settings go into `env`, next to the URL and the token:

```json
"env": {
  "API_BASE_URL": "https://polarion.example.com/polarion/rest/v1",
  "BEARER_TOKEN": "YOUR_POLARION_TOKEN",
  "MCP_TOOLS": "all-reads,patchWorkItem"
}
```

Restart the server (or the client that starts it) after a change.

### Rules for `MCP_TOOLS`

- Separate names with commas, spaces or new lines. Unset or empty means no restriction.
- Names are exact and case-sensitive: operation names such as `getWorkItem` and composite names such as `search_work_items`. There are no wildcards. To find names, ask the assistant to search for an operation on an unrestricted server (in Code Mode, `search` returns them), or list the tools with `MCP_MODE=full`.
- `all-reads` stands for every read-only operation, including the read-only composites. It never includes a write.
- `search` and `execute` are always present in Code Mode and need no entry. They only reach the operations the settings allow.
- An unknown or misspelled name **does not stop the server**. It is ignored, and the startup log lists all such names in one warning. A mistake never widens access: if no name matches, the server starts with no Polarion operations at all and logs `MCP_TOOLS enables zero operations`. A list that contains only separators (`,,`) does the same.
- With read-only on, listed writes are dropped and the startup log names them.
- A listed [composite](usage.md) may call the operations it is built from, even if you did not list them. They stay unavailable for direct calls. So listing `transition_workitem_status` allows that status change although `patchWorkItem` is not listed, and listing `upload_attachment` allows its uploads. A composite never writes on a read-only server or session.
- The settings apply to the whole server and every user of it; there are no per-user lists. Each user's Polarion permissions apply on top, so use Polarion roles when different people need different rights.
- They apply to every way in: Code Mode, `MCP_MODE=full`, stdio, Streamable HTTP, the REST wrapper and Custom GPT Actions. Composites are not part of the REST wrapper or Custom GPT Actions.
- The token check at sign-in does not depend on the list.

After a change, read the startup log: warnings start with `[WARN]`, and `Tool filter: N/M tools enabled` shows how many generated operations remain (composites are not counted there).

### Rules for `MCP_POLICY`

`MCP_POLICY` adds call-level rules on top of the operation list. The value is a path to a JSON file or inline JSON: an array of rules, or an object with a `rules` array. Rules can match tool names or outgoing project requests:

| Action | Effect |
|---|---|
| `allow` | The call proceeds. This never re-enables a removed operation. |
| `requireConfirmation` | The call goes through the destructive confirmation flow (a prompt for elicitation-capable clients, `confirm: true` otherwise). |
| `readOnly` | Only read-only operations and `dry_run: true` previews may run; any other matching call is denied. |
| `block` | The call is denied; `reason` replaces the default denial text. |

- Tool names are case-insensitive globs: `*` matches any characters and `?` matches exactly one. Omitted `tool` matches every tool; an empty value is invalid.
- Tool-only rules apply in order, and the first match wins; an unmatched call is allowed. End with `{"tool": "*", "action": "block"}` to deny unmatched calls.
- A project rule such as `{"project":"PROJ-*","action":"readOnly"}` matches a case-sensitive project ID glob (`*` and `?`); it may also specify a `tool` glob. With any project rule, outgoing requests for projects without a matching project rule are refused. `allow`, `readOnly` and `block` are supported; `requireConfirmation` with `project` fails startup. Project `readOnly` permits GET requests and supported `dry_run` previews.
- Project rules refuse cross-project search, global `/projects` and `/jobs` routes, cross-project `/all` operations, global writes (except the project-checked bulk document branch operation), `executeJob`, `generateCompletion`, `setLicense`, string and XUnit imports, document merges from or to master, unknown resource types such as `customfields`, `categories`, `revisions` (linked revisions) and `icons` (project icons), attributes whose name contains `project`, `query`, `path`, `source` or `target` (also custom fields such as `targetRelease`), and SQL queries. Some global metadata reads are permitted.
- GET responses are not filtered: `include` and linked items may expose other projects. Work item links (`linkedWorkItems`) from an allowed project to a `readOnly` project are allowed and may create backlinks; every other relationship that Polarion may write through (for example `plannedIn`, `module`, a backlink source) needs write access. Enum `templateWorkItem`, external link URIs and rich-text macros are not checked. Use a restricted Polarion token as the hard access boundary.
- Code Mode applies rules naming `search` or `execute` exactly to those wrappers; other rules apply to inner operations. Composite dependencies are evaluated individually. An approved composite also approves read-only dependencies matched by the same confirmation rule; other dependencies requiring confirmation are refused. A `dry_run` flag counts only when the tool supports it.
- An invalid policy stops startup with an error naming `MCP_POLICY`.
- The policy can only narrow. Operations removed by `MCP_TOOLS`, `MCP_READ_ONLY` or `X-MCP-Readonly` are not callable at all, so no rule can bring them back, and a policy `allow` never lifts a confirmation required by `MCP_CONFIRM_DESTRUCTIVE`.

Block every delete everywhere, whatever a later rule says:

```
{"rules": [
  {"tool": "delete*", "action": "block", "reason": "Deletes are done in Polarion, not through the assistant"},
  {"tool": "*", "action": "allow"}
]}
```

## Environment variables

The server loads `.env` in local runs. Secret values belong in the deployment's secret manager or environment, never in committed files.

| Variable | Default | Read by | Secret? | Purpose |
|---|---|---|---|---|
| `API_BASE_URL` | `https://polarion.example.com/polarion/rest/v1` | `src/config.ts` at import | No | Polarion REST API base URL reachable from the MCP process or container, ending in `/polarion/rest/v1`. For cloud MCP, Polarion may be private or VPN-only if the container can reach it. |
| `BEARER_TOKEN` | Unset | `src/config.ts` when making calls | Yes | Polarion PAT for stdio and REST HTTP mode. Streamable HTTP uses each request's PAT instead. |
| `HTTP_PORT` | `3000` | `src/http-server.ts` startup | No | REST wrapper port; `PORT` takes precedence. |
| `PORT` | Platform supplied, otherwise ignored | `src/http-server.ts`, `src/mcp-http-server.ts` | No | Hosting platform port. Takes precedence over `HTTP_PORT`. |
| `HTTP_API_KEY` | Unset, required by REST HTTP mode | `src/http-server.ts` startup | Yes | REST wrapper bearer key. Does not apply to Streamable HTTP MCP. |
| `PUBLIC_URL` | `RENDER_EXTERNAL_URL`, otherwise request host fallback | `src/rest-api.ts` | No | Public URL advertised in REST OpenAPI specs. Use a trusted URL to prevent a forged Host header changing generated specs. |
| `RENDER_EXTERNAL_URL` | Unset | `src/rest-api.ts` | No | Render public URL fallback when `PUBLIC_URL` is unset. |
| `HTTP_CORS_ORIGINS` | `https://chat.openai.com,https://chatgpt.com` | `src/http-server.ts` | No | Comma-separated allowed browser origins for the REST wrapper. CORS does not replace API-key authentication. |
| `MCP_HTTP_PORT` | `PORT`, then `HTTP_PORT`, then `3000` | `src/mcp-http-server.ts` startup | No | Streamable HTTP MCP port. |
| `MCP_HTTP_HOST` | `0.0.0.0` | `src/mcp-http-server.ts` startup | No | Bind address. Use `127.0.0.1` behind a local TLS proxy. |
| `MCP_PUBLIC_URL` | Unset | `src/mcp-http-server.ts` startup | No | Public HTTPS origin that enables OAuth login. Must be an origin without a path. Also defines the token's protected-resource audience. |
| `MCP_TOKEN_SECRET` | Random per process if unset | `src/mcp-http-server.ts`, `src/sealed.ts` | Yes | Secret of at least 32 characters used to seal OAuth client and token data. Keep stable across restarts and instances. When set, a direct-call or outer `execute` confirmation state (120 seconds) can be used once more on each other replica sharing the secret, and again after a restart, because used states are only remembered in memory. Paused scripts must resume in the same process. |
| `MCP_TOKEN_SECRET_PREVIOUS` | Empty | `src/mcp-http-server.ts`, `src/sealed.ts` | Yes | Comma-separated prior sealing keys tried for opening existing values during key rotation. New values use `MCP_TOKEN_SECRET`. Remove old keys after clients have renewed. |
| `GPT_CLIENT_ID` | Unset | `src/mcp-http-server.ts` startup | Yes | Enables the preconfigured Custom GPT OAuth flow when paired with `GPT_CLIENT_SECRET` and `MCP_PUBLIC_URL`. |
| `GPT_CLIENT_SECRET` | Unset | `src/mcp-http-server.ts` startup | Yes | Custom GPT OAuth client secret. |
| `MCP_ALLOWED_HOSTS` | Empty, no Host allowlist | `src/mcp-http-server.ts` startup | No | Comma-separated allowlist for the inbound Host header of the MCP server (for example its public hostname); it does not control outbound access to Polarion. `ALLOWED_HOSTS` is a separate input for the Polarion Docker image, not this MCP server; see troubleshooting if Polarion answers `request_rejected HTTP 400`. |
| `MCP_ALLOWED_ORIGINS` | Claude.ai and ChatGPT origins | `src/mcp-http-server.ts` startup | No | Comma-separated browser origin allowlist for MCP and OAuth routes. The `MCP_PUBLIC_URL` origin is always allowed. |
| `MCP_ALLOWED_REDIRECT_PREFIXES` | Empty, registration allows redirect URIs | `src/mcp-http-server.ts`, `src/oauth.ts` | No | Comma-separated exact redirect URI allowlist; entries ending in `/` are prefixes. Configure this or named presets for production OAuth. |
| `MCP_ALLOWED_REDIRECT_PRESETS` | Empty | `src/mcp-http-server.ts`, `src/oauth.ts` | No | Comma-separated built-in names: `claude`, `chatgpt`, `vscode`, `cursor`, `copilot-studio`, `gemini`, `m365`, `mistral`, `loopback`. Verified callbacks currently exist for `claude`, `cursor` and `m365`; `mistral` is reserved and denies everything until Mistral documents the callback; `loopback` allows localhost callback ports. Unknown names are ignored. |
| `MCP_CIMD_ENABLED` | `false` | `src/mcp-http-server.ts` startup | No | Set to `true` to opt in to OAuth Client ID Metadata Documents. See Security. |
| `MCP_UPLOAD_ROOTS` | Empty (local uploads off) | `src/composite-upload.ts` per call | No | Comma-separated absolute directories allowed for `upload_attachment.filePath`; file-path uploads are stdio-only. Each file is resolved and checked against these roots before reading. |
| `MCP_UPLOAD_MAX_BYTES` | `26214400` (25 MiB) | `src/composite-upload.ts` per call, executor at startup | No | Maximum attachment size, one limit for `upload_attachment` and the attachment tools. Positive integer, checked before reading local files, while streaming URLs and before a base64 attachment is sent. An invalid value stops startup with an error. |
| `MCP_UPLOAD_URL_HOSTS` | Empty (URL uploads off) | `src/composite-upload.ts` per call | No | Comma-separated exact host allowlist for `upload_attachment.url`; each redirect host and DNS result is checked. |
| `MCP_UPLOAD_ALLOW_HTTP` | `false` | `src/composite-upload.ts` per call | No | Set to `true` to permit HTTP URLs. HTTPS is otherwise required. |
| `MCP_VERIFY_WRITES` | `true` | All server entry points | No | Set to `false` to disable supported write read-back verification. |
| `MCP_MAX_RESPONSE_CHARS` | `100000` characters | `src/index.ts`, `src/http-server.ts`, `src/mcp-http-server.ts` | No | Maximum generated and composite response text size. Positive integer overrides default. Ordinary unpaged generated structured content remains complete; automatically collected pages may be trimmed to the cap and signal truncation. |
| `MCP_WRITE_SETTLE_MS` | `150` | `src/httpClient.ts` | No | Delay after a successful write in milliseconds; non-negative integer, including `0`. Invalid values use the default. |
| `MCP_RATE_LIMIT_TOOLS` | `0` (off) | `src/index.ts`, `src/mcp-http-server.ts` | No | Maximum tool calls per user in a rolling minute. Non-negative integer; over-limit calls return an MCP error with a retry hint. |
| `MCP_MARK_UNTRUSTED` | `false` | `src/index.ts`, `src/mcp-http-server.ts`, `src/http-server.ts` | No | Wrap likely user-authored Polarion text fields in `<polarion-untrusted>` markers after neutralizing embedded closing markers. The response then also carries a top-level `_notice` telling the model to treat Polarion content as data. With the default (`false`) results are returned unchanged. Accepts `1`, `true`, `yes` or `on`. |
| `MCP_LOG` | `text,info` | `src/index.ts`, `src/mcp-http-server.ts` | No | Tool-call logging as comma-separated words: a format (`text` or `json`, structured JSON lines on stderr) and a minimum level (`debug`, `info`, `warn`, `error`), for example `json,debug`. |
| `MCP_AUDIT_LOG` | Unset (off) | `src/index.ts`, `src/mcp-http-server.ts`, `src/http-server.ts` | No | Path of an audit file; one JSON line is appended per tool call with timestamp, correlation ID, tool, outcome (`success`, `error`, `denied`, `confirmation-required`), duration, `dry_run` flag, derived project id, the caller's token-scope hash, and the hashed arguments and user id. Metadata only: never request or response bodies, tokens, or field values. A write failure never fails the tool call; the log warns once until a write succeeds. See [Audit log](#audit-log). |
| `MCP_CONFIRM_DESTRUCTIVE` | `false` | `src/index.ts`, `src/mcp-http-server.ts`, `src/http-server.ts` | No | Set to `true` (or `1`, `yes`, `on`) to require confirmation for calls classified as destructive, including deletes, `patchAll*`, and names containing `bulk`. This does not cover every bulk write. Elicitation-capable clients receive a prompt; other clients may provide `confirm: true` on the first call, which is not human approval. For 2026-07-28 clients with form elicitation, Code Mode pauses at destructive calls and resumes the same script after approval, with up to 9 inner approvals per execute. See [security](security.md#destructive-tool-confirmation) for both protocol eras. Previewing with `dry_run: true` is recommended, not enforced. |
| `MCP_POLICY` | Unset (no call rules) | `src/index.ts`, `src/mcp-http-server.ts`, `src/http-server.ts` | No | JSON file path or inline JSON with tool and project rules. First match wins; project rules refuse unmatched projects. Use a restricted Polarion token as the access boundary. Invalid policies stop startup. See [Rules for `MCP_POLICY`](#rules-for-mcp_policy). |
| `MCP_MODE` | `code` | `src/server.ts` | No | `code` (default) lists two tools, `search` and `execute`, and reaches every Polarion operation through them. `full` lists the whole catalogue; use it only for a client that cannot approve `execute` (for example `codex exec` with approval policy "never"). `auto` and `discover` are removed and run as `code` with a startup warning. |
| `MCP_CODE_TIMEOUT_MS` | `60000` | `src/server.ts` | No | Code Mode script time limit in milliseconds, a positive integer up to `600000`. Invalid values use the default. Programmatic `codeModeLimits.timeoutMs` takes precedence. |
| `MCP_PROFILE` | `standard` | `src/profile.ts` | No | One word for the safety switches. `standard` changes nothing. `safe` turns on `MCP_CONFIRM_DESTRUCTIVE` and `MCP_MARK_UNTRUSTED`. `readonly` is `safe` plus `MCP_READ_ONLY`. A switch you set explicitly (also to `false`) wins over the profile. An unknown value stops startup. |
| `MCP_READ_ONLY` | `false` | `src/tool-filter.ts` | No | Keep only tools annotated read-only. Accepts true/1/yes/on or false/0/no/off. |
| `MCP_TOOLS` | Unset (all operations) | `src/tool-filter.ts` | No | Allowlist of operation and composite names; `all-reads` adds every read-only one. Combined with read-only, never widens. Unknown names are ignored with a startup warning. See [Restrict what the AI can do](#restrict-what-the-ai-can-do). |
| `TRUST_PROXY` | Unset | `src/http-server.ts`, `src/mcp-http-server.ts` | No | Express trusted proxy setting (for example `loopback`, hop count `1`, or proxy addresses). Required behind a proxy for client IP rate limiting. `true` is rejected. |
| `NODE_TLS_REJECT_UNAUTHORIZED` | TLS verification enabled | `src/config.ts` | No | Set to `0` to disable certificate verification. Use only with trusted internal TLS endpoints. |

Mutating generated and composite tools accept `dry_run` as a boolean or the compatibility values `"true"`, `"false"`, `1`, and `0`. These normalize to canonical booleans; malformed values are rejected before side effects. Composite inputs are validated against their declared schemas before handlers run.

The Streamable HTTP MCP endpoint accepts an `X-MCP-Readonly: true` header that narrows one session to read-only tools. It cannot lift `MCP_READ_ONLY`.

`MCP_ALLOWED_ORIGINS` protects MCP and OAuth routes from browser-origin abuse and DNS rebinding. The request path is matched case-insensitively. The public origin in `MCP_PUBLIC_URL` is always accepted; otherwise configure trusted origins. Requests without an Origin header are not rejected. The REST wrapper uses the separate `HTTP_CORS_ORIGINS` setting.

Other settings that narrowed the tool list or toggled single features in older versions are removed (`MCP_TOOLS` is supported again). They are ignored, and the startup log names each one that is still set. This includes the fixed limits (10 items read back per bulk write, 100 registrations per IP per hour, 500 failed token requests per IP per 15 minutes, 60 minute idle sessions, 1000 sessions, 14 day refresh tokens), the separate log format and level settings, and the per-scheme credential variables: Polarion takes one token. To restrict access, use `MCP_TOOLS` and `MCP_READ_ONLY=true`.

## Audit log

Set `MCP_AUDIT_LOG` to a file path to record one JSON line per tool call: timestamp, correlation ID, tool name, outcome (`success`, `error`, `denied`, `confirmation-required`), duration, the `dry_run` flag, the project id when the arguments carry one, the caller's token-scope hash, and the hashed arguments and user id. The log holds metadata only; it never contains request or response bodies, tokens, or field values. Unset, nothing is written.

The file must be in an existing directory and is appended to. When a write fails, the tool call still proceeds and the startup log warns once. The audit file reveals who called which operation when, so keep it in a protected location and rotate it like other operational logs.

## Network paths

Cloud providers must reach the MCP server over public HTTPS. The MCP process separately connects to the Polarion URL in `API_BASE_URL`; Polarion can remain private when that network path exists. HTTPS is mandatory for the cloud-facing MCP endpoint, including when the MCP process runs on a laptop. For a company CA, configure Node.js with the additional PEM trust bundle before startup; normal TLS verification remains enabled.

- HTTPS_PROXY: HTTP proxy URL for calls to an `https://` Polarion, tunnelled with CONNECT (lowercase `https_proxy` also works). Credentials may be given as `http://user:pass@host:3128` and never appear in errors. Plain `http://` Polarion URLs are not proxied. Default: direct.
- NO_PROXY: Comma-separated hosts that skip the proxy: `host`, `.suffix`, `host:port` or `*` (lowercase `no_proxy` also works).

## Modes

- Stdio: set `API_BASE_URL` and `BEARER_TOKEN`.
- REST HTTP wrapper: set `API_BASE_URL`, `BEARER_TOKEN`, and `HTTP_API_KEY`; `PORT` or `HTTP_PORT` selects its port.
- Streamable HTTP MCP: set `API_BASE_URL`; clients send their own PAT on each request. To enable OAuth login, also set `MCP_PUBLIC_URL`, a stable `MCP_TOKEN_SECRET`, and an OAuth redirect allowlist. `HTTP_API_KEY` is not used here.

## OAuth token lifetime and audience

Access tokens last one hour. Refresh tokens last 14 days by default and are renewed on use, but cannot exceed 90 days from the initial login. Refresh tokens are stateless: an earlier refresh token remains usable until its own expiry, even after a refresh. There is no server-side refresh-token revocation. Revoking the underlying PAT in Polarion prevents renewal and subsequent Polarion access. Changing the sealing secret without retaining the old value in `MCP_TOKEN_SECRET_PREVIOUS` invalidates existing OAuth tokens. OAuth tokens are bound to the MCP resource URL (RFC 8707); changing `MCP_PUBLIC_URL` or the deployment audience requires users to log in again.

## TLS and credential handling

Keep `.env` out of version control and use least-privilege Polarion PATs. TLS verification stays enabled by default. For a private CA, configure an additional Node.js trust bundle; `NODE_TLS_REJECT_UNAUTHORIZED=0` disables verification and is not a deployment recommendation.

## Script-only variables

| Variable | Default | Read by | Secret? | Purpose |
|---|---|---|---|---|
| `POLARION_URL` | `http://localhost` | `scripts/live/create-pat.mjs` | No | Polarion base URL for live PAT setup. |
| `POLARION_USER` | `admin` | `scripts/live/create-pat.mjs` | No | Username for live PAT setup. |
| `POLARION_PASS` | `admin` | `scripts/live/create-pat.mjs` | Yes | Password for live PAT setup. |
| `PAT_NAME` | `live-suite` | `scripts/live/create-pat.mjs` | No | Name assigned to the generated live-test PAT. |
| `CHECK_DOCS_STRICT` | `0` | `scripts/check-docs.mjs` | No | Set to `1` to make all documentation checker findings fail the command. |
