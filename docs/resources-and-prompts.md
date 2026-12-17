# Resources and Prompts

For a short introduction, see [Use and skills](use-and-skills.md).

## Server instructions

The MCP server supplies instructions describing project discovery, query syntax, paging, sparse fields, composite IDs, JSON:API writes, `dry_run`, and workflow actions. Instructions are provided during initialization to clients that support them.

## Resources

Offline guides served over MCP:

- `polarion://guide/query-syntax`: Lucene query syntax.
- `polarion://guide/writing`: JSON:API bodies for Work Items, links, comments, status changes, and attachments.
- `polarion://guide/paging-and-fields`: paging, sparse fields, and includes.

Optional SDK PDF text resources use the `polarion://local/*` URI family. A resource is listed only if its corresponding PDF exists in `sdk/`. See [sdk/README.md](../sdk/README.md). Resources are MCP capabilities and are not exposed by the REST wrapper.

Resource templates provide read-only live views for a project, a Work Item within a project, and a Document within a project and space. They use the caller's Polarion token, require the corresponding read tool to be enabled, render rich text as Markdown, and cap output at 100,000 characters.

## Prompts

The server provides eight guided prompts:

- `create-work-item`: reads field metadata and enum options, then previews a create request before execution.
- `search-work-items`: builds a Lucene query and pages through results.
- `update-work-item`: reads the item, checks options, previews the update, applies it, and confirms the result.
- `review_requirements`: reviews requirement quality and testability without modifying the item.
- `trace_gap_analysis`: checks linked Work Items and reports traceability gaps.
- `release_readiness_summary`: summarizes open work and evidence for a project.
- `test_coverage_report`: groups requirements by linked test coverage.
- `triage_new_work_items`: reviews recent items and suggests next actions without changing them.

The prompt templates use the real tools in `src/tools.ts`, including `getProjectFieldsMetadata`, `getAvailableEnumOptionsForWorkItemType`, and `getWorkItem`.

<!-- book-nav:start -->
Previous: [Code Mode](code-mode.md) | Next: [Control what the AI can change](safe-writing.md)
<!-- book-nav:end -->
