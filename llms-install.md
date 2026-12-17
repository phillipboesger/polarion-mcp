# Install Polarion MCP

1. Check that Node.js 22 or newer is installed with `node --version`.
2. Ask the user for their Polarion REST API base URL and bearer token. Keep the token private. Add this to the client's MCP settings, replacing the placeholders locally without printing the token:

```json
{
  "mcpServers": {
    "polarion": {
      "command": "npx",
      "args": ["-y", "polarion-mcp"],
      "env": {
        "API_BASE_URL": "USER_PROVIDED_URL",
        "BEARER_TOKEN": "USER_PROVIDED_TOKEN",
        "MCP_READ_ONLY": "true"
      }
    }
  }
}
```

3. Restart the client and check that the Polarion MCP tools appear. Ask it to list accessible projects to verify the connection. Read-only mode is recommended initially.
