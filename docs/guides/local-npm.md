# Local setup (npm / npx)

Your AI client starts the server on your computer and talks to it over stdio (standard input and output: the client launches the program and exchanges messages through its pipes). Nothing is hosted and no network port opens.

You need three things: Node.js 22 or newer, a Polarion address that has REST enabled, and a Polarion token. The only thing assumed is that your AI client (for example Claude Desktop, Cursor or VS Code) is installed.

## Prerequisites

- Complete [Polarion access and the token test](prerequisites.md#find-your-polarion-rest-url).
- Install [Node.js 22+](prerequisites.md#for-the-local-setup-install-nodejs-22).
- See the [glossary](../glossary.md) for unfamiliar terms.

## Behind a corporate proxy (optional)

If your network reaches Polarion only through a proxy, add `HTTPS_PROXY` (and `NO_PROXY` for hosts that must skip it) to the `env` block of the server entry, next to `API_BASE_URL`:

```json
"HTTPS_PROXY": "http://proxy.company.example:3128",
"NO_PROXY": ".company.example,localhost"
```

Only `https://` Polarion URLs go through the proxy. A proxy that needs a login takes it as `http://user:password@proxy.company.example:3128`. A `407` error means those credentials are wrong; the password never appears in the error.

## Start the server once (optional smoke test)

This shows that `npx` can download and start the server. Your client normally does this for you.

macOS and Linux:

```bash
API_BASE_URL=https://YOUR-POLARION/polarion/rest/v1 BEARER_TOKEN=YOUR_PAT npx -y polarion-mcp
```

Windows PowerShell (the command above for macOS and Linux does not work in cmd.exe):

```powershell
$env:API_BASE_URL='https://YOUR-POLARION/polarion/rest/v1'; $env:BEARER_TOKEN='YOUR_PAT'; npx -y polarion-mcp
```

Expected: the terminal stays silent and waits for input. This is normal. Press Ctrl+C to stop it.

If not: an `Unsupported engine` message means Node.js is older than 22. See [Node.js installation](prerequisites.md#for-the-local-setup-install-nodejs-22).

## Connect your client

1. Open the [guide for your client](../clients.md). It says where the configuration goes.
2. Add this configuration (merge it into existing settings: keep the commas and braces valid):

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

3. Save the file.
4. Fully quit and restart the client.

Expected: the client lists a `polarion` server without errors. If not: the JSON is invalid (a missing comma or brace is the usual cause).

Keep the token out of Git. Use `polarion-mcp@latest` in the client config to receive updates, or `polarion-mcp@1.12.1` to pin a version.

## Check that it works

Read-only check, in your client: ask `Which Polarion user am I? Use getCurrentUser.`

Expected: the client calls a Polarion tool and shows your user.

If not: no tool call appears. Restart the client fully and check that the configuration was saved.

## If it fails

| Symptom | Fix |
|---|---|
| Client says Disconnected or Failed to connect | Run the smoke test above in a terminal with the same values. The error it prints is the real one. |
| `npx: command not found` | Node.js is missing, or the client was started before the install. Install Node.js and restart the client. |
| Windows: client cannot start `npx` (or PowerShell blocks `npx.ps1`) | Use `npx.cmd` as the command, or `cmd` with args `["/c", "npx", "-y", "polarion-mcp"]`. |
| 401 or 403 from tools | Repeat the [token test](prerequisites.md#test-the-url-and-the-token) with the same token. |

More: [Troubleshooting](../troubleshooting.md).

<!-- book-nav:start -->
Previous: [Prerequisites: Polarion access, Node.js or Docker](prerequisites.md) | Next: [Server setup (Docker)](server-docker.md)
<!-- book-nav:end -->
