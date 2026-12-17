# Documentation

Reference and setup guides for Polarion MCP.

The full guide is built into one PDF with `npm run docs:book` (output in `build/book/`).

## Client setup

The [landing page](https://polarion-mcp.boesger.com/#clients) lists every client and both setups (Local and Server). All install guides live in this repository: start at the [client index](clients.md).

[clients.json](clients.json) drives the website, the README table and the generated guides in [guides/](guides/).

## Book chapters

<!-- book-index:start -->
### Front matter

- [Overview](introduction.md)
- [Choose your path](choose-your-path.md)

### Part I: Getting started

- [Prerequisites: Polarion access, Node.js or Docker](guides/prerequisites.md)
- [Local setup (npm / npx)](guides/local-npm.md)
- [Server setup (Docker)](guides/server-docker.md)
- [Connect your client](clients.md)

### Part II: Using it

- [Features](features.md)
- [Usage](usage.md)
- [Code Mode](code-mode.md)
- [Resources and Prompts](resources-and-prompts.md)
- [Control what the AI can change](safe-writing.md)

### Part III: Administration

- [Configuration](configuration.md)
- [Security](security.md)
- [Deployment](deployment.md)
- [Upgrade, uninstall and operate](operations.md)
- [Polarion Version Support and Upgrades](polarion-versioning.md)
- [Polarion MCP and the built-in MCP server in Polarion 2612](comparison.md)

### Part IV: Troubleshooting

- [Troubleshooting](troubleshooting.md)

### Part V: For contributors

- [Repository overview](repository-overview.md)
- [Develop and test locally](development.md)
- [Architecture](architecture.md)
- [OpenAPI and Tool Generation](openapi-and-generation.md)
- [Extension seams](extensions.md)
- [Live tests against a real Polarion](live-tests.md)
- [Contributing](../.github/CONTRIBUTING.md)

### Appendix

- [Glossary](glossary.md)
- [Privacy policy](privacy.md)
- [Publishing and discovery](publishing.md)
- [Tool catalogue](tool-catalogue.md)
- [Connect Claude Desktop](guides/clients/claude-desktop.md)
- [Connect claude.ai](guides/clients/claude-web-desktop.md)
- [Connect Claude Code](guides/clients/claude-code.md)
- [Connect Claude API](guides/clients/claude-api.md)
- [Connect ChatGPT connector](guides/clients/chatgpt-apps.md)
- [Connect Custom GPT Actions](guides/clients/custom-gpt.md)
- [Connect OpenAI Responses API](guides/clients/openai-api.md)
- [Connect OpenAI Agents SDK](guides/clients/openai-agents.md)
- [Connect Codex](guides/clients/codex-cli.md)
- [Connect Microsoft Copilot Studio](guides/clients/copilot-studio.md)
- [Connect GitHub Copilot](guides/clients/github-copilot.md)
- [Connect Antigravity (CLI + IDE)](guides/clients/antigravity.md)
- [Connect Gemini (Enterprise)](guides/clients/gemini-enterprise.md)
- [Connect Cursor](guides/clients/cursor.md)
- [Connect Windsurf / Cascade](guides/clients/windsurf.md)
- [Connect JetBrains AI Assistant](guides/clients/jetbrains-ai.md)
- [Connect Docker team server](guides/clients/docker.md)
- [Connect Other MCP client (starts a local program)](guides/clients/generic-stdio.md)
- [Connect Other MCP client (connects by URL)](guides/clients/generic-http.md)
- [Connect REST wrapper / OpenAPI](guides/clients/rest-wrapper.md)
- [Connect n8n workflow](guides/clients/n8n.md)
- [Connect Microsoft 365 Copilot / Teams](guides/clients/m365-copilot.md)
- [Connect Mistral Le Chat](guides/clients/mistral-le-chat.md)
- [Connect Open WebUI or LibreChat with your own models](guides/clients/self-hosted.md)
- [Connect Ollama with Open WebUI or LibreChat](guides/clients/ollama.md)
- [Connect vLLM with Open WebUI or LibreChat](guides/clients/vllm.md)
- [Connect OpenRouter with Open WebUI or LibreChat](guides/clients/openrouter.md)
<!-- book-index:end -->

## Guides

| Document | Description |
|---|---|
| [Architecture](architecture.md) | Server components, transports, and request flow. |
| [Configuration](configuration.md) | Environment variables and configuration behavior. |
| [Deployment](deployment.md) | Deployment targets, reverse proxy setup, and operations. |
| [Extension seams](extensions.md) | Synthetic tools, policy, audit, authentication, and instance resolver interfaces. |
| [Features](features.md) | Supported server features and behavior. |
| [Live tests](live-tests.md) | Running integration tests against a live Polarion instance. |
| [OpenAPI and generation](openapi-and-generation.md) | How the API specification and generated tools are maintained. |
| [Polarion versioning](polarion-versioning.md) | Compatibility and version considerations. |
| [Distribution quality](quality/distribution.md) | Package and container distribution checks. |
| [End-to-end conformance](quality/e2e.md) | MCP, OAuth, REST wrapper, and container conformance checks. |
| [Supply chain verification](quality/supply-chain.md) | Provenance, image signatures, and verification commands. |
| [Agent evals](quality/evals.md) | Offline validation and optional agent tool-selection evals. |
| [REST API coverage](quality/rest-coverage.md) | Generated operation coverage and Polarion version differences. |
| [Static analysis](quality/static-analysis.md) | CodeQL, ESLint, Gitleaks and audit: what runs in CI and how to read it. |
| [Repository overview](repository-overview.md) | Repository layout and development entry points. |
| [Resources and prompts](resources-and-prompts.md) | MCP resources, live resource templates, and prompts. |
| [Polarion Claude Code plugin](../plugin/README.md) | MCP server configuration and the bundled workflow skills. |
| [Security](security.md) | Authentication, authorization, and security controls. |
| [Troubleshooting](troubleshooting.md) | Common setup and runtime issues. |
| [Usage](usage.md) | Calling tools and using the server. |
| [Client manifest](clients.json) | Structured client transport, authentication, and setup metadata. |
| [Client manifest schema](clients.schema.json) | JSON Schema for the client setup manifest. |
| [Product page](index.html) | Project website and feature overview. |

Return to the [project landing page](../README.md).
