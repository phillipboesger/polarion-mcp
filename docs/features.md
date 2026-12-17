# Features

For a short introduction, see [Use and skills](use-and-skills.md).

## Core capabilities

- Optional `MCP_AUDIT_LOG` records tool-call metadata as JSON lines.
- `MCP_POLICY` applies tool and project rules; project rules do not filter GET responses, so use a restricted Polarion token as the access boundary.
- OAuth clients can request the `polarion:read` scope for read-only access.
- Nine bundled skills are available to clients supporting Skills over MCP, including document review.
- Releases include an attested CycloneDX SBOM for production dependencies.
- MCP 2026-07-28 is supported alongside older protocol versions.
- 304 generated Polarion REST tools from the committed OpenAPI-derived map.
- MCP over stdio and Streamable HTTP, plus an optional REST HTTP wrapper.
- Runtime input validation, OpenAPI authentication schemes, and output schemas where the operation defines a JSON response.
- Read-only filtering: `MCP_READ_ONLY` for the deployment, and `X-MCP-Readonly` per HTTP session.
- Operation allowlist: `MCP_TOOLS` limits the server to listed operations, together with read-only ([rules](safe-writing.md#profiles-tool-allowlists-and-policy)).
- Response text cap controlled by `MCP_MAX_RESPONSE_CHARS` (default 100,000 characters) for generated and composite output. Ordinary unpaged generated `structuredContent` remains complete; auto-collected paginated content is bounded by the cap and signals omitted results with `truncated: true`.

## Polarion-specific behavior

- MCP instructions, offline guides, and prompts for common Work Item tasks.
- `get_object_history` shows changes to work items, documents, pages, test runs, plans and collections using revision listing or a bounded search of revision reads, including test record differences for test runs.
- `patchWorkItem` and `patchDocument` accept `expected_updated` from a prior read and refuse stale writes or failed checks, including previews. This read-then-write check cannot detect changes between the check and the write.
- Fail-closed write guards for enumeration values (standard and custom Work Item fields; a label instead of an option id is refused with the id to use), custom-field keys, and Work Item user references.
- Mutating generated and composite tools support validated `dry_run` previews. Boolean values and the compatibility inputs `"true"`, `"false"`, `1`, and `0` normalize to booleans; malformed values are rejected before side effects.
- Composite tool arguments are validated against their declared schemas before handlers run. Intentionally open custom schemas keep their `additionalProperties` behavior.
- Shared automatic pagination supports generated MCP calls, composite search, and REST tool entry points, with limits of 1000 items and 20 pages and an explicit truncation signal for incomplete collections.
- New rich-text content accepts `text/markdown` and is converted to HTML. Do not write back edited `value_markdown`: images, macros and table formatting can be lost. `[x](polarion:PROJ/WI-1)` inserts a Work Item link (the link text is replaced by the item title). Test step values do not accept Markdown.
- HTML rich-text response values gain a `value_markdown` sibling. The original value is preserved.
- Optional local PDF text resources can be enabled by providing the files listed in [sdk/README.md](../sdk/README.md).
- The Custom GPT OpenAPI document uses a curated tool subset in `src/gpt-tools.ts`.

## Limits

- Polarion remains the source of truth for permissions and data.
- Runtime caches are in-memory and are not durable storage.
- Guards cover only the validations described above; they do not validate arbitrary field values or every relationship type.
- Local SDK PDFs are optional and are not included in the repository.

### Work item workflow

Use `get_workitem_actions` to inspect available transitions and requirements. `transition_workitem_status` resolves an action or target status, applies required values in the same write, and verifies the resulting status. Set `dry_run: true` to preview.

<!-- book-nav:start -->
Previous: [Connect your client](clients.md) | Next: [Usage](usage.md)
<!-- book-nav:end -->
