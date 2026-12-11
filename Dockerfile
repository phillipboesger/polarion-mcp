# polarion-mcp — Multi-stage build
#
# Runs the MCP Streamable HTTP server on port 3000 (MCP_HTTP_PORT overrides).
# For stdio (MCP registry clients): docker run -i <image> node build/index.js
#
# Required env vars at runtime:
#   API_BASE_URL    — e.g. https://your-polarion.com/polarion/rest/v1
#   (no credentials: each client sends its own Polarion PAT as the Bearer token of /mcp)
#
# Optional:
#   MCP_HTTP_PORT               (default 3000)
#   MCP_HTTP_HOST               bind address (default 0.0.0.0; use 127.0.0.1 behind a TLS proxy)
#   MCP_ALLOWED_HOSTS           comma-separated allow-list for DNS-rebinding protection
#   NODE_TLS_REJECT_UNAUTHORIZED=0  disable SSL verification for self-signed certs

# ── Builder ──────────────────────────────────────────────────────────────────
FROM node:24-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts

COPY tsconfig.json ./
COPY src ./src
COPY scripts ./scripts
RUN npm run build

# ── Runtime ──────────────────────────────────────────────────────────────────
FROM node:24-alpine AS runtime
WORKDIR /app
# Lets the MCP registry verify that server.json's name owns this image.
LABEL io.modelcontextprotocol.server.name="io.github.phillipboesger/polarion-mcp"
ENV NODE_ENV=production

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

COPY --from=builder /app/build ./build
COPY plugin/skills ./plugin/skills

USER node

EXPOSE 3000

CMD ["node", "build/mcp-http-server.js"]
