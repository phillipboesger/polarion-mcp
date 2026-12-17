# Choose your path

Choose where the server runs before connecting your AI client.

```mermaid
flowchart TD
    A{Does your team already run<br/>a polarion-mcp server?} -->|Yes| B[Path B: connect to it]
    A -->|No| C{Is your AI a cloud app or shared<br/>by a team or automation?}
    C -->|Yes| D[Path C: host a server]
    C -->|No: desktop app or IDE| E[Path A: run locally]
```

Figure 2: Choose a setup path. Cloud apps include claude.ai, ChatGPT, Microsoft 365 Copilot and Copilot Studio.

## Path A: Run locally

Use this for a desktop app or IDE on your machine, such as Claude Desktop, Claude Code or VS Code. You need Node.js, access to Polarion and a personal access token. Follow [local setup with npm](guides/local-npm.md) and the [client guide](clients.md).

## Path B: Connect to a server

Use this when your team already runs polarion-mcp. Get its server URL and your Polarion personal access token. In your client, connect to the URL and sign in on the **Connect to Polarion** page with your token. See [Connect your client](clients.md) for supported clients and instructions.

## Path C: Host a server

Use this for cloud apps, shared team access or automation. You need a host with Docker, access to Polarion and an HTTPS endpoint reachable by your clients. Follow [server setup with Docker](guides/server-docker.md), then [connect your client](clients.md).

## Pick a profile

Set `MCP_PROFILE` to choose defaults. Explicit settings override the profile. Polarion permissions still apply. See [configuration](configuration.md) and [safe writing](safe-writing.md).

| Profile | What it allows | When to pick it |
| --- | --- | --- |
| `standard` | Reads and writes, without server confirmation by default. | You want the default behavior. |
| `safe` | Reads and writes; enables `MCP_CONFIRM_DESTRUCTIVE` and `MCP_MARK_UNTRUSTED`. | You want confirmation for classified destructive calls and labels on user-written text. |
| `readonly` | Blocks writes and enables the safe switches. | The AI only needs to read. |

Confirmation does not cover every write. Client support and explicit settings affect its behavior. See [safe writing](safe-writing.md).

## Skills

The nine bundled skills provide instructions for specific tasks:

- **document-review**: Review a LiveDoc and propose comments.
- **polarion-query-syntax**: Build and refine work item search queries.
- **reporting-and-bulk-queries**: Query and page data for reports.
- **requirement-authoring**: Draft and safely create verifiable requirements.
- **safe-writes**: Preview and verify writes.
- **test-management**: Manage test runs and import results.
- **traceability-audit**: Find gaps in work item relationships.
- **work-item-and-document-editing**: Edit work items and documents.
- **workflow-actions-and-status**: Change status with workflow safeguards.

See [the skills](../plugin/skills/) for details.

<!-- book-nav:start -->
Previous: [Overview](introduction.md) | Next: [Prerequisites: Polarion access, Node.js or Docker](guides/prerequisites.md)
<!-- book-nav:end -->
