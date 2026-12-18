# Changelog

## 1.12.3

Dependency updates (automatic release):

- linkify-it 6.1.1 -> 6.1.2
- markdown-it 15.0.3 -> 15.1.0

## 1.12.2

### Added

- The documentation is now one guide with a red thread, and every release attaches it as a PDF (`polarion-mcp-guide-vX.Y.Z.pdf`). Client guides for claude.ai, ChatGPT, Claude Code, Codex CLI, Open WebUI, LibreChat, n8n, the REST wrapper and MCP Inspector were checked in real runs.

### Fixed

- The `chatgpt` redirect preset now allows ChatGPT's verified OAuth callback, so ChatGPT connectors work with `MCP_ALLOWED_REDIRECT_PRESETS=chatgpt`.

## 1.12.1

### Changed

- **Behaviour change for Claude Code plugin users:** the plugin now asks for the Polarion REST URL and token when it is enabled and no longer reads `API_BASE_URL` and `BEARER_TOKEN` from your shell. Enter both values again in the plugin configuration after updating.

### Added

- Plugin and marketplace manifests, Gemini extension, installation notes and privacy policy.

## 1.12.0

- **Behaviour change:** a direct `attributes.status` write on a Work Item without `workflowAction` is now refused (also when both are sent). Use `workflowAction`; an administrator can allow direct writes with `MCP_ALLOW_DIRECT_STATUS_WRITE=true`. Test Run and Document status writes remain unguarded due to REST limitations.

## 1.11.0

- Fall back to revision reads when repository revision listing is unavailable or incomplete.

- Include test record differences in test run history.

- Add `get_object_history` to inspect changes to work items, documents, pages, test runs, plans and collections.

## 1.10.1

Dependency updates (automatic release):

- express-rate-limit 8.7.5 -> 8.7.6

## 1.10.0

- Add a document review skill that previews findings before posting comments.

### Breaking

- Removed `HTTP_PORT` and `MCP_HTTP_PORT` (use `PORT`), `PUBLIC_URL` (use `MCP_PUBLIC_URL`), `MCP_VERIFY_WRITES` (use per-call `verify: false`), `MCP_WRITE_SETTLE_MS` (fixed at 150 ms), `MCP_CODE_TIMEOUT_MS` (fixed at 60 s), and `MCP_UPLOAD_ALLOW_HTTP` (HTTPS required).

## 1.9.6

- Accept Markdown for new rich-text content, converting it safely to HTML before writes. `[x](polarion:PROJ/WI-1)` inserts a Work Item link.

- Single Work Item and Document patches accept `expected_updated` to refuse stale writes. The read-then-write check cannot detect changes between the check and the write.
- `MCP_AUDIT_LOG` records tool-call metadata in an opt-in JSONL audit file.
- `MCP_POLICY` supports tool rules for allowing, blocking or requiring confirmation.
- OAuth clients can request `polarion:read` for read-only access or `polarion:write` for read and write access.
- Five new bundled skills cover test management, safe writes, work item and document editing, workflow actions, and reporting and bulk queries.
- Releases include an attested CycloneDX SBOM for production dependencies.
- Code Mode returns multi-line tool errors (up to 4000 characters), including mismatch fields and new IDs.
- Code Mode scripts receive write results and read-back verification as objects instead of a text with a status line.
- The standalone REST wrapper honors `MCP_CONFIRM_DESTRUCTIVE`, `MCP_MARK_UNTRUSTED` and `MCP_PROFILE=safe`; destructive calls require `confirm: true` in their arguments.
- Missing `MCP_POLICY` files now produce an error naming the variable.
- `MCP_POLICY` supports case-sensitive project rules that check outgoing requests and refuse unmatched projects and SQL queries. Project rules do not filter GET responses; use a restricted Polarion token as the access boundary.

Dependency updates (automatic release):

- argparse 3.0.4 (new)
- entities 8.1.0 (new)
- linkify-it 6.1.1 (new)
- markdown-it 15.0.3 (new)
- mdurl 2.1.0 (new)
- punycode.js 2.3.1 (new)
- uc.micro 3.0.0 (new)

## 1.9.5

Dependency updates (automatic release):

- @modelcontextprotocol/core 2.4.0 -> 2.5.0
- @modelcontextprotocol/server 2.4.0 -> 2.5.0
- @modelcontextprotocol/server-legacy 2.4.0 -> 2.5.0
- @opentelemetry/api 1.9.1 (new)
- form-data 4.0.6 -> 4.0.7

## 1.9.4

- The npm package now ships `npm-shrinkwrap.json`, so `npm install polarion-mcp` and `npx` install exactly the dependency tree that CI tested and audited instead of resolving it fresh.

Dependency updates (automatic release):

- axios 1.21.1 -> 1.22.0
- proxy-from-env (removed)

## 1.9.3

- Release assets again include `polarion-mcp-vX.Y.Z.zip` (with `package-lock.json`, so `npm ci` and `npm audit` work for operators who install without a container), next to the `.mcpb`. Both are attested.

## 1.9.2

- Code Mode scripts default to 60 seconds; `MCP_CODE_TIMEOUT_MS` can set a limit up to 600000 ms. Timeout errors suggest splitting long jobs.
- Polarion refusals show the HTTP status and the server's detail in plain language.

## 1.9.1

- Faster reads and writes through shorter default delays.
- Configure the delay after writes with `MCP_WRITE_SETTLE_MS`.
- Retry a differing read-back once before reporting write verification.

## 1.9.0

- Code Mode search and execution results are more compact: scripts no longer receive the `self`, `related`, `first`, `prev` and `last` links, and only the first three search matches carry signatures. The status transition helper ranks higher for status queries.
- Status-only work item transitions send the required empty attributes, and verification and dry-run reads omit write-only query parameters. Dry-run previews show the method, path, query, body and changed attributes.
- Status verification now finds the target status (the workflow lookup asked for a page size Polarion rejects), and `transition_workitem_status` also accepts the numeric action id from the actions endpoint.
- Correct the LiveDoc comparison and Python launcher tool count.

## 1.8.0

- Clients without form elicitation that run a destructive operation inside a Code Mode `execute` script now get an accurate refusal: the call was not sent, the script should not be run again (that could repeat earlier writes), and writes it already sent should be verified. What is allowed or sent is unchanged.
- With Client ID Metadata Documents enabled (`MCP_CIMD_ENABLED`), clients such as Claude Code and VS Code can now sign in: `http:` loopback callbacks from their metadata document are accepted on any port (RFC 8252 section 7.3), and a document that also lists callbacks outside the redirect allowlist no longer gets the whole client rejected; only its allowlisted callbacks stay usable.
- Confirmation prompts show the complete redacted tool arguments instead of cutting the action summary at 800 characters, so a bulk delete or a Code Mode script can be reviewed in full before approval. Clients may shorten long text on screen.
- MCP 2026-07-28 clients get a 5-minute private cache hint on the tool, prompt, resource and resource-template lists. Resource reads are not cacheable: they return live Polarion data. Older clients see no change.
- The server serves its three bundled plugin skills (`polarion-query-syntax`, `requirement-authoring`, `traceability-audit`) through the Skills over MCP extension (SEP-2640): clients that support it get `skills/list`, `skills/get` and the `skill://` resources on every transport, with no new configuration. Servers that find no valid skill in `plugin/skills` log one warning and start unchanged, without the extension.
- `resources/read` now goes through the MCP SDK's resource registry, which normalises URIs as web URLs before matching them: spaces and non-ASCII characters come back percent-encoded, an uppercase `POLARION://` is accepted, `.` and `..` segments are resolved, and tabs, line breaks and surrounding spaces are removed. Send percent-encoded URIs. Unknown or malformed resource URIs now return error `-32602` instead of `-32603`. Tool policy still applies to the resolved URI.
- MCP 2026-07-28 clients with form elicitation can approve destructive calls inside Code Mode: the script pauses and resumes without rerunning, and approval waits do not count against its time limit. Approval retries must use the same tool restrictions; a failed retry stops the script. Previously sent writes may remain applied if a later approval fails.
- Serve MCP 2026-07-28 alongside the existing 2024/2025 versions over stdio and Streamable HTTP.
- Streamable HTTP shutdown no longer waits forever: other open requests, such as Custom GPT writes, get up to 8 seconds to finish before their connections are closed.

## 1.7.1

- OAuth authorization responses include the metadata issuer as `iss` (RFC 9207).

## 1.7.0

- `MCP_TOOLS` is back as an optional allowlist: the server offers only the listed operations and composites. `all-reads` adds every read-only one. It works together with `MCP_READ_ONLY` (an operation needs both), on every transport, in Code Mode and full mode. The default is unchanged: reads and writes without per-call confirmation. See [Restrict what the AI can do](docs/configuration.md#restrict-what-the-ai-can-do).
- Unknown or misspelled names never stop the server and never widen access: they are ignored with a startup warning. If no name matches, the server starts with no Polarion operations and says so.
- `MCP_READ_ONLY=true` with nothing left to offer no longer stops startup in full mode.
- **Security fix, REST wrapper:** `MCP_READ_ONLY` and `MCP_PROFILE=readonly` set only in a `.env` file were not applied by the REST wrapper (`build/http-server.js`), so writes stayed available. Settings passed as real environment variables, stdio and Streamable HTTP were not affected. If you run the REST wrapper this way, upgrade or set these as environment variables.

**Upgrade note:** if your environment still contains `MCP_TOOLS` from 1.5.0 or earlier, which 1.6.x ignored with a warning, **it restricts the server again**. Check the list before upgrading, or remove it to keep full access. Operations renamed or removed since then are skipped with a warning. `MCP_TOOLSETS` and `MCP_CODE_MODE_WRITES` remain ignored; use `MCP_TOOLS` and `MCP_READ_ONLY=true`.

## 1.6.2

- Code Mode: with confirmation on, a call inside `execute` could still be sent after the script had timed out or ended, for example when its prompt was accepted late. A confirmed call is now first sent only while the script is running; otherwise `execute` reports it in `not_sent_calls` as an error. Requests already attempted are not cancelled, including their automatic retries.
- Unknown or filtered tools, such as write tools on a read-only server, no longer ask for confirmation before they are rejected.
- Corrected the confirmation documentation. Which calls ask for confirmation is unchanged.

**Upgrade note:** since 1.6.0, `MCP_TOOLS`, `MCP_TOOLSETS` and `MCP_CODE_MODE_WRITES=false` only produce warnings and no longer restrict access. Use `MCP_PROFILE=readonly` to block writes.

## 1.6.1

- Code Mode search returns readable summaries, supports paging and provides full descriptions on request.

## 1.6.0

- Per-request toolset selectors removed: the `X-MCP-Toolsets` header and the `/mcp/<toolsets>` paths are gone (`/mcp/<anything>` now returns 404, and the header is ignored). `X-MCP-Readonly` stays.
- **Breaking:** Code Mode is the default and the only normal mode. The server lists `search` and `execute`; the same operations are `polarion.<operation>()` inside `execute` and direct calls to generated tools are refused (see `docs/code-mode.md`). `MCP_MODE=full` stays as an escape hatch for clients that cannot approve `execute` (for example `codex exec`). `MCP_MODE=auto` and `discover` run as `code` with a startup warning; `discover` mode is removed.
- `MCP_PROFILE=standard|safe|readonly` bundles the safety switches (`MCP_CONFIRM_DESTRUCTIVE`, `MCP_MARK_UNTRUSTED`, `MCP_READ_ONLY`); explicit switches override it.
- **Removed settings:** `MCP_TOOLS`, `MCP_TOOLSETS`, `MCP_OMIT_OUTPUT_SCHEMA`, `MCP_CODE_MODE_WRITES`, `MCP_VERSION_CHECK`, `MCP_COMPLETIONS` and `MCP_RESOURCE_LINKS`, together with the completions and resource-link features they enabled. Code Mode keeps the tool list at two entries, so narrowing it is no longer needed. A deployment that still sets one starts normally and logs a warning that names it. **`MCP_TOOLS`, `MCP_TOOLSETS` and `MCP_CODE_MODE_WRITES=false` were restrictions: after the upgrade they no longer apply, so the full catalogue and writes are available until you set `MCP_READ_ONLY=true`.** `MCP_READ_ONLY=true` remains the way to remove write access.
- Polarion 2612 support: the generated tool map is regenerated from the 2612 REST definition and grows from 284 to 304 tools (Spaces, license types and slot relationships, per-user field metadata, `patchDocumentParts`). On older releases these answer 404. 2612 joins the release matrix as `latest` (non-blocking until its image is verified), 2606 and 2512 are guaranteed, 2506 is best-effort. `docs/polarion-versioning.md` lists the 2612 behaviors seen live.
- Added work item workflow action discovery and verified status transition composites with dry-run support.

- `trace_links` with `direction: "up"` (and `both`) found only a self-loop on Polarion 2612, because 2612 backlink rows put the queried item in `sourceWorkItem`. The other end is now taken from whichever link end is not the current item, so linking children are found on 2506 through 2612, and self-loop edges are never returned.
- `MCP_MARK_UNTRUSTED` and `MCP_CONFIRM_DESTRUCTIVE` accept `1`, `true`, `yes` and `on` (any case), like the other on/off settings. Before, only the exact word `true` turned them on, so `MCP_MARK_UNTRUSTED=1` silently did nothing.
- Work Item write guards validate custom enumeration values (single and multi-select), not only `status`, `severity`, `priority` and `resolution`. A label sent instead of an option id (`"ASIL D"` for `asil_d`) is refused and the message names the id to send.
- Polarion 2512: Work Item updates that set a custom field are no longer refused. 2512 has no per-item field metadata endpoint, so the guards read the item's type and use the type-scoped field metadata and option lookups. 2506 has neither endpoint and still refuses custom-field writes; the refusal now says that Polarion 2512 or newer is needed (see `docs/polarion-versioning.md`).
- Work Item create, Work Item patch (single and bulk) and LiveDoc patch read attributes back by default and report `verified`, `mismatch`, `uncertain` or `skipped`. Only a non-empty plain value that is absent on read-back, or that clearly differs from a plain string or boolean, is a `mismatch` error (differing numbers are `uncertain`); a mismatch on a create names the created ids and says not to retry; rich text, workflow and computed fields that differ are `uncertain` warnings, clearing a field is `verified`, and relationships are `skipped`. A bulk write reads back at most 10 items (`MCP_VERIFY_MAX_ITEMS`). `verify: false` is advertised only on tools that support verification; `MCP_VERIFY_WRITES=false` disables it at startup. The read-back requests `fields[workitems]=@all` (`fields[documents]=@all` for documents) and keeps query-parameter authentication.
- Attachment tools and `upload_attachment` now share one size limit, `MCP_UPLOAD_MAX_BYTES`, so raising it also allows larger attachment tool calls.
- PATCH dry runs on single resources include a read-back diff (bulk PATCH routes skip it with a warning) and guard warnings, including available custom-field writability metadata. Upload previews include file size, MIME type and multipart part names.

## 1.5.0

### Improvements

- Polarion 2506: the PAT check still tries `GET /metadata` first (2512+, no global REST GET needed). Only a 404 from it falls back to `GET /projects?page[size]=1`, which needs global REST GET, so HTTP and OAuth now work on 2506. 401 and 403 never fall back. The live suite also runs on 2512. Version matrix: `docs/polarion-versioning.md`.
- Corporate proxy: `HTTPS_PROXY` and `NO_PROXY` are honored for calls to an `https://` Polarion (CONNECT tunnel, no new dependency). A proxy login is accepted as `http://user:pass@host`, a `407` gives a clear error, and credentials never appear in errors.
- OAuth redirect presets: `m365` allows Microsoft's fixed Teams callback for Microsoft 365 Copilot. `mistral` is reserved and denies everything until Mistral documents the Le Chat callback.
- Client guides: new Microsoft 365 Copilot / Teams, Mistral Le Chat and self-hosted models (Open WebUI, LibreChat; Ollama, vLLM, OpenRouter as backends). "VS Code / GitHub Copilot" is now "GitHub Copilot" with VS Code, Eclipse, JetBrains and Visual Studio variants. Gemini CLI is now "Antigravity (CLI + IDE)". The old guide URLs keep a pointer page.
- Guides: the check step of every `getCurrentUser` prompt now expects the user instead of projects, and every mode lists a 401 fix.
- FAQ: one source (`docs/clients.json`) feeds the README, `docs/clients.md` and `docs/troubleshooting.md`; every entry has an id and stays within 500 characters. New answers cover REST disabled (404), `request_rejected 400`, tool limits, the Copilot organization policy, corporate proxy, disabled or expired PATs and models without tool calling.

### Tests

- Guide-literal tests start the exact command from each local snippet against a stub Polarion and check the user, the request headers and the 401, 404 and 503 symptoms.
- Manifest tests cover redirect presets, image tags, FAQ length and required topics, and a prose lint (no em dashes or stock AI words).

## 1.4.5

### Maintenance

- Dependency updates: npm minor and patch group, `docker/login-action` 4. The Anthropic SDK 1.x bump is a dev dependency only and does not affect the shipped server.
- Dependabot minor and patch updates now merge automatically once required checks pass; major updates stay manual.

## 1.4.4

### Improvements

- Tool descriptions: curated guidance, sibling routing and parameter hints for the lowest-rated tools, and a description on every composite tool input property. Tool names, schemas and behavior are unchanged.
- Docs: a table of look-alike tool families in the usage guide and per-client notes on smaller tool lists (toolsets, allowlist, read-only, discover mode).

## 1.4.3

### Fixes

- Failed PAT probes log Polarion's own message again (sanitized, 200 characters, PAT redacted) next to the category and status, for example `request_rejected HTTP 400 - ...`. The error shown to users stays generic.
- Setup connectivity: the PAT check reports one of 13 categories (invalid PAT, permission denied, rejected request, missing endpoint, redirect, TLS, DNS, timeout and more) with an action. Tool errors add a hint that separates a rejected token from a missing permission.
- Docs: troubleshooting names the log line the server writes and explains `request_rejected HTTP 400`, including the Polarion Docker image's `ALLOWED_HOSTS` for non-default hostnames; container-side probe; firewall note for Anthropic's outbound range.

### Upgrade notes

- Update the image or package and recreate the container; a restart keeps the old image.

## 1.4.2

### Fixes

- The PAT check calls `GET /metadata`, which needs no global REST permission, so project-only users can connect (they previously got 403 at login). HTTP and OAuth connections require Polarion 2512 or newer; on older releases use stdio with your own PAT. 403 and unusable responses are never accepted as a valid login.

## 1.4.1

### Upgrade notes

- Composite tools now reject unknown top-level arguments and malformed `dry_run` values. Previously they were ignored, and `dry_run: "true"` ran a real job.
- `max_items` together with `page_size_` above 100 is rejected (Polarion's page limit).
- The PAT check refuses a 200 response that is not JSON (for example an SSO or proxy login page).
- With `MCP_CONFIRM_DESTRUCTIVE=true`, destructive Custom GPT REST calls need `confirm: true` in `arguments`. Defaults are unchanged.

### Fixes

- `run_job_and_wait`, `get_document_markdown` and `trace_links` handled Polarion's single-object responses wrongly (no job ID, empty document, no links). They now read the real shapes and request the fields they render. `trace_links` pages through all link pages.
- `search_work_items`: several types or statuses are OR-ed within a group and AND-ed across groups; an empty search no longer sends an invalid query; field metadata is cached per instance, caller and project.
- `upload_attachment` no longer sends a `lid` that Polarion rejects for single files.
- `max_items` is honoured across pages for MCP, composite and REST calls; a finished list no longer advertises a stale `next` link; repeated or backward next links stop paging.
- Response caps apply to composite, error and marked output; truncation uses a binary search instead of a quadratic loop.
- Failed Basic token requests are rate limited before credential rejection.

### Security

- Custom GPT REST routes of the Streamable HTTP server run through the MCP pipeline (rate limit, policy, audit, confirmation) and honour `MCP_TOOLSETS`.
- Forged `<polarion-untrusted>` wrappers are neutralised when `MCP_MARK_UNTRUSTED=true`; upstream error text is marked as untrusted.
- Standalone REST wrapper: failed API-key attempts (401/403 only) are throttled before authentication.
- A disconnecting client cancels in-flight pagination and retries.

### Docs

- Documentation matches the implemented contracts; the docs check flags duplicate configuration entries.
- Polarion 2506 exposes only `GET /jobs/{id}`; the live job scenario skips there and runs on 2606.

## 1.4.0

### Upgrade notes

- **One-time re-login for all OAuth users.** Access and refresh tokens are now bound to the canonical resource (`<public URL>/mcp`) and the Polarion base URL. Tokens issued by 1.3.x are refused; users sign in again once. To rotate `MCP_TOKEN_SECRET` without logging users out, list the old key in `MCP_TOKEN_SECRET_PREVIOUS`.
- Refresh tokens now rotate and expire (`MCP_REFRESH_TOKEN_TTL`, default 14 days sliding, 90 days absolute). Revoke access by revoking the PAT in Polarion.
- `/authorize` rejects a `resource` other than the canonical MCP URL.
- Deployed env vars (`MCP_ALLOWED_REDIRECT_PREFIXES`, `TRUST_PROXY`, `MCP_TOOLS`, `MCP_READ_ONLY`, `MCP_OMIT_OUTPUT_SCHEMA`) are unchanged. New variables are listed in [docs/configuration.md](docs/configuration.md).

### Security

- Rate limits keyed per client id and PAT instead of per IP, so shared-egress clients are no longer locked out; token spraying stays capped.
- `WWW-Authenticate` on every 401, narrowed scopes, constant-time client secret comparison, Origin allowlist (`MCP_ALLOWED_ORIGINS`) and CORS for `/mcp`.
- REST wrapper: JSON 429, generic 500 body, API key rate limit, restricted CORS.
- zod 4 upgrade (GHSA-mrhx-c7xc-m3w5), `follow-redirects`, `body-parser` and `fast-uri` advisories fixed; `npm audit` reports 0.

### Fixes

- Tool descriptions match their annotations; `dry_run` text matches executor behaviour.
- `changeTypeTo` validates status against the new type; enum lookups paginate; `patchAllWorkItems` refuses ids without a project prefix.
- `patchGlobalEnumeration`, `patchProjectEnumeration`, `patchGlobalCustomFields` and `patchCustomField` replace the whole option or field list (verified on Polarion 2606). They are now annotated destructive and their descriptions say to send the complete list.
- Responses are compact and capped (`MCP_MAX_RESPONSE_CHARS`); multipart bodies accept objects; HTML login pages on reads become errors.

### Features

- Client support: redirect presets and loopback (`MCP_ALLOWED_REDIRECT_PRESETS`), toolsets (`MCP_TOOLSETS`, `X-MCP-Toolsets`, `/mcp/<set>`), Client ID Metadata Documents (`MCP_CIMD_ENABLED`, off by default), per-client guides in `docs/clients/`, `.mcpb` bundle, npm package.
- Composite tools: `search_work_items`, `lint_query`, `resolve_polarion_url`, `trace_links`, `run_job_and_wait`, LiveDoc Markdown tools, `upload_attachment` (local path on stdio, SSRF-guarded URL).
- Response shaping (`response_format`, `max_items`), discover mode (`MCP_MODE`), completions, resource templates and links, confirmation for destructive tools, structured logs, untrusted-content marking, per-user tool rate limit, optional Polarion version check.
- Supply chain: SBOM, provenance attestations.

### Quality

- ESLint, coverage gate (80 % global, 90 % security modules), mutation testing of the security modules (>= 80 %), documentation consistency check, e2e conformance suite, CodeQL, Gitleaks, actionlint, Dependabot.
