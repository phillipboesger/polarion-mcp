# Distribution and installation

## npm

The package publishes `build/index.js` as the `polarion-mcp` executable. Install it with:

```sh
npx -y polarion-mcp
```

Configure `API_BASE_URL` and `BEARER_TOKEN` in the MCP host's environment. The token is a secret and should not be embedded in a shared install link or checked-in configuration.

Run `npm run check:package` to pack the project, install the tarball in a temporary directory, and send an MCP `initialize` request to its installed executable.

## VS Code and Cursor install links

Generate the links from the current package metadata:

```sh
npm run make:deeplinks
```

The VS Code link uses the `vscode:mcp/install?` handler. The Cursor link uses `cursor://anysphere.cursor-deeplink/mcp/install` and base64-encodes the server configuration. Both links install `polarion-mcp` through `npx -y`. After installation, configure `API_BASE_URL` and `BEARER_TOKEN` in the MCP server configuration or the environment available to the editor. Do not add a real PAT to a deeplink because its configuration is visible in the URL.

## MCP Registry

`server.json` declares both the npm package and the existing OCI image. Its package versions must match `package.json`; `npm test` checks the metadata and required environment variables.

## Automatic dependency releases

Dependabot checks npm, GitHub Actions and the Docker base image daily. Minor and patch updates merge automatically once every required check passes; major updates stay manual. When a production dependency changed since the last tag, `.github/workflows/auto-release.yml` opens a `chore: release` PR (patch bump, pinned versions in the docs, changelog entry) that auto-merges on green checks, and pushes the tag after the merge. The tag starts the Release, Docker, MCP Registry and Python workflows as usual. `.github/workflows/release-watchdog.yml` checks the newest tag every 30 minutes: it reruns failed publishing jobs (for example during a Sigstore outage), opens an issue labelled `release-failure` when a rerun fails again, and closes it when every workflow is green.

- Dev-only updates never release.
- Notes waiting under `## Unreleased` in `CHANGELOG.md` ship with the automatic release: whatever is on `main` gets released.
- Only one release PR is open at a time.
- The workflow needs the repository secret `RELEASE_TOKEN`, a fine-grained personal access token for this repository (Contents, Pull requests and Issues: read and write). Events created with the default `GITHUB_TOKEN` do not start other workflows, so without the token the release PR would never get its required checks. Without the secret the workflow does nothing.

## Release ZIP

Each version-tag release also carries `polarion-mcp-vVERSION.zip` (build, `package.json`, `package-lock.json`, `sdk/`, plugin skills). Server operators install from it with `npm ci --omit=dev`; the `.mcpb` has no lockfile, so `npm ci` and `npm audit` cannot run on it. The workflow installs and starts the ZIP before uploading it.

## CycloneDX SBOM

Each version-tag release also carries `polarion-mcp-VERSION.cdx.json`, a CycloneDX bill of materials generated from the lockfile (`npx --yes @cyclonedx/cyclonedx-npm --package-lock-only --omit dev`). It lists the exact production dependency versions a release depends on, so vulnerability scanners and procurement checks can audit a release without installing it. The workflow validates the document shape and the file is attested together with the ZIP and the `.mcpb`.

## Claude Desktop Extension

The MCPB manifest is `mcpb/manifest.json`. On a version-tag release, GitHub Actions stages the built server with production dependencies, runs `npx --yes @anthropic-ai/mcpb pack`, and uploads the `.mcpb` file as a release asset. The manifest prompts for the REST API URL and a sensitive PAT.

On a version-tag release the workflow publishes to npm with provenance, but only when the repository secret `NPM_TOKEN` (an npm automation token with publish rights) is set. Without the secret the step is skipped and the rest of the release is unaffected.
