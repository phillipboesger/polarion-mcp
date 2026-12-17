# Privacy policy

Polarion MCP connects your AI client to the configured Polarion server. Requests and results can contain Polarion content. The AI client may send that content to its model provider; consult the client's privacy policy for its handling of data.

The server sends no telemetry, usage data or Polarion content to the author. Its requests go to the configured Polarion server. In self-hosted HTTP mode with client ID metadata documents enabled, it also fetches the metadata URL of a connecting client. If an administrator sets `MCP_UPLOAD_URL_HOSTS`, attachment uploads from a URL download the file from those hosts. A configured HTTP proxy sits in the request path.

For local stdio use, the bearer token is supplied through the environment. Keep client settings containing it private. In self-hosted HTTP OAuth mode, the Polarion token is encrypted inside the issued access and refresh tokens held by the client. The server keeps short-lived login and authorization data in memory. Protect the server's sealing secret.

The server emits operational and error logs. An administrator can configure an audit log; logs can contain operational details and should be protected.

For questions, use [GitHub Issues](https://github.com/phillipboesger/polarion-mcp/issues). Do not post tokens or sensitive content there.

<!-- book-nav:start -->
Previous: [Contributing](../.github/CONTRIBUTING.md) | Next: [Publishing and discovery](publishing.md)
<!-- book-nav:end -->
