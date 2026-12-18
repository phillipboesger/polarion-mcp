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

Replace `YOUR-POLARION`. The command asks for the token without showing it or saving it in your shell history. macOS and Linux:

```bash
read -rsp 'Polarion PAT: ' PAT; echo
printf 'Authorization: Bearer %s\n' "$PAT" | curl -i -H @- "https://YOUR-POLARION/polarion/rest/v1/metadata"
unset PAT
```

Windows PowerShell 7:

```powershell
$pat = Read-Host 'Polarion PAT' -MaskInput
curl.exe -i -H "Authorization: Bearer $pat" "https://YOUR-POLARION/polarion/rest/v1/metadata"
Remove-Variable pat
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

## Install the tools for your path

For path A, install [Node.js 22 or newer](https://nodejs.org). Open a new terminal and run `node -v`; it should show v22 or higher. Node.js includes `npx`.

For path C, install [Docker](https://docs.docker.com/get-started/get-docker/) and, on Linux, the Compose plugin. Start Docker and run `docker run --rm hello-world` and `docker compose version`. The host needs access to Polarion, including VPN access if required, and a public HTTPS URL for team and cloud clients.

## Polarion runs on the same machine as Docker (development only)

If Polarion runs on the Docker host for development, `localhost` inside a container refers to that container. Use `host.docker.internal`; on Linux add `--add-host=host.docker.internal:host-gateway` or Compose `extra_hosts: ["host.docker.internal:host-gateway"]`. If Polarion returns `request_rejected` HTTP 400, add that name to the Polarion container's `ALLOWED_HOSTS` and recreate it. See [Troubleshooting](../troubleshooting.md#allowed_hosts-recipe).

<!-- book-nav:start -->
Previous: [Choose your path](../choose-your-path.md) | Next: [Recipe A: run locally](local-npm.md)
<!-- book-nav:end -->
