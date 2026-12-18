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

1. **Where does the server run?** On your computer, on your team's server, or on a server you host. See [Choose your path](choose-your-path.md).
2. **What may the AI change?** Pick the `standard`, `safe` or `readonly` profile. See [Control what the AI can change](safe-writing.md#pick-a-profile).
3. **Which skills help?** Nine bundled skills teach the AI common Polarion tasks. See [Use and skills](use-and-skills.md).

## How this guide is organized

| Part | Read it when |
|---|---|
| Set up | You connect your first client: prerequisites, then one recipe. |
| Use and skills | It works and you want good results. |
| Safety and profiles | You decide what the AI may change. |
| Administration | You run a server for a team. |
| Troubleshooting | Something fails. |
| Quick reference | You look up a client, a term or the privacy notes. |

Every setting is listed in the [configuration reference](configuration.md) in the repository.

<!-- book-nav:start -->
Next: [Choose your path](choose-your-path.md)
<!-- book-nav:end -->
