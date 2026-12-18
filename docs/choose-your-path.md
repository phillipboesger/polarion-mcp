# Choose your path

Choose where the server runs before connecting your AI client.

```mermaid
flowchart LR
    Q1{"Does your team<br/>run a server?"} -->|yes| B["Path B<br/>connect to it"]
    Q1 -->|no| Q2{"Cloud app, team<br/>or automation?"}
    Q2 -->|yes| C["Path C<br/>host a server"]
    Q2 -->|"no: desktop app or IDE"| A["Path A<br/>run locally"]
```

Figure 2: Choose a setup path. Cloud apps include claude.ai, ChatGPT, Microsoft 365 Copilot and Copilot Studio.

## Path A: Run locally

Use this for a desktop app or IDE on your machine, such as Claude Desktop, Claude Code or VS Code. You need Node.js, access to Polarion and a personal access token. Follow [local setup with npm](guides/local-npm.md) and the [client guide](clients.md).

## Path B: Connect to a server

Use this when your team already runs polarion-mcp. Get its server URL and your Polarion personal access token. In your client, connect to the URL and sign in on the **Connect to Polarion** page with your token. See [Connect your client](clients.md) for supported clients and instructions.

## Path C: Host a server

Use this for cloud apps, shared team access or automation. You need a host with Docker, access to Polarion and an HTTPS endpoint reachable by your clients. Follow [server setup with Docker](guides/server-docker.md), then [connect your client](clients.md).

## Pick a profile

`MCP_PROFILE` decides how much the AI may change: `standard` reads and writes, `safe` asks before deletes, `readonly` never writes. Polarion permissions always apply on top. See [Control what the AI can change](safe-writing.md#pick-a-profile).

## Skills

The nine bundled skills give your assistant guidance for common Polarion tasks. See [Use and skills](use-and-skills.md) for examples and installation.

<!-- book-nav:start -->
Previous: [Overview](introduction.md) | Next: [Prerequisites: Polarion access, Node.js or Docker](guides/prerequisites.md)
<!-- book-nav:end -->
