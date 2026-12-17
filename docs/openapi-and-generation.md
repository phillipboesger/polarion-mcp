# OpenAPI and Tool Generation

`src/tools.ts` (the `toolDefinitionMap` and `securitySchemes`) is generated from a
Polarion OpenAPI definition. Everything else in `src/` is hand-written and is never
touched by regeneration.

## Spec source

- Default: the public Polarion demo spec — `https://testdrive.polarion.com/polarion/sdk/doc/rest/polarionrest.json` (no auth). This keeps the public repo reproducible.
- Override with `SPEC_URL` to target a specific version's published REST spec, or your own instance's `/<base>/rest/v1/definition` (set `BEARER_TOKEN` too for an authenticated instance):

  ```bash
  SPEC_URL="https://your-polarion-server/polarion/rest/v1/definition" BEARER_TOKEN="..." npm run regenerate
  ```

## Regeneration pipeline

`npm run regenerate` (alias: `npm run update`) chains:

1. `download-spec` — fetch the OpenAPI JSON into `openapi.json` (gitignored).
2. `fix-sparse-fields` — simplify the `sparseFields` schema for MCP-friendly `fields` input.
3. `generate-mcp` — run `openapi-mcp-generator` into `.gen/` (gitignored); never into the repo tree.
4. `generate-tools` — chains two steps into `src/tools.ts`:
   - `scripts/generate-tools.mjs` extracts only `toolDefinitionMap` + `securitySchemes` from `.gen/src/index.ts`, injecting `dry_run` (mutating tools) and MCP `annotations` (`readOnlyHint`/`destructiveHint`/`idempotentHint`/`openWorldHint`, derived from the HTTP method) into every tool.
   - `scripts/enrich-tool-metadata.mjs` then adds, on top of that: a "Scope: ..." sentence + named alternative for tool pairs that share a resource at two *scopes* (e.g. `getAllWorkItems` vs. `getWorkItems`, `getGlobalEnumeration` vs. `getProjectEnumeration`); a "Cardinality: ..." sentence + named alternative on single-item vs. collection tools; rich parameter descriptions (`PARAM_DESCRIPTIONS` in `scripts/lib/entry-utils.mjs`); truthful "Effect" and `dry_run` "Tip" notes; curated leads (`TOOL_GUIDANCE` in `scripts/lib/tool-guidance.mjs`); and curated `Examples` JSON argument objects plus `Selection` guidance from `scripts/lib/tool-examples.mjs`. Keep examples to declared input property names and cross-reference both members of a confusable pair. The regression tests validate those conditions. `scripts/enrich-response-format.mjs` adds the optional `response_format` selector to generated GET tools. These enrichment scripts run during `npm run generate-tools`; add or update their data instead of editing `src/tools.ts` directly.
   - `scripts/enrich-output-schemas.mjs` then adds an `outputSchema` (JSON Schema for the success response body) to every tool whose OpenAPI operation declares a JSON response, resolved from `openapi.json`'s `components/schemas` (including nested `$ref`s). Tools whose success response has no JSON body (e.g. most `204 No Content` deletes) are intentionally left without one — that's accurate, not a gap. This step is a no-op if `openapi.json` isn't present (i.e. run outside the full regeneration pipeline).
   - All enrichment passes are idempotent — safe to rerun directly against `src/tools.ts` (see `scripts/lib/entry-utils.mjs` for the shared text-editing helpers).
5. `build` + `test` — compile and run the suite so a broken regeneration fails loudly.

Because step 4 extracts only the two data structures, the hand-written modular
architecture (server factory, the three transports, executor, etc.) is preserved.

## Automation

- The `Update Polarion tools` workflow (`.github/workflows/update-tools.yml`) runs the pipeline on a weekly schedule and via manual dispatch (with an optional `spec_url` input), then opens a pull request when `src/tools.ts` changed.
- Enabling PR creation requires "Allow GitHub Actions to create and approve pull requests" under Settings → Actions → General → Workflow permissions.

## Notes

- Generated/intermediate artifacts (`openapi.json`, `.gen/`) are gitignored; only `src/tools.ts` is committed.
- Invalid MCP property names (e.g. bracketed `page[size]`) are normalized generically at runtime by `sanitizeInputSchema`/`nameMap` in `src/utils.ts`, so no post-generation patching is required.
- `src/tools.ts` carries a generated header and a tool count; do not edit it by hand — rerun the pipeline instead.


## How versioning works

The tool surface in `src/tools.ts` is generated from a Polarion OpenAPI definition. The committed file currently contains 304 tool definitions. That count describes the generated operations, not a guarantee that every operation works identically on every Polarion release or instance. Runtime behavior also depends on Polarion configuration and permissions.

The default regeneration source is the public Polarion demo definition. To target another published definition, set `SPEC_URL`; an authenticated instance may also require `BEARER_TOKEN`. See [OpenAPI and generation](./openapi-and-generation.md).

## Updating the generated tool surface

Run `npm run regenerate` locally, optionally setting `SPEC_URL` and `BEARER_TOKEN`. The `Update Polarion tools` GitHub workflow also supports manual dispatch and runs weekly against its default source. It opens a pull request when the generated file changes. If the default demo definition has fewer operations than the committed surface (for example while the demo still serves an older release than 2612), the scheduled run is skipped with a notice; dispatch it manually with `spec_url` to regenerate from a newer definition. Review changes and run the project quality checks before merging.

Regeneration updates the generated `src/tools.ts`; handwritten runtime modules are preserved. The process runs build and tests. It does not establish compatibility with every Polarion release, so verify important operations against the target version, using the live test suite where available.

## Adding a Polarion release

1. Build and push the release's Polarion Docker image.
2. Add the release to [polarion-versions.json](./polarion-versions.json) with `allowFailure: true` initially. This makes its live matrix job non-blocking while the image and compatibility are verified. `allowFailure: true` is allowed on any status for a not-yet-published image. Remove the flag when the job is ready to gate changes.
3. Run the `Update Polarion tools` workflow with `spec_url` pointing to the new release's OpenAPI definition, then review the generated `src/tools.ts` diff.
4. Update the support table in [version support](polarion-versioning.md), then promote the new release to `latest` and demote prior statuses so the newest three releases are guaranteed. Set `allowFailure: true` on every release demoted to `best-effort`, and keep older releases in the matrix until they break.

<!-- book-nav:start -->
Previous: [Architecture](architecture.md) | Next: [Extension seams](extensions.md)
<!-- book-nav:end -->
