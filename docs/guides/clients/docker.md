# Connect Docker team server

Host the server yourself in a container. Default: **Server**.

Verification status:

- Server: tested by us

- **Local is not supported:** This entry deploys a server. Pick your AI client for npx.

## Prerequisites

### Server

- [Recipe B: connect to your team's server](../connect-to-server.md): start here if you have not set it up yet.
- Server URL from your administrator

No server yet? Your administrator follows [Recipe C: host a server](../server-docker.md).

## Steps

### Server

1. Ask your administrator for the MCP URL (ends in /mcp).
2. Open your client's MCP settings and choose Streamable HTTP.
3. Enter the URL and add header Authorization: Bearer YOUR_POLARION_PAT.
4. Save and reconnect the client.

```
https://YOUR-SERVER/mcp
Authorization: Bearer YOUR_POLARION_PAT
```

No new container is needed when your team already hosts the server.

## Check

### Server

Ask your assistant: `Which Polarion user am I? Use the Polarion tools.`

Expected: The assistant runs execute (or getCurrentUser in full mode) and shows your Polarion user.

## If it fails

### Server

| Symptom | Fix |
|---|---|
| 401 Unauthorized. | Token missing, cut off, expired or from another Polarion. Create a new PAT and retest. |
| Cannot connect or certificate error. | Open https://YOUR-SERVER/health. It must show {"status":"ok"} with a padlock; else check server and proxy. |

## Sources

Checked against the vendor documentation on 2026-10-24.

- [Server implementation](https://github.com/phillipboesger/polarion-mcp/blob/main/Dockerfile)
- [Server implementation](https://github.com/phillipboesger/polarion-mcp/blob/main/docs/deployment.md)

Verified end to end:

- Server: verified on 2026-12-17 with curl 8, polarion-mcp 1.12.3, Polarion 2606 (ghcr.io image 1.12.3, /health ok, MCP initialize plus execute getCurrentUser over HTTP, wrong PAT gives 401, OAuth metadata served over public HTTPS).

Back to the [client index](../../clients.md).

<!-- book-nav:start -->
Previous: [Connect JetBrains AI Assistant](jetbrains-ai.md) | Next: [Connect Other MCP client (starts a local program)](generic-stdio.md)
<!-- book-nav:end -->
