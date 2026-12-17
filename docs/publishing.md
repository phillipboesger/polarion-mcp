# Publishing and discovery

## Package identities

- npm: `polarion-mcp` (TypeScript server, Node.js 22+).
- PyPI: `polarion-alm-mcp` (Python 3.10+ launcher of the matching npm release; Node.js and npm are still required).
- Official MCP Registry: `io.github.phillipboesger/polarion-mcp`.
- Container: `ghcr.io/phillipboesger/polarion-mcp`.

`polarion-mcp` on PyPI belongs to a different project.

Run `npm version` to synchronize the registry entry, MCPB manifest, Python launcher and Python client example. Publish the npm version before its corresponding Python launcher.

## PyPI

```sh
python -m pip install build twine
python -m unittest discover -s tests/python
python -m build
python -m twine check --strict dist/*
```

Configure a [PyPI Trusted Publisher](https://docs.pypi.org/trusted-publishers/creating-a-project-through-oidc/) for project `polarion-alm-mcp`, owner `phillipboesger`, repository `polarion-mcp`, workflow `pypi-publish.yml`, environment `pypi`. Use a pending publisher for the first release, or add it to the existing project after an initial token upload. Tagged releases publish automatically; the workflow can also be dispatched on `main`. PyPI release files cannot be overwritten.

## Official MCP Registry

Publishing to the [official registry](https://github.com/modelcontextprotocol/registry) is automatic: the `MCP Registry` workflow (`.github/workflows/mcp-registry.yml`) runs on every `v*.*.*` release tag, waits for the npm release and the container image, then validates and publishes `server.json`. It authenticates with GitHub OIDC (`mcp-publisher login github-oidc`), so no stored secret is involved. It can also be dispatched on `main`, publishing the `server.json` version of the checked-out ref. Already published versions are skipped. To publish a version that is missing from the registry, run:

```sh
gh workflow run mcp-registry.yml --ref main
```

The registry description must be at most 100 characters. OCI package identifiers contain the image tag and have no separate `version` field.

## Directories and connector listings

Status on 2026-12-17:

| Status | Directory and route |
| --- | --- |
| Listed | Official MCP Registry (automatic), Glama, LobeHub ([listing file](listings/lhm.plugin.json), refresh with `lhm plugin update`), mcprepository, AgentRank |
| Submitted | [punkpeye/awesome-mcp-servers](https://github.com/punkpeye/awesome-mcp-servers/pull/23460), [github/awesome-copilot](https://github.com/github/awesome-copilot/issues/7261), mcpservers.org, Cursor marketplace, Kiro |
| Planned | Cline marketplace (issue), Claude plugin directory (needs Verified organization status for local servers), GitHub MCP Registry (mail, route unconfirmed) |
| Unavailable | Smithery (accounts, API and CLI shut down on 2026-10-31), Docker MCP Catalog ([docker/mcp-registry](https://github.com/docker/mcp-registry) was archived on 2026-12-16; no replacement route found) |
| Not pursued | Goose (no new entries), OpenAI/Codex (local servers only for approved partners), PulseMCP (submissions paused), Copilot Studio (needs a hosted URL) |

`npm version` syncs the platform manifests. The Claude directory takes the plugin icon only at first submission.

## Google discovery

The landing page includes a canonical HTTPS URL, descriptive title and description, social preview metadata, and SoftwareSourceCode structured data. `robots.txt` allows crawling and links the sitemap, which lists the canonical HTML page.

Verify the domain in [Google Search Console](https://search.google.com/search-console), submit `https://polarion-mcp.boesger.com/sitemap.xml`, and request indexing of the homepage. Search Console requires the owner's Google account and possibly DNS access. Monitor impressions and queries there; metadata and directory entries do not guarantee a particular Google position.

<!-- book-nav:start -->
Previous: [Privacy policy](privacy.md) | Next: [Tool catalogue](tool-catalogue.md)
<!-- book-nav:end -->
