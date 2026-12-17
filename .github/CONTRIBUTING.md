# Contributing

See [Develop and test locally](../docs/development.md) for setup and common build problems.

## Setup

Use Node.js 22 or newer. Install dependencies, then build:

```bash
npm ci --ignore-scripts
npm run build
```

Runtime environment variables are documented in [docs/configuration.md](../docs/configuration.md). Avoid putting credentials in commits, logs, or examples.

## Make changes

Keep changes focused and follow the existing TypeScript and documentation style. `src/tools.ts` is generated; update it through `npm run regenerate` rather than editing it directly. When runtime behavior changes, update the relevant docs and tests.

## Quality checks

Run the checks relevant to the change. The core suite is:

```bash
npm run lint
npm run typecheck
npm test
npm run check:docs
```

`npm run verify:setup` runs typecheck, lint, the strict docs check, the package check and the full test suite in one command. It fails on any skipped test. Add `--ui` for the docs browser tests. `npm run verify:setup:docker` adds the live tests against a Polarion you run yourself; see [docs/live-tests.md](../docs/live-tests.md).

Additional gates are `npm run test:coverage`, `npm run test:mutation`, `npm run test:e2e`, and `npm run check:package`. See [docs/quality/e2e.md](../docs/quality/e2e.md), [docs/quality/static-analysis.md](../docs/quality/static-analysis.md), and [docs/quality/distribution.md](../docs/quality/distribution.md).

Two release-related gates run without a tag: `npm run check:release-packages` packs the ZIP and .mcpb from the current `build/` (run `npm run build` first) with the exact release.yml steps and proves both artifacts run, and `npm run check:client-compat` connects old (2025-era) and new (2026-07-28) MCP clients over stdio and HTTP to the local build — add `-- --image <tag>` to test a Docker image instead.

For a real Polarion integration run, see [docs/live-tests.md](../docs/live-tests.md). Do not run it against production data.

## Mutation testing

Run `npm run test:mutation` to compile the tests and run the OAuth, sealing, guards, tool-filter and executor mutation projects, or `MUTATION_MODULE=sealed npm run test:mutation:module` for one. The weekly workflow runs each project as its own matrix job. Configuration and module-specific test commands are in [`tests/stryker.config.mjs`](../tests/stryker.config.mjs).

For one module:

```bash
npm run test:compile
MUTATION_MODULE=oauth npx --no-install stryker run tests/stryker.config.mjs
```

Reports and incremental results are written to the gitignored `reports/mutation/` directory. Review the generated reports locally; keep run histories and detailed findings outside the repository.

## Pull requests

Use a focused branch and a clear commit message. Describe the behavior changed and list the verification commands and results. Do not include generated build output, credentials, or local Polarion SDK PDFs.

<!-- book-nav:start -->
Previous: [Live tests against a real Polarion](../docs/live-tests.md) | Next: [Privacy policy](../docs/privacy.md)
<!-- book-nav:end -->
