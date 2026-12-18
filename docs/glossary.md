# Glossary

- **ALM**: Application lifecycle management, the kind of work Polarion supports.
- **Bearer**: The word before a token in an Authorization header: `Bearer YOUR_PAT`.
- **Caddy**: A web server that can handle HTTPS in front of the MCP server.
- **Code Mode**: A way for an assistant to discover and execute Polarion operations through code.
- **Container and image**: A container runs an isolated program; an image packages it.
- **curl**: A command-line tool for sending web requests.
- **DCR**: Dynamic client registration, a way for an OAuth client to register with a server.
- **DNS A record**: A DNS entry that points a hostname to an IPv4 address.
- **Docker**: Software that runs programs in containers. Docker Compose starts services from a file.
- **Document (LiveDoc)**: A Polarion document containing structured content and Work Items.
- **Dry run**: A preview of a write operation without applying the change.
- **HTTPS and TLS**: Technologies that protect web traffic with encryption and certificates.
- **localhost**: The current machine; inside a container, the container itself.
- **MCP**: Model Context Protocol, a protocol for connecting AI clients to tools and data.
- **MCP client**: An app that connects to an MCP server for its capabilities.
- **npx**: A tool installed with Node.js that can download and start a package.
- **OAuth**: An authorization flow using browser sign-in, used by clients such as claude.ai and ChatGPT.
- **PAT**: Personal access token, a password-like token that lets the server act as you in Polarion.
- **Placeholders**: Capitalized examples such as `YOUR-POLARION`, `YOUR_USERNAME`, `YOUR_PAT` and `YOUR-MCP-HOST`; replace them with your values.
- **Polarion**: The ALM system your assistant works with.
- **REST**: The web interface used to read and write Polarion data.
- **REST URL**: Your Polarion address followed by `/polarion/rest/v1`.
- **REST wrapper**: An optional HTTP service (`build/http-server.js`) that offers the Polarion operations as plain REST endpoints for clients without MCP, such as Custom GPT Actions.
- **Reverse proxy**: A program that accepts traffic and forwards it to a server.
- **SSH**: A way to log in to another machine from a terminal.
- **stdio**: Standard input and output, pipes used by a client to exchange messages with a program it starts.
- **Streamable HTTP**: An MCP transport that connects a client to a server over HTTP.
- **Terminal**: An application for running commands, such as macOS Terminal, a Linux shell or Windows PowerShell.
- **Tool**: An operation an MCP client can ask the server to perform.
- **VPS**: A virtual server rented from a hosting provider.
- **Work Item**: A Polarion record such as a requirement, task or defect.
- **YOUR-POLARION**: Your Polarion host and optional port, without `https://` or a path.

<!-- book-nav:start -->
Previous: [Client matrix](clients.md) | Next: [Privacy policy](privacy.md)
<!-- book-nav:end -->
