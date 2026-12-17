# Recipe B: connect to your team's server

Your team already runs a polarion-mcp server. You only add its URL to your client and sign in with your own Polarion token.

## Prerequisites

- The server URL from your administrator, for example `https://mcp.example.com/mcp`.
- A [personal access token](prerequisites.md#create-a-personal-access-token-pat).

## Steps

1. Ask your administrator for the server URL and create your personal access token as described in [Prerequisites](prerequisites.md).
2. Add the URL to your client as a remote MCP server or custom connector. See [client guides](../clients.md) for your client.
3. When the "Connect to Polarion" page opens, paste your personal access token and sign in.
4. Run the check below.

```mermaid
flowchart LR
    A["Your client"] --> B["Connect to Polarion"]
    B --> C["Paste your personal access token"]
    C --> D["Server checks it with Polarion"]
    D --> E["Client receives an access token"]
```

Later calls use your own Polarion permissions. See [Security](../security.md).

## Check

Ask: "Who am I in Polarion? Use getCurrentUser." The client should call a tool and show your user.

## If it fails

- The server cannot be reached: check the URL with your administrator.
- The token is rejected: check that it is complete and has not expired; repeat the [token test](prerequisites.md#test-the-url-and-the-token).
- Sign-in loops or the redirect is rejected: ask your administrator to check the public URL and redirect allowlist in [Troubleshooting](../troubleshooting.md).

## Next

Continue with [Use and skills](../use-and-skills.md) and decide [what the AI may do](../safe-writing.md).

<!-- book-nav:start -->
Previous: [Recipe A: run locally](local-npm.md) | Next: [Recipe C: host a server](server-docker.md)
<!-- book-nav:end -->
