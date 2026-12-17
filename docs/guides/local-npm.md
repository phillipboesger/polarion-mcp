# Recipe A: run locally

Your AI client on your own computer (desktop app or IDE) starts the server itself with `npx`. Nothing to host.

## Prerequisites

- [Polarion REST URL, token and the token test](prerequisites.md).
- [Node.js 22 or newer](prerequisites.md#install-the-tools-for-your-path).

## Steps

1. Open the [client guides](../clients.md) to find where your client keeps its configuration.
2. Add this server entry to the configuration, keeping any existing entries and valid JSON:

```json
{
  "mcpServers": {
    "polarion": {
      "command": "npx",
      "args": ["-y", "polarion-mcp"],
      "env": {
        "API_BASE_URL": "https://YOUR-POLARION/polarion/rest/v1",
        "BEARER_TOKEN": "YOUR_PAT"
      }
    }
  }
}
```

3. Replace the URL and token with yours. Keep the token out of Git.
4. Save the configuration, then fully quit and restart your client.
5. Run the check below.

Use `polarion-mcp@latest` for updates or `polarion-mcp@1.12.2` to pin a version. If your network needs a proxy, see [configuration](../configuration.md).

## Check

Ask your client: "Who am I in Polarion? Use getCurrentUser." It should call a tool and show your user.

## If it fails

- `npx: command not found`: install Node.js and restart the client. On Windows, try `npx.cmd`.
- Client cannot connect: check the JSON and restart the client. See [Troubleshooting](../troubleshooting.md).
- 401 or 403: repeat the [token test](prerequisites.md#test-the-url-and-the-token); check the token and Polarion permissions.

## Next

Continue with [Use and skills](../use-and-skills.md) and decide [what the AI may do](../safe-writing.md).

<!-- book-nav:start -->
Previous: [Prerequisites: Polarion access, Node.js or Docker](prerequisites.md) | Next: [Recipe B: connect to your team's server](connect-to-server.md)
<!-- book-nav:end -->
