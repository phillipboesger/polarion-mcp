# Extension seams

The MCP server supports synthetic tools and per-call extension hooks through `createPolarionServer` and `createMcpHttpApp` options. All tools pass through the same call pipeline.

## Virtual tools

Register a `VirtualTool` with `registerVirtualTool()` from `src/virtual-tools.ts`. It has a name, title, description, JSON input schema, MCP annotations, one toolset, and a handler. The handler receives `VirtualToolContext`, including `callPolarionTool()` for generated operations. That helper runs the normal executor, write guards, and request token handling. The normal server registers the built-in composite tools; the registry is therefore not empty by default.

Virtual tool arguments are validated against their schemas before handlers run. Schemas that intentionally allow custom properties retain their `additionalProperties` semantics. Mutating virtual tools use the same dry-run normalization and response text cap as generated tools.

Virtual tools follow the same filters as generated tools: `MCP_READ_ONLY` and `MCP_TOOLS` (by tool name). Their internal `callPolarionTool` calls are not limited by the name list, but read-only still applies to them. The `composites` toolset is reserved for synthetic tools that combine multiple Polarion operations.

## Per-call extensions

`extensions` accepts optional `policyHook`, `auditSink`, `authProvider`, and `instanceResolver` implementations. Defaults allow calls, discard audit events, derive an anonymous or token-scoped principal, and use the configured `API_BASE_URL`.

The policy hook runs before execution. `MCP_POLICY` supports tool and project rules; project checks run on outgoing requests. Project rules are process-wide: the last installed policy with `project` rules applies to every server in the process. Use a restricted Polarion token as the hard project access boundary. It can allow, deny with a reason, or require confirmation. A denial returns an MCP error and skips execution. The audit sink receives one event after each tool call; arguments and principal identifiers are SHA-256 hashed, and bearer tokens are never included. The event also carries metadata flags: a `dryRun` boolean, the `project` id derived from the arguments, and the `caller` token-scope hash. The instance resolver selects the REST API base URL for the authenticated principal.

`createPolarionServer` and `createMcpHttpApp` accept a `policy` option (the hook parsed from `MCP_POLICY`). It composes on the built-in or injected hook and can only narrow it: a policy `allow` never lifts a built-in confirmation or denial. The built-in file audit sink lives in `src/audit-file.ts`; the policy parsing and hooks live in `src/policy.ts`.

See the exported interfaces in `src/extensions.ts` and `src/virtual-tools.ts` for exact shapes.

## Telemetry hook

`createPolarionServer` accepts optional `telemetry` callbacks from `src/telemetry.ts`. `onSpanStart` receives the operation name, correlation ID, and tool name; `onSpanEnd` receives the span handle plus outcome and duration. The no-op default keeps the server dependency-free. Hook failures are isolated from tool execution.

The default policy hook can require destructive-call confirmation when `MCP_CONFIRM_DESTRUCTIVE=true`; supplying `extensions.policyHook` replaces it.

<!-- book-nav:start -->
Previous: [OpenAPI and Tool Generation](openapi-and-generation.md) | Next: [Live tests against a real Polarion](live-tests.md)
<!-- book-nav:end -->
