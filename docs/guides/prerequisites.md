# Prerequisites: Polarion access, Node.js or Docker

## Find your Polarion REST URL

Write down your Polarion address, the one you open in the browser. The REST URL is that address plus `/polarion/rest/v1`. Keep the port if there is one.

Example: `https://polarion.mycompany.com/polarion/rest/v1`

Expected: a URL ending in `/polarion/rest/v1`.

If not: ask your Polarion administrator for the address.

The Docker host must be able to reach this URL, including through a VPN if needed.

## Create a personal access token (PAT)

A PAT is a password-like token that lets the server act as you in Polarion. Polarion enforces your permissions.

1. Open `https://YOUR-POLARION/polarion/#/user_tokens?id=YOUR_USERNAME` in the browser. `YOUR_USERNAME` is the name you log in with. The page is your Personal Access Token section.
2. Enter a name and an expiry date.
3. Click Create Token.
4. Copy the token at once. Polarion shows it only once.

Expected: the token appears on screen. If Create Token is missing, see the note below.

If not: the page says "X-Rest-Token generation is not allowed". Ask your Polarion administrator to add these lines to `polarion.properties` (Polarion's server configuration file) and restart Polarion:

```
com.siemens.polarion.rest.enabled=true
com.siemens.polarion.rest.security.restApiToken.enabled=true
```

## Test the URL and the token

Replace `YOUR-POLARION` and `YOUR_PAT`. macOS and Linux (on Windows PowerShell write `curl.exe` instead of `curl`):

```bash
curl -i -H "Authorization: Bearer YOUR_PAT" "https://YOUR-POLARION/polarion/rest/v1/metadata"
```

Expected: `HTTP/1.1 200` and JSON that contains `metadata`. This needs Polarion 2512 or newer. On 2506 it returns 404; request `/projects?page[size]=1` instead (needs global REST GET).

If not:

| Result | Meaning and fix |
|---|---|
| 401 | The token is wrong, cut off or expired. Create a new one. |
| 403 | Polarion denies access. Check your license and REST permissions. |
| 404 | Wrong URL, or Polarion 2506 (no `/metadata`). Check the URL; on 2506 test `/projects?page[size]=1` instead. |
| Timeout or certificate error | Wrong address, VPN needed, or a company certificate. See [Troubleshooting](../troubleshooting.md). |

Project-only users can use the metadata check on Polarion 2512 and newer. Polarion 2506 requires global REST GET for the projects check. See [Troubleshooting](../troubleshooting.md).

## For the local setup: install Node.js 22+

Node.js runs the server. `npx` (installed with Node.js) downloads and starts it.

1. Download the LTS installer (LTS means long-term support, the stable release) from <https://nodejs.org>.
2. Run the installer.
3. Open a new terminal.
4. Check the version:

```bash
node -v
```

Expected: `v22.` or higher.

If not: an older version prints, or `command not found`. Reinstall from nodejs.org and open a new terminal.

## For the server setup: install Docker

Docker runs the server in an isolated container.

1. Install Docker Desktop (macOS, Windows) or Docker Engine (Linux): <https://docs.docker.com/get-started/get-docker/>. On Linux also install the Compose plugin.
2. Start Docker.
3. Check both tools (on Linux you may need `sudo`, or add your user to the `docker` group):

```bash
docker run --rm hello-world
docker compose version
```

Expected: a "Hello from Docker!" message, then a Compose version.

If not: `Cannot connect to the Docker daemon` means Docker is not running. Start Docker Desktop, or on Linux `sudo systemctl start docker`.

## Polarion runs on the same machine as Docker (development only)

Skip this for a real Polarion hostname. Inside a container `localhost` is the container itself, so it cannot reach Polarion that way.

- Docker Desktop: use `host.docker.internal` as the host in `API_BASE_URL`.
- Linux: add `--add-host=host.docker.internal:host-gateway` (or `extra_hosts: ["host.docker.internal:host-gateway"]` in Compose) and use the same host.
- Polarion answers `request_rejected HTTP 400`? Polarion's own host allowlist rejects that name. Add it to `ALLOWED_HOSTS` on the Polarion container and recreate the container (a restart is not enough). Example value: `localhost,127.0.0.1,0.0.0.0,host.docker.internal`. See [Troubleshooting](../troubleshooting.md).

Expected: the container can reach Polarion using the host name.

If not: see [Troubleshooting](../troubleshooting.md).

## Check

The token test returns HTTP 200, and Node.js or Docker is installed for your setup.

## If it fails

See [Troubleshooting](../troubleshooting.md).

<!-- book-nav:start -->
Previous: [Choose your path](../choose-your-path.md) | Next: [Local setup (npm / npx)](local-npm.md)
<!-- book-nav:end -->
