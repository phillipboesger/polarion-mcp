# Recipe C: host a server

Run one shared server with Docker. Cloud AI apps, a team or an automation connect to its URL, and every user signs in with their own Polarion token. Polarion itself can stay private: only the server needs to reach it.

## Prerequisites

- [Polarion access and the token test](prerequisites.md#find-your-polarion-rest-url).
- A Linux server that is reachable from the internet, with [Docker](prerequisites.md#install-the-tools-for-your-path) installed. A small VPS is enough.
- A domain where you can add a DNS record.

## Steps

1. **Open the firewall.** Open ports 80 and 443 (Caddy needs port 80 for the certificate) and 22 for SSH. Never open port 3000.
2. **Point a hostname at the server.** At your DNS provider, add an A record, for example `mcp` for `mcp.example.com`, with the server's public IPv4 address. This full name is `YOUR-MCP-HOST`. Check with `nslookup YOUR-MCP-HOST`; DNS can take up to an hour.
3. **Create a token secret.** Run `openssl rand -hex 32` (or `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`). Keep it: a new secret logs everyone out. Never commit it.
4. **Create a folder with three files.** Run `mkdir polarion-mcp && cd polarion-mcp`, then create `.env`:

```
MCP_TOKEN_SECRET=PASTE_YOUR_SECRET_HERE
```

`Caddyfile` (replace the hostname):

```
YOUR-MCP-HOST {
    reverse_proxy mcp:3000
}
```

`compose.yaml` (replace the hostname and the Polarion URL; the image is public):

```yaml
services:
  mcp:
    image: ghcr.io/phillipboesger/polarion-mcp:1.12.3
    restart: unless-stopped
    environment:
      API_BASE_URL: https://YOUR-POLARION/polarion/rest/v1
      MCP_PUBLIC_URL: https://YOUR-MCP-HOST
      MCP_ALLOWED_HOSTS: YOUR-MCP-HOST
      MCP_TOKEN_SECRET: ${MCP_TOKEN_SECRET}
      TRUST_PROXY: "1"
  caddy:
    image: caddy:2
    restart: unless-stopped
    ports:
      - "80:80"
      - "443:443"
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile:ro
      - caddy_data:/data
    depends_on:
      - mcp
volumes:
  caddy_data:
```

`MCP_PUBLIC_URL` is the public address (origin only, no path). `MCP_ALLOWED_HOSTS` is the hostname clients use; other Host headers are rejected. `TRUST_PROXY=1` means one proxy (Caddy) sits in front. The `mcp` service publishes no port, so only Caddy reaches it.

5. **Allow your clients' sign-in callbacks.** OAuth clients (claude.ai, ChatGPT, Microsoft 365 Copilot) need an overlay file next to `compose.yaml`. For claude.ai save this as `claude.yaml`; the others in [docs/examples/overlays](../examples/overlays/) differ only in the preset (table below).

   ```yaml
   services:
     mcp:
       environment:
         MCP_ALLOWED_REDIRECT_PRESETS: claude
   ```

6. **Start.** Run `docker compose -f compose.yaml -f claude.yaml up -d` (with your overlay), then `docker compose ps`: `mcp` and `caddy` must be `running`.
7. **Check** as described below.
8. **Hand out the URL.** Users connect to `https://YOUR-MCP-HOST/mcp` with [Recipe B](connect-to-server.md).

| Overlay | For | Sets |
|---|---|---|
| `claude.yaml` | claude.ai, Claude Desktop | `MCP_ALLOWED_REDIRECT_PRESETS: claude` |
| `chatgpt.yaml` | ChatGPT | `MCP_ALLOWED_REDIRECT_PRESETS: chatgpt` |
| `m365.yaml` | Microsoft 365 Copilot, Teams | `MCP_ALLOWED_REDIRECT_PRESETS: m365` |
| `mistral.yaml` | Mistral Le Chat | `MCP_ALLOWED_REDIRECT_PREFIXES` with the callback from the server log |
| `proxy.yaml` | Outbound proxy to Polarion | `HTTPS_PROXY`, `NO_PROXY` |

Preset overlays set the same variable, so a later file overrides an earlier one. For two OAuth clients, use one overlay and list both in one value, for example `MCP_ALLOWED_REDIRECT_PRESETS: claude,chatgpt`. Clients that sign in with OAuth register themselves (dynamic client registration) unless CIMD is enabled on the server. Copilot Studio, Gemini and VS Code have no fixed callback: see their [client pages](../clients.md) and [configuration](../configuration.md).

## Who connects how

- **Cloud AI apps** (claude.ai, ChatGPT, Microsoft 365 Copilot, Copilot Studio): need this public HTTPS server and the matching overlay.
- **Self-hosted models** (Open WebUI, LibreChat with Ollama, vLLM or OpenRouter): connect to the same URL; see their [client pages](../clients.md).
- **Automation** (n8n, the REST wrapper, the Claude and OpenAI APIs): use the URL with a token in the request; see their [client pages](../clients.md).

## Check

```bash
curl https://YOUR-MCP-HOST/health
```

Expected: JSON with `"status":"ok"`. This proves the server runs, not that it reaches Polarion; to test that, use the [container probe](../troubleshooting.md#probe-polarion-from-the-mcp-container). Then connect a client and ask `Which Polarion user am I? Use getCurrentUser.` It should show your user.

## If it fails

| Symptom | Fix |
|---|---|
| "variable is not set" | `.env` is missing or misnamed. |
| Certificate error | DNS is not ready yet or ports 80/443 are closed. Run `docker compose logs caddy`. |
| 403 Origin or Host rejected | `MCP_ALLOWED_HOSTS` must equal the hostname in the URL exactly. |
| 401 | The token is wrong or expired. Repeat the [token test](prerequisites.md#test-the-url-and-the-token). |
| 503 "Polarion could not be reached" | The container cannot reach `API_BASE_URL`. Check VPN and DNS. Polarion `request_rejected 400`: see [ALLOWED_HOSTS](../troubleshooting.md#allowed_hosts-recipe). |
| Sign-in loops or `redirect_uri rejected` | Check `MCP_PUBLIC_URL`, the overlay and that `MCP_TOKEN_SECRET` did not change. `docker compose logs mcp` names the refused callback. |

## Variants

- **Only you, on your own computer:** `docker run -d --name polarion-mcp -p 127.0.0.1:3000:3000 -e API_BASE_URL=https://YOUR-POLARION/polarion/rest/v1 -e MCP_ALLOWED_HOSTS=localhost:3000,127.0.0.1:3000 ghcr.io/phillipboesger/polarion-mcp:1.12.3`. No HTTPS needed; the client connects to `http://localhost:3000/mcp` and sends `Authorization: Bearer YOUR_PAT`. Port taken: change the left number, for example `127.0.0.1:3100:3000`.
- **Corporate proxy:** add `HTTPS_PROXY=http://proxy.company.example:3128` and `NO_PROXY=.company.example` (or the `proxy.yaml` overlay). Only `https://` Polarion URLs use the proxy; `407` means wrong proxy credentials.
- **Apache or nginx instead of Caddy:** see [Deployment](../deployment.md).
- **Test without a public server:** add `ports: ["127.0.0.1:3100:3000"]` to `mcp`, start `docker compose up -d mcp`, run `cloudflared tunnel --url http://127.0.0.1:3100`, and set `MCP_PUBLIC_URL` and `MCP_ALLOWED_HOSTS` to the printed `trycloudflare.com` address. The URL changes on every restart; not for production. If `~/.cloudflared/config.yml` exists, pass `--config` with an empty file, or requests return 404.

## Update and stop

Update with `docker compose pull && docker compose up -d`; stop with `docker compose down`. Pin a version by changing the image tag (`1.12.3`). More in [Deployment](../deployment.md), [Security](../security.md) and [Upgrade, uninstall and operate](../operations.md).

<!-- book-nav:start -->
Previous: [Recipe B: connect to your team's server](connect-to-server.md) | Next: [Use and skills](../use-and-skills.md)
<!-- book-nav:end -->
