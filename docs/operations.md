# Upgrade, uninstall and operate

## Upgrade

1. For npx, use `npx -y polarion-mcp@latest` or pin a version; npx caches packages. Restart your client.
2. For a global install, run `npm install -g polarion-mcp@latest` and restart your client.
3. For Docker, pull the new tag of `ghcr.io/phillipboesger/polarion-mcp` and recreate the container with the same environment variables. See [deployment](deployment.md).
4. For Claude Desktop, install the new `.mcpb` file from the [GitHub release](https://github.com/phillipboesger/polarion-mcp/releases).
5. HTTP and OAuth clients may need to reconnect or re-authorize after an upgrade.

## Check it is running

1. For HTTP deployments, request `http://localhost:3000/health`, using your configured host and port.
2. Inspect client or server logs. Set `MCP_LOG=json,debug` for debug logging; see [configuration](configuration.md).
3. For Docker, run `docker logs <container>`; see [troubleshooting](troubleshooting.md).

## Uninstall

1. Remove the Polarion MCP entry from your client configuration.
2. For Docker, run `docker rm -f <container>` and `docker image rm ghcr.io/phillipboesger/polarion-mcp:<tag>`.
3. For Claude Desktop, uninstall the extension in the application.
4. In Polarion, open your user page and revoke the Personal Access Token. See [security](security.md) and [safe writing](safe-writing.md).

<!-- book-nav:start -->
Previous: [Deployment](deployment.md) | Next: [Polarion Version Support and Upgrades](polarion-versioning.md)
<!-- book-nav:end -->
