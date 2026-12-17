# Overview

Polarion MCP connects an AI client to Polarion through the Model Context Protocol (MCP). The server calls the Polarion REST API using your personal access token. Each call has your own Polarion permissions.

```mermaid
flowchart LR
    A["Your AI client<br/>Claude, ChatGPT, Copilot, Cursor, ..."] -->|MCP| B["polarion-mcp<br/>on your machine or a server"]
    B -->|"REST API, with your token"| C[("Polarion")]
```

Figure 1: How a client reaches Polarion.

The AI can read, query and write work items, documents and test runs. In [Code Mode](code-mode.md), it uses `search` to find operations and `execute` to run them.

The server cannot grant permissions your token does not have. Available operations depend on your Polarion version and configuration. AI output can be wrong, so review changes and use previews where available. See [safe writing](safe-writing.md) and [Polarion versions](polarion-versioning.md).

## Three choices

1. **Where does your AI run?** Choose a local setup, an existing server, or a server you host. See [Choose your path](choose-your-path.md).
2. **What may the AI do?** Pick the `standard`, `safe` or `readonly` profile. See [configuration](configuration.md).
3. **Which skills help?** The nine bundled skills in [plugin/skills](../plugin/skills/) give the AI task-specific instructions. See the list in [Choose your path](choose-your-path.md#skills).

## Documentation map

Start with [prerequisites](guides/prerequisites.md), then [connect your client](clients.md). Learn about [usage](usage.md) and [Code Mode](code-mode.md). For controls, see [safe writing](safe-writing.md) and [configuration](configuration.md). If something fails, see [troubleshooting](troubleshooting.md).

<!-- book-nav:start -->
Next: [Choose your path](choose-your-path.md)
<!-- book-nav:end -->
