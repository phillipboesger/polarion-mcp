# Connect Open WebUI or LibreChat with your own models

Open WebUI or LibreChat with Ollama, vLLM, OpenRouter or any OpenAI-compatible model. Default: **Server**.

Documentation: [docs.openwebui.com/features/extensibility/mcp](https://docs.openwebui.com/features/extensibility/mcp), [docs.openwebui.com/getting-started/quick-start/connect-a-provider/starting-with-ollama](https://docs.openwebui.com/getting-started/quick-start/connect-a-provider/starting-with-ollama), [librechat.ai/docs/features/mcp](https://www.librechat.ai/docs/features/mcp)

Verification status:

- Server: tested by us

Open WebUI is the MCP client. Ollama, vLLM and OpenRouter only supply the model, so only the model URL and key change per backend. The model must support tool calling.

- **Local is not supported:** The chat UI connects to the server by URL; use the Local setup of a desktop client instead if you only need stdio.

## Prerequisites

### Server

- [Recipe B: connect to your team's server](../connect-to-server.md): start here if you have not set it up yet.
- Open WebUI v0.6.31+ (or LibreChat) running in Docker
- WEBUI_SECRET_KEY set on Open WebUI
- A model with tool calling support

Server example (Server for self-hosted chat UIs):

```bash
docker network create chat
docker run -d --name polarion-mcp --network chat \
  -e API_BASE_URL=https://polarion.company.example/polarion/rest/v1 \
  -e MCP_ALLOWED_HOSTS=polarion-mcp:3000,localhost:3000 \
  ghcr.io/phillipboesger/polarion-mcp:1.12.2
```

Put your client on the same Docker network and use http://polarion-mcp:3000/mcp as the URL. localhost inside a client container is that container itself, not your host. Each user sends their own PAT; for a shared instance use a service account PAT and restrict who can use the tool.

## Steps

### Server

1. Start the server on the same Docker network as Open WebUI (see the server example under Prerequisites). Open WebUI must be v0.6.31 or newer and started with WEBUI_SECRET_KEY set.
2. Open Settings > Integrations > Tools > Connectors > Add Connection > MCP. The Type shows MCP Streamable HTTP. Only administrators can add connections.
3. Enter polarion as Name and http://polarion-mcp:3000/mcp as URL. Select Bearer for Auth and enter your Polarion PAT as API Key.
4. Click Verify Connection. Check for Connection successful, then click Save.
5. In a chat open + > Tools and switch polarion on. The tool appears as polarion_execute. Enable it again for each new chat.

```
Type: MCP (Streamable HTTP)
URL: http://polarion-mcp:3000/mcp
Auth: Bearer
Key: YOUR_POLARION_PAT
```

Choose the model backend in Open WebUI under Settings > Admin > Connections (for Ollama use Manage Ollama API Connections; with Docker and Ollama on the host the URL is http://host.docker.internal:11434; OpenRouter and vLLM go through an OpenAI-compatible connection). The MCP setup is identical for all of them. Pick a model with tool calling: Ollama tool-capable models, or OpenRouter models filtered with supported_parameters=tools (openrouter.ai/models?supported_parameters=tools). Open WebUI recommends reliable native tool calling; small local models often produce malformed tool calls. Open WebUI 0.14 labels; older versions call it External Tool Servers. Small local models often skip tools. If so, ask explicitly: "Call the execute tool of polarion with code: return await polarion.getCurrentUser({})".

#### Alternative: LibreChat

Same connection in librechat.yaml. Needs: LibreChat running (Docker), with an agent or chat model that supports tool calling.

1. Add the block below to librechat.yaml. mcpSettings.allowedAddresses is needed because LibreChat blocks private and Docker-internal hosts by default; entries must include the port.
2. Restart LibreChat; librechat.yaml servers load at startup.
3. Open the MCP Servers section of the chat composer (or select the server in an agent) and enable polarion; the status should read Connected.

```yaml
mcpServers:
  polarion:
    type: streamable-http
    url: http://polarion-mcp:3000/mcp
    requiresOAuth: false
    headers:
      Authorization: "Bearer YOUR_POLARION_PAT"

mcpSettings:
  allowedAddresses:
    - "polarion-mcp:3000"
```

Type streamable-http (alias http) is the recommended transport for multi-user use. Instead of one shared PAT you can let each user enter their own: declare customUserVars with a title and sensitive: true and use '{{VARIABLE}}' in the Authorization header. Servers added through MCP Settings in the UI can only reach remote URLs and drop ${ENV_VAR} placeholders from headers.

## Check

### Server

Ask your assistant: `Which Polarion user am I? Use the Polarion tools.`

Expected: The assistant runs execute (or getCurrentUser in full mode) and shows your Polarion user.

## If it fails

### Server

| Symptom | Fix |
|---|---|
| 401 "Polarion rejected the token" | The PAT was cut off, has expired or is for another Polarion. Create a new token and paste it unchanged. |
| Failed to connect to MCP server | Read the Open WebUI server log. Typical fixes: with Bearer the Key must not be empty (an empty Bearer sends an empty Authorization header); raise MCP_INITIALIZE_TIMEOUT (default 10 seconds) for a slow server; if the Function Name Filter List is empty, try a single comma. |
| External Tool Servers is greyed out or the Add Connection menu is missing | ENABLE_TOOL_SERVERS is False, or your account is not an administrator. Only admins can add MCP servers. |
| Endless loading spinner after saving | The MCP config was saved as an OpenAPI connection (console: Cannot convert undefined or null to object). Delete the connection, refresh and re-add it with Type MCP (Streamable HTTP). |
| The model never calls the tool | The model does not support tool calling or handles it badly. Pick a tool-capable model; in Open WebUI check Model Settings > Advanced Params > Function Calling (Native is the documented default) and try a stronger model. |
| Connection refused to localhost:3000 | localhost inside the Open WebUI container is that container. Use the polarion-mcp container name on a shared Docker network, or http://host.docker.internal:PORT for a server on the Docker host. |
| LibreChat shows Disconnected or blocks the URL | Add the host and port to mcpSettings.allowedAddresses (for example polarion-mcp:3000), restart LibreChat and reconnect. Error messages say whether the server was unreachable, needed variables or needed sign-in. |
| LibreChat log shows OAuth Required: true and 0 tools | Add requiresOAuth: false to the server in librechat.yaml and restart LibreChat. |

## Sources

Checked against the vendor documentation on 2026-10-30.

- [docs.openwebui.com/features/extensibility/mcp](https://docs.openwebui.com/features/extensibility/mcp)
- [docs.openwebui.com/getting-started/quick-start/connect-a-provider/starting-with-ollama](https://docs.openwebui.com/getting-started/quick-start/connect-a-provider/starting-with-ollama)
- [librechat.ai/docs/features/mcp](https://www.librechat.ai/docs/features/mcp)
- [librechat.ai/docs/configuration/librechat_yaml/object_structure/mcp_servers](https://www.librechat.ai/docs/configuration/librechat_yaml/object_structure/mcp_servers)
- [librechat.ai/docs/configuration/librechat_yaml/object_structure/mcp_settings](https://www.librechat.ai/docs/configuration/librechat_yaml/object_structure/mcp_settings)
- [docs.ollama.com/capabilities/tool-calling](https://docs.ollama.com/capabilities/tool-calling)
- [openrouter.ai/docs/features/tool-calling](https://openrouter.ai/docs/features/tool-calling)

Verified end to end:

- Server: verified on 2026-12-17 with Open WebUI 0.14.1, polarion-mcp 1.12.2, Polarion 2606 (Docker network setup from this guide, MCP connector with Bearer PAT, Verify Connection ok, qwen3:8b via Ollama called polarion_execute and returned the user; LibreChat (dev image 2026-10) also passed with requiresOAuth: false).

Not confirmed in the vendor documentation:

- Open WebUI's MCP page does not name the native function calling setting; its location (Model Settings > Advanced Params > Function Calling) comes from other Open WebUI doc pages found via search, and the page naming it was not opened.
- The Open WebUI Ollama page confirms http://host.docker.internal:11434; OLLAMA_BASE_URL and the OpenRouter base URL were not found on the pages read.
- Ollama's tool-calling page does not list which models support tools; OpenRouter documents the supported_parameters=tools model filter.

Back to the [client index](../../clients.md).

<!-- book-nav:start -->
Previous: [Connect Mistral Le Chat](mistral-le-chat.md) | Next: [Connect Ollama with Open WebUI or LibreChat](ollama.md)
<!-- book-nav:end -->
