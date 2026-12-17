# Connect ChatGPT connector

ChatGPT connector, connects from the cloud. Default: **Server**.

Documentation: [developers.openai.com/api/docs/guides/custom-mcp-server](https://developers.openai.com/api/docs/guides/custom-mcp-server)

Verification status:

- Server: tested by us

Custom MCP access depends on your ChatGPT workspace permissions. Use DCR for this server unless the administrator explicitly enabled CIMD. This guide covers the public HTTPS connector path. OpenAI also documents Secure MCP Tunnel for private servers; that requires its own tunnel runtime and permissions, so local npx is not a direct connector setup.

- **Local is not supported:** ChatGPT's cloud cannot start npx. Use Remote or Docker mode.

## Prerequisites

### Server

- [Recipe B: connect to your team's server](../connect-to-server.md): start here if you have not set it up yet.
- ChatGPT on the web, with a workspace that allows custom MCP servers (Lockdown and other security restrictions can block it)
- OAuth set up on the server by your admin

Server example (HTTPS team server for ChatGPT):

```bash
docker run -d --name polarion-mcp \
  -p 127.0.0.1:3000:3000 \
  -e API_BASE_URL=https://polarion.company.example/polarion/rest/v1 \
  -e MCP_ALLOWED_HOSTS=YOUR-SERVER \
  -e MCP_PUBLIC_URL=https://YOUR-SERVER \
  -e MCP_TOKEN_SECRET=YOUR_RANDOM_SECRET_AT_LEAST_32_CHARS \
  -e MCP_ALLOWED_REDIRECT_PRESETS=chatgpt \
  -e TRUST_PROXY=1 \
  ghcr.io/phillipboesger/polarion-mcp:1.12.2
```

Put a TLS reverse proxy at https://YOUR-SERVER in front of 127.0.0.1:3000 and forward the public Host. TRUST_PROXY=1 assumes exactly one trusted hop; adjust it to your network. Generate a stable secret of at least 32 characters. Use dynamic client registration (DCR).

## Steps

### Server

1. Open https://chatgpt.com/plugins, click Add, then Add custom MCP server.
2. Enter a Name and optionally a Description.
3. Under Connection, choose Server URL and enter https://YOUR-SERVER/mcp.
4. Leave Authentication set to OAuth.
5. Optionally review Advanced OAuth settings: Dynamic Client Registration (DCR) is selected, CIMD is unavailable, and the discovered polarion, polarion:read and polarion:write scopes are checked.
6. Check I understand and want to continue, then click Create as a plugin.
7. In the Polarion dialog, click Connect Polarion.
8. On the Connect to Polarion page, paste your PAT and click Connect.
9. In a chat, type @, select Polarion, and enter your prompt.

```
https://YOUR-SERVER/mcp
```

Use DCR unless the administrator explicitly enabled CIMD. Access depends on workspace permissions and security restrictions, including Lockdown. Write actions need your confirmation by default; tools without a readOnlyHint annotation count as write actions. Remembering an approval applies to that conversation only. Connect only trusted servers. The server admin enables MCP_ALLOWED_REDIRECT_PRESETS=chatgpt or adds the exact callback URI to MCP_ALLOWED_REDIRECT_PREFIXES.

## Check

### Server

Ask your assistant: `@Polarion Which Polarion user am I? Use the Polarion tools.`

Expected: The assistant runs execute (or getCurrentUser in full mode) and shows your Polarion user.

## If it fails

### Server

| Symptom | Fix |
|---|---|
| Add custom MCP server option is missing | Your workspace administrator has not allowed custom MCP servers for you, or Lockdown or another security restriction applies. Ask them to enable it. |
| Create as a plugin shows Some app settings were rejected | Ask the admin to add chatgpt to MCP_ALLOWED_REDIRECT_PRESETS (callback https://chatgpt.com/connector_platform_oauth_redirect); the server log shows Refused client registration. Also check the URL ends in /mcp and the server is reachable over HTTPS. |
| 401 "Polarion rejected the token" | The PAT was cut off, has expired or is for another Polarion. Create a new token and paste it unchanged. |
| ChatGPT does not show new or changed Polarion tools | Open the app's details page in the app settings and refresh the app. Refreshing pulls new tools, descriptions and server instructions. |
| ChatGPT calls the wrong tool or no tool | Name the app and the tool in the prompt, for example use the Polarion tool getCurrentUser, or tell it which tools to avoid. |

## Sources

Checked against the vendor documentation on 2026-12-17.

- [developers.openai.com/api/docs/guides/custom-mcp-server](https://developers.openai.com/api/docs/guides/custom-mcp-server)

Verified end to end:

- Server: verified on 2026-12-17 with ChatGPT web, polarion-mcp 1.12.2, Polarion 2606 (Custom MCP server with OAuth (DCR) through a public HTTPS tunnel; a temporary chat with @Polarion called getCurrentUser and returned the Polarion user).

Not confirmed in the vendor documentation:

- Which ChatGPT plans can add custom MCP servers: checked on one personal paid account only.

Back to the [client index](../../clients.md).

<!-- book-nav:start -->
Previous: [Connect Claude API](claude-api.md) | Next: [Connect Custom GPT Actions](custom-gpt.md)
<!-- book-nav:end -->
