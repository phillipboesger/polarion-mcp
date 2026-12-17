# Polarion MCP plugin

Claude Code asks for the Polarion REST URL and bearer token when the plugin is enabled. Other clients read `API_BASE_URL` and `BEARER_TOKEN` from the environment or prompt for their own variables. The plugin starts the published package with `npx` over stdio.

Install with:

```
/plugin install polarion-mcp --marketplace phillipboesger/polarion-mcp
```

The plugin includes nine skills: query syntax, requirement authoring, traceability audit, document review, test management, safe writes, work item and document editing, workflow actions and status, and reporting and bulk queries. The server serves these skills to clients that support Skills over MCP (SEP-2640) through `skills/list`, `skills/get` and `skill://` resources. The server's MCP prompts include requirement review, trace gap analysis, release readiness, test coverage, and new-item triage workflows.

Keep your token private and use a least-privilege Polarion account. Set `MCP_READ_ONLY=true` for read-only access. The optional environment variables `MCP_TOOLS` and `MCP_MODE=full` control the available tools and mode.

Try asking:

- Find requirements without linked test cases.
- Summarize the open work items in my project.
- Review this document for unclear requirements.

See the [privacy policy](https://polarion-mcp.boesger.com/privacy.html). For support, open a [GitHub issue](https://github.com/phillipboesger/polarion-mcp/issues).
