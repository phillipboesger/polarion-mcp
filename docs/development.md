# Develop and test locally

## Local setup

Install dependencies, configure the Polarion connection, then build:

```bash
npm ci
cp .env.example .env
# Set API_BASE_URL and BEARER_TOKEN for local stdio or REST mode.
npm run build
```

See [configuration.md](./configuration.md) for environment variables and authentication details.

## Quality checks

Run `npm run lint`, `npm run typecheck`, `npm test`, `npm run test:coverage`, `npm run test:mutation`, `npm run test:e2e`, `npm run check:docs`, and `npm run check:package` as applicable. See [quality/e2e.md](./quality/e2e.md), [contribution guidelines](../.github/CONTRIBUTING.md#mutation-testing), [quality/static-analysis.md](./quality/static-analysis.md), and [quality/distribution.md](./quality/distribution.md).

## Common build problems

### SDK PDF Not Found

- SDK PDFs are not bundled. Copy files listed in `sdk/README.md` into `sdk/`.

### OpenAPI Generation Fails

- Ensure `openapi.json` exists at the repository root and use a valid `BEARER_TOKEN` for download.

### Missing Build Output

- Run `npm run build` to generate `build/`.

<!-- book-nav:start -->
Previous: [Repository overview](repository-overview.md) | Next: [Architecture](architecture.md)
<!-- book-nav:end -->
