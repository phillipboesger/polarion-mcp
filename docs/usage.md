# Usage

## Local setup

Install dependencies, configure the Polarion connection, then build:

```bash
npm ci
cp .env.example .env
# Set API_BASE_URL and BEARER_TOKEN for local stdio or REST mode.
npm run build
```

See [configuration.md](./configuration.md) for environment variables and authentication details.

## MCP over stdio

Run `node build/index.js` directly when connecting a local MCP client. Configure the client to launch that entry point with its environment. `npm start` is also available, but npm lifecycle output may interfere with clients that require clean stdout. Stdio MCP exposes tools, resources, and prompts.

## MCP over Streamable HTTP

Start with `npm run start:mcp-http`. The MCP endpoint is `/mcp`; `/health` is unauthenticated. Each MCP request must carry the caller's Polarion PAT as a Bearer token, or an access token from the optional OAuth login. Sessions are held in memory and bound to the caller's token. OAuth metadata and login routes are enabled when `MCP_PUBLIC_URL` and the required secret configuration are set. See [configuration.md](./configuration.md) and [security.md](./security.md).

The server lists two tools, `search` and `execute` (Code Mode); see [Code Mode](code-mode.md). `MCP_READ_ONLY` removes write access, and `MCP_TOOLS` limits the server to [selected operations](configuration.md#restrict-what-the-ai-can-do). `MCP_MODE=full` lists every tool.


## REST HTTP mode

Start with `npm run start:http`. Set `HTTP_API_KEY`; requests use that key to access `/api/tools` and `/api/tools/:toolName`. The wrapper also serves `/health`, `/openapi.json`, and `/openapi-gpt.json`. The latter is generated from the curated subset in `src/gpt-tools.ts`. Tool calls accept either a direct argument object or an `arguments` wrapper.

## Tool calls and results

The generated map in `src/tools.ts` contains 304 tools. Use `GET /api/tools` or MCP `tools/list` to discover the enabled set. For field metadata, use `getProjectFieldsMetadata` or a resource-specific `getFieldsMetadataFor…` tool. For enumeration options, use the corresponding `getAvailableEnumOptionsFor…` tool, such as `getAvailableEnumOptionsForWorkItemType`.

### Choosing a resource scope

Use the narrowest tool that matches the IDs and scope you know. Global listing tools require the caller's global read access; project tools require access to the named project.

| Resource | One item | Project collection | Global collection |
| --- | --- | --- | --- |
| Work Items | `getWorkItem` | `getWorkItems` | `getAllWorkItems` |
| LiveDocs | `getDocument` | `getDocuments` | `getAllDocuments` |
| Rich Pages | `getPage` | `getSpacePages` | `getGlobalPages` |
| Enumerations | Not applicable | `getProjectEnumeration` | `getGlobalEnumeration` |

For one relationship, use its relationship tool when you need only JSON:API IDs, or `include` on the resource get tool when you need related resource data. Collection and singular names signal batch versus one-item operations; global and project variants signal access scope.

Mutating generated and composite tools accept `dry_run` as a boolean or the compatibility values `"true"`, `"false"`, `1`, and `0`. Values normalize to canonical booleans; malformed values are rejected before side effects. A safe dry run validates and prepares the request, then returns a preview without sending it to Polarion. Read-only tools do not preview; `dry_run` is ignored for them. Composite arguments are validated against their input schemas before handlers run. Unknown arguments are rejected, except names beginning with `_`, which are reserved client metadata.

Use `dry_run: true` to review guard warnings for undefined custom fields and fields marked read-only by available metadata and, for PATCH requests, a compact diff of changed attributes. The preview includes method, path, query and body. For `workflowAction` or `changeTypeTo` the diff also shows the current status or type; relationships appear only in the body. A failed read makes the diff unavailable, and bulk PATCH routes (collection URLs) skip the diff with a warning. Metadata that omits writability cannot reveal whether a defined field is writable. Work Item create, Work Item patch (single and bulk) and LiveDoc patch read attributes back by default and report one of four statuses in `verification`:

- `verified`: every attribute you sent is present on read-back. Clearing a field (`null`, `""` or `[]`) counts as verified when the field is missing, null or empty afterwards. Enum values match whether read back as the bare id, an `{id}` object or a list of them (list order is ignored). Numbers compare by value, including numeric strings (`"1.0"` equals `"1"`), booleans match `true` and `"true"`, and dates match when their date parts are at most one day apart. Rich text compares by its text after tags and entities are normalized, so `text/plain` and `text/html` match.
- `mismatch`: the only status that is an error. Either a non-empty plain value (string, number, boolean or a list of them) was sent and the attribute is absent on read-back, the silent drop of a custom field, or both sides are plain strings or both are booleans and clearly differ. Polarion accepted the write but did not apply the listed values. A failed create reports the created ids and tells you not to retry the create (patch the item instead).
- `uncertain`: not an error; `message` lists the fields. Rich text that differs after normalization, `status` and other workflow fields, computed fields (`updated`, `created`, `revision`, `outlineNumber`, `resolution`, `id`, `author`), a clear that did not take effect, `false` or `0` that is absent on read-back, a changed type, two numbers that differ (rounding or reformatting), a whitespace-only change, a case-only change, a truncated string and nested values that differ land here, because Polarion may have normalized or recomputed the value. Re-read the item if the exact value matters.
- `skipped`: `reason` says why. Relationships are not verified, a failed read-back leaves the write a success, and unsupported routes are not read back. In bulk writes, `skipped` lists each item with its reason.

A bulk write reads back at most 10 items; the rest are skipped with the reason `beyond verify limit`. Set `verify: false` for one call (advertised only on tools that support verification) to disable verification.

`MCP_MAX_RESPONSE_CHARS` caps generated and composite response text; the default is 100,000 characters. Ordinary, unpaged generated calls retain complete `structuredContent`. Automatically collected paginated results are also bounded by the response cap and may have items removed, with `truncated: true` when content is omitted. See [configuration.md](./configuration.md) for the setting.

Read tools accept `response_format: "concise" | "detailed"`. It defaults to `detailed`, which preserves the complete response. `concise` drops rich-text HTML when a `value_markdown` sibling exists, removes JSON:API links and metadata except `links.next` and `meta.totalCount`, and applies a small default sparse fieldset to large list tools when `fields` is omitted. Any caller-supplied `fields` value is preserved. Successful responses add `value_markdown` for HTML rich-text fields. Write guards fail closed when supported enum, custom-field key, or Work Item user-reference validation cannot confirm a value. Work Item enum validation covers standard and custom enumeration fields; a label sent instead of an option id is refused with the id to use. See [Features](./features.md) for coverage details.

Use `getWorkItem` with `revision` to read a work item as it existed at that repository revision.

## Composite tools

The `composites` toolset adds higher-level tools that call existing Polarion REST operations through the normal executor. In Code Mode they are `polarion.<name>()` operations. `MCP_READ_ONLY=true` exposes the read-only trace and LiveDoc tools but blocks `run_job_and_wait`. With `MCP_TOOLS`, a composite is available only if you list it (or `all-reads`, for read-only ones).

`upload_attachment` uploads a local file or fetches a URL and sends the bytes as a normal Polarion multipart attachment, so the model does not need to put base64 in the prompt. For example, use `target: {type: "work_item", projectId: "P", id: "WI-123"}` with either an absolute `filePath` or a URL, plus optional `fileName`, `title`, and `dry_run`. Configure `MCP_UPLOAD_ROOTS` for stdio-only path uploads or `MCP_UPLOAD_URL_HOSTS` for URL uploads; URL access is HTTPS-only. Both modes use `MCP_UPLOAD_MAX_BYTES` (25 MiB by default). `dry_run: true` returns file name, byte count, MIME type inferred from the extension, multipart part names, and SHA-256 without calling Polarion. See [configuration.md](./configuration.md) and [security.md](./security.md).

- `get_object_history` lists changes to a work item, document, page, test run, plan or collection. Set `type`, `projectId` and the object's ID parameters. Revision listing is the fast path; if listing is unavailable, the tool searches revision reads with a 400-read limit. Work item history includes outgoing links, but not incoming links or edits inside Documents. Document and plan history omit contained work item title edits. Test run history includes added, removed and changed records, with a truncation flag when either revision exceeds five pages. Comment and attachment changes can have `no_field_change`. A creation-only object returns one creation entry. Use `limit` and `before_revision` to page through results.
- `run_job_and_wait` accepts the `executeJob` `requestBody`, then polls `getJob` with a 1 to 5 second backoff. `max_wait_seconds` defaults to 120 and is capped at 600; `log_tail_chars` defaults to 4000 and is capped at 20000. Job factory IDs can represent different operations, so the tool is conservatively marked destructive. Cancelling the MCP request stops polling; it does not cancel the Polarion job.
- `trace_links` performs a cycle-safe breadth-first traversal. `direction` is `up`, `down`, or `both`; `roles` filters link roles; `depth` defaults to 3 and is capped at 6; `node_cap` defaults to 200 and is capped at 1000. At most four REST operations are in flight at once. The result includes nodes, edges, and a `truncated` flag.
- `read_document_markdown`, `get_document_outline`, and `read_document_section` read LiveDoc parts in order and render rich text with the same Markdown helper used by normal tool responses. Section lookup accepts a heading path (an array, or a string separated by ` > `) or a part ID. `max_chars` defaults to 20000 and is capped at 100000.

When a client sends `_meta.progressToken`, `run_job_and_wait` emits MCP progress notifications. Without a progress token, it emits none.

The `composites` toolset includes `search_work_items` for structured Work Item filters. It returns the generated Lucene query along with the results. `lint_query` checks a Lucene query for unknown fields, unbalanced quotes or parentheses, and suspicious boolean operators without executing it. Project field metadata is cached briefly when available; otherwise the tools use common Work Item fields.

`resolve_polarion_url` recognizes same-host Polarion work item, LiveDoc, wiki page, test run, and plan URLs. It returns the parsed entity identifiers; pass `fetch: true` to retrieve the matching resource through its REST tool. URLs on another host or with an unsupported shape are rejected.

Generated MCP list tools, composite search, and REST tool entry points that expose pagination support shared automatic collection with optional `max_items` (1 to 1000). For example, call `getWorkItems` with `projectId` and `max_items: 250` to collect across pages. Automatic collection follows at most 20 pages. Every incomplete collection signals `truncated: true`, including when its item or page bound, or the response text cap, omits results. Without `max_items`, the tool still returns only its requested page.

## Quality checks

Run `npm run lint`, `npm run typecheck`, `npm test`, `npm run test:coverage`, `npm run test:mutation`, `npm run test:e2e`, `npm run check:docs`, and `npm run check:package` as applicable. See [quality/e2e.md](./quality/e2e.md), [contribution guidelines](../.github/CONTRIBUTING.md#mutation-testing), [quality/static-analysis.md](./quality/static-analysis.md), and [quality/distribution.md](./quality/distribution.md).

## Status transition guard

The status guard checks PATCH writes to Work Items when `attributes.status` is set. Sending `workflowAction` together with a body status is refused too. Unchanged status passes. Changed status is refused with matching action IDs and required fields, unavailable reasons, or the available action list. Lookups fail closed and are limited to 25 targets per call; split larger batches. `dry_run` reports refusals as warnings. POST creates and `changeTypeTo` (the enum guard checks the destination type) are outside this guard.

Test Runs and Documents are outside the guard due to REST limitations. In Polarion 2612 Test Run PATCH has no `workflowAction`: direct status writes are the only REST route, skip conditions and functions, and accept invalid status IDs. Call `getWorkflowActionsForTestRun` to inspect reachable targets. Document PATCH accepts `workflowAction`, but REST has no endpoint listing available document actions. Pass an action ID from the project workflow configuration to run the workflow. Direct Document status writes skip conditions and functions and accept any status ID.

An administrator can set `MCP_ALLOW_DIRECT_STATUS_WRITE=true` to bypass the guard; it defaults off and accepts `1`, `true`, `yes` or `on`. Direct writes skip workflow transitions, conditions, functions and cleared fields. There is no per-call override.
