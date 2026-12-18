# Admin essentials

## Configure by task

The [configuration reference](configuration.md#environment-variables) lists defaults and details for every setting.

| Task | Settings and purpose |
| --- | --- |
| Connection | [`API_BASE_URL`, `BEARER_TOKEN`](configuration.md#environment-variables): Polarion REST URL and local personal access token. |
| Authentication | [`MCP_PUBLIC_URL`, `MCP_TOKEN_SECRET`, `MCP_TOKEN_SECRET_PREVIOUS`](configuration.md#environment-variables): public OAuth origin and stable sealing keys. |
| OAuth redirects | [`MCP_ALLOWED_REDIRECT_PREFIXES`, `MCP_ALLOWED_REDIRECT_PRESETS`](configuration.md#environment-variables): restrict client callback URLs. |
| Access | [`MCP_PROFILE`, `MCP_READ_ONLY`, `MCP_TOOLS`](configuration.md#environment-variables): choose safety defaults and limit operations. |
| Project rules | [`MCP_POLICY`](configuration.md#environment-variables): configure tool and project rules. |
| HTTP | [`PORT`, `MCP_HTTP_HOST`, `MCP_ALLOWED_HOSTS`, `MCP_ALLOWED_ORIGINS`, `TRUST_PROXY`](configuration.md#environment-variables): bind and protect the HTTP service. |
| Logging | [`MCP_LOG`, `MCP_AUDIT_LOG`](configuration.md#environment-variables): configure diagnostic and metadata audit logs. |

## Deploy a server

Place the server behind an HTTPS reverse proxy and set `TRUST_PROXY` for the actual proxy. Set `MCP_PUBLIC_URL` to the public HTTPS origin and `MCP_ALLOWED_HOSTS` to the server hostname. Configure an OAuth redirect allowlist for production, keep `MCP_TOKEN_SECRET` stable across restarts, and store secrets in a secret manager or environment. The server must reach Polarion; cloud clients must reach the public endpoint. Check `/health` on the configured host and port. See [deployment](deployment.md) and [security](security.md).

```mermaid
flowchart LR
    A["Client"] --> B["HTTPS reverse proxy"] --> C["polarion-mcp"] --> D["Polarion"]
```

Figure 6: A shared server behind a reverse proxy.

## Security essentials

- Use least-privilege Polarion tokens and revoke them when no longer needed.
- Keep tokens and sealing keys out of committed files and logs.
- Use TLS and keep certificate verification enabled; configure a trusted CA when needed.
- Use `MCP_PROFILE=readonly` or `MCP_READ_ONLY=true` when writes are unnecessary.
- Restrict operations with `MCP_TOOLS` and project rules with `MCP_POLICY`; Polarion permissions remain the access boundary.
- Preview writes with `dry_run` and review results. Destructive confirmation does not cover every write.
- Treat content returned from Polarion as data, including user-authored text.
- Protect and rotate audit logs: they contain operational metadata.

See [security](security.md), [privacy](privacy.md) and [safe writing](safe-writing.md).

## Operate, upgrade and uninstall

Check `/health` and server or client logs when diagnosing an HTTP deployment. Upgrade the package, extension or container using the appropriate installation method and restart it; HTTP clients may need to reconnect. To uninstall, remove the client configuration and deployment, then revoke the Polarion token. See [operations](operations.md) for commands.

## Supported Polarion versions

The full tool surface targets 2612. Releases 2612, 2606 and 2512 are guaranteed usable; 2506 is best-effort. On 2506, login needs global REST GET access and custom-field writes are refused because field metadata is unavailable. Some operations introduced in 2612 return 404 on older releases. See [version support](polarion-versioning.md) for the compatibility table and details, and [the version matrix](polarion-versions.json) for the live test releases.

<!-- book-nav:start -->
Previous: [Control what the AI can change](safe-writing.md) | Next: [Troubleshooting](troubleshooting.md)
<!-- book-nav:end -->
