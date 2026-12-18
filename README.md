<div align="center">

# Polarion MCP

**Your Polarion work, one conversation away.**

Find requirements, review documents and prepare test runs through your AI assistant.
An open-source [Model Context Protocol](https://modelcontextprotocol.io) server that exposes **every Polarion REST operation** (304 tools, generated from the current API definition).

[![CI](https://github.com/phillipboesger/polarion-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/phillipboesger/polarion-mcp/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/polarion-mcp)](https://www.npmjs.com/package/polarion-mcp)
[![Docker image](https://img.shields.io/badge/ghcr.io-polarion--mcp-2496ED?logo=docker&logoColor=white)](https://github.com/phillipboesger/polarion-mcp/pkgs/container/polarion-mcp)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

[**Connect your assistant**](https://polarion-mcp.boesger.com/#clients) · [Tool catalog](src/tools.ts)

<img src="docs/assets/site-hero.png" alt="Polarion MCP works with Claude, ChatGPT, Gemini, VS Code, Copilot, Cursor and Codex." width="900" />

<a href="https://polarion-mcp.boesger.com/#demo"><img src="https://raw.githubusercontent.com/phillipboesger/polarion-mcp/main/docs/assets/demo-loop.gif" alt="Claude links new test cases to Polarion requirements, then reads them back to verify." width="900" /></a>

<sub>Real claude.ai session, sped up. <a href="https://polarion-mcp.boesger.com/#demo">Watch the 60-second demo</a></sub>

</div>

<details>
<summary>On this page</summary>

- [Is this for you?](#is-this-for-you)
- [Quick start](#quick-start)
- [Your options](#your-options)
- [What is inside](#what-is-inside)
- [Supported clients](#supported-clients)
- [FAQ](#faq)
- [Documentation](#documentation)
- [Feedback and community](#feedback-and-community)
- [License](#license)

</details>


OAuth clients can request `polarion:read` for read-only access. The `polarion:write` and legacy `polarion` scopes allow writes subject to server and Polarion permissions.

## Is this for you?

**Yes, if**

- you use Siemens Polarion ALM 2512 or newer (2506 works with [some limits](docs/polarion-versioning.md#supported-polarion-releases)) and can use its REST API with a personal access token (PAT),
- you want Claude, ChatGPT, Copilot, Cursor, Codex or a local model to read and change work items, LiveDocs, test runs and plans,
- you want to decide where the server runs: on your computer or on your own host. There is no public relay.

**Probably not, if**

- you cannot reach the Polarion REST API,
- you are looking for a hosted service that you only sign up for,
- you run Polarion 2612, need a small set of everyday tools and want nothing to deploy. Its built-in MCP server may be enough ([comparison](docs/comparison.md)).

Things you can ask once it is connected:

- "Which approved requirements in project X have no linked test case?"
- "Read the braking section of this LiveDoc and point out requirements that cannot be tested."
- "Draft three test cases for this requirement. Preview them first."
- "What is still open for release 2.0?"

## Quick start

You need Node.js 22+, your Polarion REST URL (it ends in `/polarion/rest/v1`) and a PAT.

**Claude Code**

Marketplace: `/plugin install polarion-mcp --marketplace phillipboesger/polarion-mcp`

```bash
claude mcp add --env API_BASE_URL=https://YOUR-POLARION/polarion/rest/v1 --env BEARER_TOKEN=YOUR_PAT --transport stdio polarion -- npx -y polarion-mcp
```

**Claude Desktop, Cursor and most other local clients**

```json
{
  "mcpServers": {
    "polarion": {
      "command": "npx",
      "args": ["-y", "polarion-mcp"],
      "env": {
        "API_BASE_URL": "https://YOUR-POLARION/polarion/rest/v1",
        "BEARER_TOKEN": "YOUR_PAT"
      }
    }
  }
}
```

**Kiro**

[![Add to Kiro](https://kiro.dev/images/add-to-kiro.svg)](https://kiro.dev/launch/mcp/add?name=polarion&config=%7B%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22polarion-mcp%22%5D%2C%22env%22%3A%7B%22API_BASE_URL%22%3A%22https%3A%2F%2FYOUR-POLARION%2Fpolarion%2Frest%2Fv1%22%2C%22BEARER_TOKEN%22%3A%22YOUR_PAT%22%7D%7D)

Then replace the two placeholders in Kiro's MCP config.

**Docker (HTTP server, each caller sends their own PAT)**

```bash
docker run -d --name polarion-mcp -p 127.0.0.1:3000:3000 \
  -e API_BASE_URL=https://YOUR-POLARION/polarion/rest/v1 \
  -e MCP_ALLOWED_HOSTS=localhost:3000,127.0.0.1:3000 \
  ghcr.io/phillipboesger/polarion-mcp:1.12.2
```

The endpoint is `http://localhost:3000/mcp`. To check the connection, ask your assistant: "Which Polarion projects can I see?" Step-by-step guides with troubleshooting: [local setup](docs/guides/local-npm.md) · [server setup](docs/guides/server-docker.md).

## Your options

### Where it runs

| Option | Pick it when | Polarion sign-in | Guide |
|---|---|---|---|
| **Local** (`npx`, stdio) | Your client runs on your computer | Your PAT | [Local setup](docs/guides/local-npm.md) |
| **Shared server** (Docker, Streamable HTTP) | A team shares one server | Each user's own PAT | [Server setup](docs/guides/server-docker.md) |
| **Shared server + OAuth** (public HTTPS) | claude.ai, ChatGPT and other cloud clients | Browser sign-in with the user's PAT | [Server setup](docs/guides/server-docker.md) |
| **REST / OpenAPI wrapper** | Custom GPT Actions, n8n, your own scripts | API key; all calls use one server-side PAT | [REST wrapper](docs/guides/clients/rest-wrapper.md) |

Also available: a `.mcpb` bundle for Claude Desktop on the [releases page](https://github.com/phillipboesger/polarion-mcp/releases), a [Python launcher](python/README.md) (`uvx polarion-alm-mcp`, still needs Node.js; the PyPI package `polarion-mcp` belongs to another project) and [hosting on the Polarion server itself](docs/deployment.md#on-the-polarion-server-itself-behind-its-apache).

### What the AI may do

By default it can read and write whatever your PAT allows, without a server prompt per call. Narrow that with environment variables:

| You want | Setting |
|---|---|
| Read only | `MCP_READ_ONLY=true` |
| Only selected operations | `MCP_TOOLS=getWorkItem,search_work_items,patchWorkItem` |
| Read everything, write selected operations | `MCP_TOOLS=all-reads,patchWorkItem` |
| Call rules per tool (read-only, confirmation, block; use a restricted Polarion token to limit projects) | `MCP_POLICY` (JSON file or inline JSON) |
| Confirmation for destructive calls, Polarion text marked as untrusted | `MCP_PROFILE=safe` |
| Audit tool-call metadata | `MCP_AUDIT_LOG` (JSONL file path) |
| A limit on tool calls per user and minute | `MCP_RATE_LIMIT_TOOLS=60` |
| A preview of one write without saving | `dry_run: true` on the call |
| Refuse an update if the item changed since it was read (checked just before the write) | `expected_updated` on `patchWorkItem` / `patchDocument` |

Confirmation does not cover every bulk write, and a preview is not an approval. Details: [restrict what the AI can do](docs/safe-writing.md#profiles-tool-allowlists-and-policy) · [security](docs/security.md).

### How the AI sees the API

| Mode | Tools the client lists | Pick it when |
|---|---|---|
| **Code Mode** (default) | `search` and `execute`: the model looks up operations, then runs one sandboxed script | Almost always. Keeps the context small ([measurements](docs/code-mode.md#token-cost)) |
| **Full** (`MCP_MODE=full`) | Every operation as its own tool | Your client cannot approve `execute`, or you need every tool visible |

## What is inside

![Your AI client sends tool calls to Polarion MCP, which turns them into REST requests against your Polarion](docs/assets/site-flow.png)

The server generates 304 operations from the Polarion API definition: work items, LiveDocs and pages, test management, plans, collections, projects, users and configuration ([tool catalog](src/tools.ts)). Some need a newer [Polarion release](docs/polarion-versioning.md).

On top of the plain REST calls:

- Higher-level tools search work items by structured filters, lint queries, trace links, read LiveDocs as Markdown, change status after checking required fields, upload attachments and wait for jobs ([usage](docs/usage.md#composite-tools)).
- Wrong enum values, custom-field keys and user references on work items are refused before the call.
- **History:** `get_object_history` shows what changed and when across work items, LiveDocs, pages, test runs, plans and collections, with the author when available. It works even without permission to list repository revisions ([usage](docs/usage.md#composite-tools)).
- **Safer writing:** use Markdown for rich text, `expected_updated` to refuse stale writes, and read-back verification for supported writes ([features](docs/features.md#polarion-specific-behavior)).
- **Nine ready-made skills:** compatible [Skills over MCP](https://modelcontextprotocol.io/specification/2026-07-28) clients can load document-review, polarion-query-syntax, reporting-and-bulk-queries, requirement-authoring, safe-writes, test-management, traceability-audit, work-item-and-document-editing and workflow-actions-and-status. They give the assistant Polarion query and safe writing guidance without extra prompts.
- Operators get HTTP proxy and private CA support, JSON logs, upload allowlists ([configuration](docs/configuration.md)), MIT source, an attested CycloneDX SBOM, build provenance and signed container images ([supply chain](docs/quality/supply-chain.md)).

## Supported clients

Each name opens its setup guide.

<!-- clients:start -->
| You use | Runs on your computer | Needs a server |
|---|---|---|
| **Claude** | [Claude Desktop](https://github.com/phillipboesger/polarion-mcp/blob/main/docs/guides/clients/claude-desktop.md) · [Claude Code](https://github.com/phillipboesger/polarion-mcp/blob/main/docs/guides/clients/claude-code.md) | [claude.ai](https://github.com/phillipboesger/polarion-mcp/blob/main/docs/guides/clients/claude-web-desktop.md) · [API](https://github.com/phillipboesger/polarion-mcp/blob/main/docs/guides/clients/claude-api.md) |
| **ChatGPT / OpenAI** | [Agents SDK](https://github.com/phillipboesger/polarion-mcp/blob/main/docs/guides/clients/openai-agents.md) · [Codex](https://github.com/phillipboesger/polarion-mcp/blob/main/docs/guides/clients/codex-cli.md) | [ChatGPT](https://github.com/phillipboesger/polarion-mcp/blob/main/docs/guides/clients/chatgpt-apps.md) · [Custom GPT](https://github.com/phillipboesger/polarion-mcp/blob/main/docs/guides/clients/custom-gpt.md) · [OpenAI API](https://github.com/phillipboesger/polarion-mcp/blob/main/docs/guides/clients/openai-api.md) |
| **Microsoft** | [GitHub Copilot](https://github.com/phillipboesger/polarion-mcp/blob/main/docs/guides/clients/github-copilot.md) | [Copilot Studio](https://github.com/phillipboesger/polarion-mcp/blob/main/docs/guides/clients/copilot-studio.md) · [M365 Copilot](https://github.com/phillipboesger/polarion-mcp/blob/main/docs/guides/clients/m365-copilot.md) |
| **Google** | [Antigravity](https://github.com/phillipboesger/polarion-mcp/blob/main/docs/guides/clients/antigravity.md) | [Gemini (Enterprise)](https://github.com/phillipboesger/polarion-mcp/blob/main/docs/guides/clients/gemini-enterprise.md) |
| **Mistral** | none | [Le Chat](https://github.com/phillipboesger/polarion-mcp/blob/main/docs/guides/clients/mistral-le-chat.md) |
| **Editors and IDEs** | [Cursor](https://github.com/phillipboesger/polarion-mcp/blob/main/docs/guides/clients/cursor.md) · [Windsurf](https://github.com/phillipboesger/polarion-mcp/blob/main/docs/guides/clients/windsurf.md) · [JetBrains](https://github.com/phillipboesger/polarion-mcp/blob/main/docs/guides/clients/jetbrains-ai.md) | none |
| **Self-hosted, automation, custom** | [MCP, local](https://github.com/phillipboesger/polarion-mcp/blob/main/docs/guides/clients/generic-stdio.md) | [Docker](https://github.com/phillipboesger/polarion-mcp/blob/main/docs/guides/clients/docker.md) · [MCP, by URL](https://github.com/phillipboesger/polarion-mcp/blob/main/docs/guides/clients/generic-http.md) · [REST / OpenAPI](https://github.com/phillipboesger/polarion-mcp/blob/main/docs/guides/clients/rest-wrapper.md) · [n8n](https://github.com/phillipboesger/polarion-mcp/blob/main/docs/guides/clients/n8n.md) · [Open WebUI](https://github.com/phillipboesger/polarion-mcp/blob/main/docs/guides/clients/self-hosted.md) · [Ollama](https://github.com/phillipboesger/polarion-mcp/blob/main/docs/guides/clients/ollama.md) · [vLLM](https://github.com/phillipboesger/polarion-mcp/blob/main/docs/guides/clients/vllm.md) · [OpenRouter](https://github.com/phillipboesger/polarion-mcp/blob/main/docs/guides/clients/openrouter.md) |
<!-- clients:end -->

The [client index](docs/clients.md) shows local and server support per client and how each guide was verified. Any other MCP client works through the "MCP, local" or "MCP, by URL" guide.

## FAQ

<!-- faq:start -->
<details><summary>Which setup do I need?</summary>

Local: your client starts the server on your computer with `npx`. Server: you host the server with Docker and the client connects by URL; claude.ai and ChatGPT need it. Custom GPT Actions and n8n use the REST wrapper on a server.

</details>
<details><summary>How do I create a Polarion personal access token (PAT)?</summary>

Polarion user page > Personal Access Token > name and expiry > Create Token. Copy it at once, it is shown only once. If the page says token generation is not allowed, your administrator must enable `com.siemens.polarion.rest.security.restApiToken.enabled=true`.

</details>
<details><summary>Is my data safe? Which permissions apply?</summary>

Polarion enforces the permissions of the token owner. Server mode uses each caller's own token and the server stores none. Tool results go to your AI provider, so your organization's data policies apply.

</details>
<details><summary>Can I limit the server to read-only?</summary>

Yes: set `MCP_READ_ONLY=true` and restart. To allow only some operations, list them in `MCP_TOOLS`, for example `all-reads,patchWorkItem`. In write-enabled sessions every write tool can preview with `dry_run: true`.

</details>
<details><summary>My AI client says "Disconnected" or "Failed to connect".</summary>

Local: run `npx -y polarion-mcp` in a terminal with the same values to see the real error (Node older than 22 and JSON typos are common). Server: open `https://YOUR-SERVER/health`, then read `docker logs polarion-mcp`.

</details>

More answers: [docs/troubleshooting.md](docs/troubleshooting.md).
<!-- faq:end -->

## Documentation

The guide goes from the big picture to the details: start with the [overview](docs/introduction.md), then [choose your path](docs/choose-your-path.md). The same guide is attached as a PDF to the [latest release](https://github.com/phillipboesger/polarion-mcp/releases/latest).

| I want to | Read |
|---|---|
| Set it up | [Prerequisites](docs/guides/prerequisites.md) · [Run locally](docs/guides/local-npm.md) · [Connect to a server](docs/guides/connect-to-server.md) · [Host a server](docs/guides/server-docker.md) · [Clients](docs/clients.md) |
| Use it | [Use and skills](docs/use-and-skills.md) · [Usage](docs/usage.md) · [Code Mode](docs/code-mode.md) |
| Control what the AI may do | [Safety and profiles](docs/safe-writing.md) |
| Run it for a team | [Admin essentials](docs/admin.md) · [Configuration](docs/configuration.md) · [Deployment](docs/deployment.md) · [Security](docs/security.md) |
| Fix a problem | [Troubleshooting](docs/troubleshooting.md) · [Glossary](docs/glossary.md) |
| Understand or extend it | [Architecture](docs/architecture.md) · [Extensions](docs/extensions.md) · [All documents](docs/README.md) |
| Find releases and listings | [Releases](https://github.com/phillipboesger/polarion-mcp/releases) · [Official MCP Registry](https://registry.modelcontextprotocol.io/?q=io.github.phillipboesger%2Fpolarion-mcp) · [Glama](https://glama.ai/mcp/servers/phillipboesger/polarion-mcp) · [Publishing](docs/publishing.md) |

## Feedback and community

**Support, feedback and questions:** [open an issue](https://github.com/phillipboesger/polarion-mcp/issues). Include what you tried, your client and server mode, and what you expected. Leave credentials out.

**Privacy:** [privacy policy](https://polarion-mcp.boesger.com/privacy.html).

Nothing documented for your case? Open an issue or PR on the repo and go wild. A clearer example, a small fix or a new integration can help the next team. Read [Contributing](.github/CONTRIBUTING.md) for source builds and checks. Report vulnerabilities through the [security policy](.github/SECURITY.md).

Built by [Phillip Bösger](https://github.com/phillipboesger), building on [@Jonasdero](https://github.com/Jonasdero).

## License

[MIT](LICENSE) © Phillip Bösger
