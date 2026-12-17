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

### Part I: Set up

- [Prerequisites: Polarion access, Node.js or Docker](guides/prerequisites.md)
- [Recipe A: run locally](guides/local-npm.md)
- [Recipe B: connect to your team's server](guides/connect-to-server.md)
- [Recipe C: host a server](guides/server-docker.md)

### Part II: Use and skills

- [Use and skills](use-and-skills.md)

### Part III: Safety and profiles

- [Control what the AI can change](safe-writing.md)

### Part IV: Administration

- [Admin essentials](admin.md)

### Part V: Troubleshooting

- [Troubleshooting](troubleshooting.md)

### Quick reference

- [Connect your client](clients.md)
- [Glossary](glossary.md)
- [Privacy policy](privacy.md)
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
