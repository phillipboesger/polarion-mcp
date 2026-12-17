# Connect n8n workflow

n8n workflows calling the MCP server. Default: **Server**.

Documentation: [docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-base.httprequest](https://docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-base.httprequest/), [docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-base.httprequest/common-issues](https://docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-base.httprequest/common-issues/), [docs.n8n.io/integrations/builtin/credentials/httprequest](https://docs.n8n.io/integrations/builtin/credentials/httprequest/)

Verification status:

- Server: verified by developer

Use the MCP Client node in a workflow.

- **Local is not supported:** n8n requires a server URL.

## Prerequisites

### Server

- [Server (Docker) guide](../server-docker.md): start here if you have not set it up yet.
- Server address and Polarion PAT

Server example (Team server for self-hosted chat UIs):

```bash
docker network create chat
docker run -d --name polarion-mcp --network chat \
  -e API_BASE_URL=https://polarion.company.example/polarion/rest/v1 \
  -e MCP_ALLOWED_HOSTS=polarion-mcp:3000,localhost:3000 \
  ghcr.io/phillipboesger/polarion-mcp:1.12.1
```

Put Open WebUI on the same Docker network and use http://polarion-mcp:3000/mcp as the URL. localhost inside the Open WebUI container is the container itself, not your host. Each user sends their own PAT; for a shared instance use a service account PAT and restrict who can use the tool.

## Steps

### Server

1. Add an MCP Client node.
2. Set Server Transport to HTTP Streamable and MCP Endpoint URL to https://YOUR-SERVER/mcp. Inside one Docker network use http://polarion-mcp:3000/mcp.
3. Set Authentication to Bearer Auth and create the credential with your Polarion PAT.
4. Set Tool to From list and pick execute. Set Input Mode to Manual and enter code: return await polarion.getCurrentUser({}).
5. Click Execute step.

```
https://YOUR-SERVER/mcp
```

For an AI Agent use the MCP Client Tool node with the same settings. This path is untested.

#### Alternative: HTTP Request and REST wrapper

Use the REST wrapper as an alternative. Needs: Wrapper address and HTTP_API_KEY.

1. Ask your administrator for the wrapper address and HTTP_API_KEY.
2. Create a Header Auth credential (a generic credential type): Name Authorization, Value Bearer YOUR_WRAPPER_API_KEY. Bearer auth is a special case of Header Auth.
3. Add an HTTP Request node, select Import cURL, paste the snippet and select Import. This overwrites the node configuration and stores all values as strings; switch to Using JSON if you need typed values. After Import cURL delete the empty Body Field 1 created from -d '{}'; otherwise the server reports unknown argument(s).
4. Replace the address. Under Authentication choose the generic credential type Header Auth, select the credential and remove the imported Authorization header.
5. Execute the node. To let an AI Agent call it, attach the node as a tool; Optimize Response can shrink the result sent to the model.

```bash
curl -X POST https://YOUR-SERVER/api/tools/getCurrentUser -H "Authorization: Bearer YOUR_WRAPPER_API_KEY" -H "Content-Type: application/json" -d '{}'
```

Expect success true and your Polarion user.

## Check

### Server

Ask your assistant: `Execute the MCP Client node.`

Expected: The output item contains your Polarion user in data.attributes.name.

## If it fails

### Server

| Symptom | Fix |
|---|---|
| 401 Unauthorized. | For MCP use your Polarion PAT as the Bearer credential. For the REST wrapper use HTTP_API_KEY. |
| 403 Forbidden - perhaps check your credentials | The credential is not accepted or is formatted wrongly. Check the Header Auth Name (Authorization) and the Bearer prefix, or create a new key. |
| The node cannot connect (ECONNREFUSED). | The wrapper must be reachable from n8n. Inside Docker, localhost is the container itself: use host.docker.internal, or http://127.0.0.1:PORT on Node.js 17+ (localhost may resolve to IPv6 ::1). Test with wget from inside the n8n container. |
| n8n Cloud cannot reach the wrapper. | Cloud workflows cannot reach localhost or services on your machine. Use a public https address or expose the wrapper through a tunnel. |
| JSON parameter need to be an valid JSON | The body is not valid JSON. Check quotes, commas and brackets; when you use an expression wrap the whole JSON in double curly brackets. |
| 429 Too Many Requests | Use Batching (Items per Batch, Batch Interval) or turn on Retry on Fail in the node settings. The wrapper itself allows 100 requests per 15 minutes per caller. |

## Sources

Checked against the vendor documentation on 2026-10-30.

- [docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-base.httprequest](https://docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-base.httprequest/)
- [docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-base.httprequest/common-issues](https://docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-base.httprequest/common-issues/)
- [docs.n8n.io/integrations/builtin/credentials/httprequest](https://docs.n8n.io/integrations/builtin/credentials/httprequest/)
- [docs.n8n.io/integrations/builtin/cluster-nodes/sub-nodes/n8n-nodes-langchain.toolmcp](https://docs.n8n.io/integrations/builtin/cluster-nodes/sub-nodes/n8n-nodes-langchain.toolmcp/)

Verified end to end:

- Server: verified on 2026-12-17 with n8n 3.6.6, polarion-mcp 1.12.1, Polarion 2606 (MCP Client node, HTTP Streamable, Bearer Auth, execute returned the user; HTTP Request node via the REST wrapper also passed after removing the empty body field).

Not confirmed in the vendor documentation:

- MCP OAuth2 credential option not tested

Back to the [client index](../../clients.md).

<!-- book-nav:start -->
Previous: [Connect REST wrapper / OpenAPI](rest-wrapper.md) | Next: [Connect Microsoft 365 Copilot / Teams](m365-copilot.md)
<!-- book-nav:end -->
