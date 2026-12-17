# Server setup (Docker)

The server runs in a Docker container and your client connects to its URL. This is the supported way to host the HTTP server (other hosting options are in [Deployment](../deployment.md)). Use it for claude.ai, ChatGPT and other cloud clients, and for a team that shares one server.

The only thing assumed is that your AI platform exists. Complete the prerequisites on the Docker host, then choose Option A or Option B:

- Option A: your client runs on your own computer (for example Claude Code or Cursor). No HTTPS needed.
- Option B: a cloud client or a team connects from the internet. Needs a public HTTPS address.

## Prerequisites

- Complete [Polarion access and the token test](prerequisites.md#find-your-polarion-rest-url).
- [Install Docker](prerequisites.md#for-the-server-setup-install-docker) on the Docker host.
- For a local Polarion container, follow [same-machine setup](prerequisites.md#polarion-runs-on-the-same-machine-as-docker-development-only).
- See the [glossary](../glossary.md) for unfamiliar terms.

## Option A: client on your own computer

Start the container:

```bash
docker run -d --name polarion-mcp \
  -p 127.0.0.1:3000:3000 \
  -e API_BASE_URL=https://YOUR-POLARION/polarion/rest/v1 \
  -e MCP_ALLOWED_HOSTS=localhost:3000,127.0.0.1:3000 \
  ghcr.io/phillipboesger/polarion-mcp:1.12.1
```

Windows PowerShell: put the whole `docker run` command on one line and remove the `\` line endings.

Check it:

```bash
curl http://localhost:3000/health
```

Expected: JSON that contains `"status":"ok"`. This proves only that the server runs, not that Polarion is reachable.

If not: `docker ps` shows whether the container runs. `docker logs polarion-mcp` shows why not. Name already in use? Run `docker rm -f polarion-mcp`, then start it again. Port 3000 taken? Change the left number, for example `-p 127.0.0.1:3100:3000`, and use that port everywhere.

Your client connects to `http://localhost:3000/mcp` and sends `Authorization: Bearer YOUR_PAT` (your client guide shows where the token goes). The container holds no Polarion credentials.

## Option B: public HTTPS server for claude.ai, ChatGPT or a team

Cloud clients connect from the internet, so the server needs a public HTTPS address such as `https://YOUR-MCP-HOST/mcp`. Polarion itself can stay private. Steps B1 to B4 build that with one Docker Compose file and Caddy.

### B1: Get a machine with a public IP

1. Rent a small VPS (a virtual server from a hosting provider) or use any Linux server reachable from the internet. Note its public IPv4 address.
2. Log in with SSH (`ssh user@IP-ADDRESS`) and follow the [Docker installation](prerequisites.md#for-the-server-setup-install-docker) on that machine. Then run `docker run --rm hello-world` there.
3. In its firewall (or the provider's security group) open ports 80 and 443 (plus 22 for SSH, or you lock yourself out), never 3000. Caddy needs port 80 to obtain the certificate.

Expected: `hello-world` prints "Hello from Docker!".

If not: check the IP address and that port 22 is open.

### B2: Point a hostname at it (DNS A record)

1. In the DNS settings of your domain provider, create an A record: name `mcp` (giving `mcp.example.com` for the domain `example.com`; use this full name as `YOUR-MCP-HOST`), value the server's public IPv4 address.
2. Wait a few minutes.
3. Check from your computer:

```bash
nslookup YOUR-MCP-HOST
```

Expected: the output lists the server's IP address.

If not: DNS changes can take up to an hour. Check the record for typos.

### B3: Create a token secret

OAuth needs a secret of at least 32 characters. Create it once and keep it. A new secret logs everyone out. Never commit it.

```bash
openssl rand -hex 32
```

Expected: one line of 64 letters and digits. Copy it for the `.env` file below.

No openssl? Use:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

### B4: Write the Compose file, Caddyfile and start

On the server, create an empty folder and open a terminal in it (`mkdir polarion-mcp && cd polarion-mcp`). Create these three files there, with exactly these names and no extension. The image is public, so no login is needed.

`.env` (replace the secret with yours; keep this file private):

```
MCP_TOKEN_SECRET=PASTE_YOUR_SECRET_HERE
```

`Caddyfile` (replace the hostname):

```
YOUR-MCP-HOST {
    reverse_proxy mcp:3000
}
```

`compose.yaml` (replace the hostname and the Polarion URL):

```yaml
services:
  mcp:
    image: ghcr.io/phillipboesger/polarion-mcp:1.12.1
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

What the settings mean:

- `MCP_PUBLIC_URL`: the public address, origin only, no path.
- `MCP_ALLOWED_HOSTS`: the hostname clients use. The server rejects other Host headers.
- No redirect setting yet: pick the overlay for your client in the next step.
- `TRUST_PROXY=1`: one proxy (Caddy) sits in front.
- The `mcp` service publishes no port, so only Caddy can reach it.

Check the folder first:

```bash
ls -a
```

Expected: `.env`, `Caddyfile` and `compose.yaml` are listed.

Start everything (run it in the same folder):

```bash
docker compose up -d
```

Expected: both containers start. Check:

```bash
docker compose ps
```

Expected: `mcp` and `caddy` with state `running`.

If not: a "variable is not set" message means `.env` is missing or misnamed. `docker compose logs caddy` shows certificate problems (usually DNS not ready, or port 80 closed). `docker compose logs mcp` shows server errors.

Apache or nginx instead of Caddy: see [Deployment](../deployment.md).

## Behind a corporate proxy (optional)

Add `-e HTTPS_PROXY=http://proxy.company.example:3128` and `-e NO_PROXY=.company.example` to `docker run`, or the same two lines under `environment:` in the Compose file. Only `https://` Polarion URLs go through the proxy. A `407` error in the log means the proxy credentials in the URL are wrong.

### B5: Add the overlay for your client

The base file starts a server that accepts personal access tokens. OAuth clients also need an overlay that sets the allowed sign-in callbacks. Copy the matching file from [docs/examples/overlays](../examples/overlays/) next to `compose.yaml` and start with both files, for example for Microsoft 365 Copilot:

```bash
docker compose -f compose.yaml -f m365.yaml up -d
```

| Overlay | For | Sets |
|---|---|---|
| `claude.yaml` | claude.ai, Claude Desktop | `MCP_ALLOWED_REDIRECT_PRESETS: claude` |
| `m365.yaml` | Microsoft 365 Copilot, Teams | `MCP_ALLOWED_REDIRECT_PRESETS: m365` |
| `chatgpt.yaml` | ChatGPT connector | `MCP_ALLOWED_REDIRECT_PREFIXES` with the callback ChatGPT shows (see the [ChatGPT guide](clients/chatgpt-apps.md)) |
| `mistral.yaml` | Mistral Le Chat | `MCP_ALLOWED_REDIRECT_PREFIXES` with the callback from the server log |
| `proxy.yaml` | Outbound proxy to Polarion | `HTTPS_PROXY`, `NO_PROXY` |

The preset overlays set the same variable, so later files override earlier ones. For two OAuth clients, list all presets in one value, for example `MCP_ALLOWED_REDIRECT_PRESETS: claude,m365`. See [configuration](../configuration.md).

Polarion answers `request_rejected 400` when it does not accept the host name in `API_BASE_URL`. For the Polarion Docker image add that name to `ALLOWED_HOSTS` on the Polarion container (the [troubleshooting entry](../troubleshooting.md#allowed_hosts-recipe) has the full recipe).

## Try Option B without a public server (testing only)

A Cloudflare quick tunnel provides temporary HTTPS for testing. It has no uptime guarantee and is not for production.

1. In `compose.yaml`, add `ports: ["127.0.0.1:3100:3000"]` to `mcp`. Start only that service with `docker compose up -d mcp`.
2. Run `cloudflared tunnel --url http://127.0.0.1:3100`. It prints `https://RANDOM.trycloudflare.com`.
3. Set `MCP_PUBLIC_URL` to that URL and `MCP_ALLOWED_HOSTS` to its hostname. Run `docker compose up -d mcp` again.

The URL changes on each tunnel restart, so reconnect clients. A fresh hostname may need a minute for DNS to resolve. If `~/.cloudflared/config.yml` exists, its ingress rules override `--url` and requests return 404. Pass `--config` with an empty file to avoid that.

## Check that it works

Option A: the `/health` check in Option A plus the client check at the end. Option B, run all three:

1. Liveness (from any computer):

```bash
curl https://YOUR-MCP-HOST/health
```

Expected: JSON that contains `"status":"ok"`, with a valid certificate (no warning).

2. Polarion reachability and token, read-only. Run the probe in [Troubleshooting](../troubleshooting.md#probe-polarion-from-the-mcp-container), but replace `docker exec -i polarion-mcp` with `docker compose exec -T mcp` and run it in the Compose folder. Expected: `Polarion metadata HTTP 200: authenticated`.

3. A real tool call over HTTP, with your PAT. The server first opens a session (`initialize`), then you call a tool with the session ID. Run in Bash (replace the URL). Nothing shows while you paste the PAT, then press Enter. If `session:` stays empty, the PAT is wrong (401) or access is denied (403):

```bash
URL=https://YOUR-MCP-HOST/mcp
read -rsp 'Polarion PAT: ' PAT; printf '\n'
SID=$(curl -s -D - -o /dev/null -X POST "$URL" \
  -H "Authorization: Bearer $PAT" -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"curl","version":"1"}}}' \
  | tr -d '\r' | awk -F': ' 'tolower($1)=="mcp-session-id"{print $2}')
echo "session: $SID"
curl -s -X POST "$URL" \
  -H "Authorization: Bearer $PAT" -H "mcp-session-id: $SID" \
  -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"execute","arguments":{"code":"return await polarion.getCurrentUser({})"}}}'
unset PAT
```

Expected: a session ID, then a `data:` line whose `execute` result contains your Polarion user.

## If it fails

| Symptom | Fix |
|---|---|
| Certificate error | DNS is not ready yet or ports 80/443 are closed. Run `docker compose logs caddy`. |
| 403 Origin or Host rejected | `MCP_ALLOWED_HOSTS` must equal the hostname in the URL exactly. |
| 401 | The PAT is wrong or expired. Repeat the [token test](prerequisites.md#test-the-url-and-the-token). |
| 503 "Polarion could not be reached" | The container cannot reach `API_BASE_URL`. Check VPN, DNS and the [same-machine setup](prerequisites.md#polarion-runs-on-the-same-machine-as-docker-development-only). |
| Sign-in loops or `redirect_uri rejected` | Check `MCP_PUBLIC_URL`, the redirect setting and that `MCP_TOKEN_SECRET` did not change. |

## Update and stop

Update:

```bash
docker compose pull && docker compose up -d
```

Stop everything:

```bash
docker compose down
```

Pin a version by changing the image tag (`1.12.1`).

## Connect your client

Open the [guide for your client](../clients.md). Use `https://YOUR-MCP-HOST/mcp` (Option B) or `http://localhost:3000/mcp` (Option A, with your port if you changed it) as the server URL.

Final check in your client: ask `Which Polarion user am I? Use getCurrentUser.` Expected: the client calls a Polarion tool and shows your user.

<!-- book-nav:start -->
Previous: [Local setup (npm / npx)](local-npm.md) | Next: [Connect your client](../clients.md)
<!-- book-nav:end -->
