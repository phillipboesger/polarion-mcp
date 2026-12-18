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

- [Client matrix](clients.md)
- [Glossary](glossary.md)
- [Privacy policy](privacy.md)
<!-- book-index:end -->

## Reference

Details the guide links to. Not part of the PDF.

### Using the server

| Document | Description |
|---|---|
| [Features](features.md) | Supported server features and behavior. |
| [Usage](usage.md) | Calling tools and using the server. |
| [Code Mode](code-mode.md) | How `search` and `execute` work, with token measurements. |
| [Tool catalogue](tool-catalogue.md) | Every operation, grouped by area. |
| [Resources and prompts](resources-and-prompts.md) | MCP resources, live resource templates, and prompts. |
| [Polarion Claude Code plugin](../plugin/README.md) | MCP server configuration and the bundled workflow skills. |
| [Comparison](comparison.md) | This server and the MCP server built into Polarion 2612. |

### Running a server

| Document | Description |
|---|---|
| [Configuration](configuration.md) | Environment variables and configuration behavior. |
| [Deployment](deployment.md) | Deployment targets and reverse proxy setup. |
| [Security](security.md) | Authentication, authorization, and security controls. |
| [Operations](operations.md) | Upgrade, uninstall and operate. |
| [Polarion versioning](polarion-versioning.md) | Compatibility and version considerations. |
| [Supply chain verification](quality/supply-chain.md) | Provenance, image signatures, and verification commands. |

### Developing the server

| Document | Description |
|---|---|
| [Contributing](../.github/CONTRIBUTING.md) | Setup, commands, checks and pull requests. |
| [Repository overview](repository-overview.md) | Repository layout and development entry points. |
| [Development](development.md) | Develop and test locally. |
| [Architecture](architecture.md) | Server components, transports, and request flow. |
| [OpenAPI and generation](openapi-and-generation.md) | How the API specification and generated tools are maintained. |
| [Extension seams](extensions.md) | Synthetic tools, policy, audit, authentication, and instance resolver interfaces. |
| [Live tests](live-tests.md) | Running integration tests against a live Polarion instance. |
| [Publishing](publishing.md) | Release channels, registries and listings. |

### Quality checks

| Document | Description |
|---|---|
| [End-to-end conformance](quality/e2e.md) | MCP, OAuth, REST wrapper, and container conformance checks. |
| [REST API coverage](quality/rest-coverage.md) | Generated operation coverage and Polarion version differences. |
| [Static analysis](quality/static-analysis.md) | CodeQL, ESLint, Gitleaks and audit: what runs in CI and how to read it. |
| [Distribution quality](quality/distribution.md) | Package and container distribution checks. |
| [Agent evals](quality/evals.md) | Offline validation and optional agent tool-selection evals. |

### Data files

[Client manifest](clients.json) and its [schema](clients.schema.json) · [Product page](index.html)

Return to the [project landing page](../README.md).
