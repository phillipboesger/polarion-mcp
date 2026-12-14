/**
 * Shared MCP server factory for the Polarion REST API server.
 *
 * This module builds a fully-configured MCP {@link Server} instance with all
 * tool, resource, and prompt handlers registered. It is transport-agnostic: the
 * same server definition is reused by every entry point.
 *
 * Entry points:
 * - src/index.ts          -> stdio transport (local MCP clients)
 * - src/mcp-http-server.ts -> Streamable HTTP transport (remote clients, e.g. Claude.ai)
 *
 * Keeping the handler registration in one place guarantees that all transports
 * expose exactly the same tools, resources, and prompts.
 */

import { convertMarkdownRequestBody } from './markdown-input.js';
import { Server, McpServer, ResourceTemplate, UriTemplate, inputRequired, inputResponse } from "@modelcontextprotocol/server";
import type { SkillCatalog } from '@modelcontextprotocol/server/ext/skills';
import { ConfirmationState, confirmationBinding, confirmationPrincipal, type VerifiedConfirmation } from './confirmation-state.js';

import { SERVER_NAME, SERVER_VERSION } from './config.js';
import { compileZodSchema, normalizeDryRun, sanitizeInputSchema } from './utils.js';
import { listPolarionResources, readPolarionResource, getPolarionPrompts, getPolarionPrompt, serverInstructions, pruneDisabledTools } from './polarion.js';
import { securitySchemes } from './tools.js';
import { enabledTools, dependencyTools, filterTools, type ToolFilter } from './tool-filter.js';
import { withExpectedUpdatedProperty } from './overwrite-guard.js';
import { withVerifyProperty, type WriteLimits } from './write-verification.js';
import { executeApiTool, capToolResponseText, DEFAULT_MAX_RESPONSE_CHARS } from './executor.js';
import { lenientOutputSchema } from './output-schema.js';
import { listVirtualTools, virtualToolRevision, type VirtualTool } from './virtual-tools.js';
import { createDefaultExtensions, auditProjectId, hashAuditValue, type PolarionExtensions, type PolicyHook } from './extensions.js';
import { composePolicyHook } from './policy.js';
import { API_BASE_URL, getBearerToken, tokenScope, requestCallerRole } from './config.js';
import { parseToolFilter } from './tool-filter.js';
import { renderRichTextFieldsAsMarkdown } from './markdown.js';
import { randomUUID, createHash } from 'node:crypto';
import type { CallToolResult, ServerOptions } from '@modelcontextprotocol/server';
import { ToolCallRateLimiter } from './tool-rate-limit.js';
import { annotatePolarionResult, annotateToolText, markUntrustedText } from './untrusted-content.js';
import { correlationIdFrom, createLogger, type LogFormat, type LogLevel, type PipelineLogger } from './logger.js';
import { NOOP_TELEMETRY, type TelemetryHooks } from './telemetry.js';
import './composite-tools.js';
import { decodePolarionIdentifier, registerCompositeTools } from './composite-search.js';
import { executeTool as executeToolWithPagination } from './tool-execution.js';
import { buildSdk, codeModeTools, CODE_MODE_INSTRUCTIONS, SCRIPT_ENDED, type CodeModeConfig, type SdkOperation } from './code-mode.js';
import type { SandboxLimits } from './code-sandbox.js';
import { SandboxPause } from './code-sandbox.js';
import { toolsetsForDefinition } from './toolsets.js';

/**
 * Creates a new, fully-configured Polarion MCP server.
 *
 * Registers handlers for tools (list/call), resources (list/read), and prompts
 * (list/get). A fresh instance should be created per transport connection; for
 * the Streamable HTTP transport that means one instance per session.
 *
 * @returns A {@link Server} ready to be connected to any MCP transport.
 */
/** @param tools - The deployment and session-filtered tool definitions. */
function toolsForClient(tools: ReadonlyMap<string, import('./types.js').McpToolDefinition>): Array<{ name: string; [key: string]: unknown }> {
  return [...tools.values()].sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0).map(def => ({
    name: def.name,
    description: def.description,
    inputSchema: sanitizeInputSchema(withExpectedUpdatedProperty({ ...def, inputSchema: withVerifyProperty(def) })),
    ...(def.annotations ? { annotations: def.annotations } : {}),
    ...(def.outputSchema ? { outputSchema: lenientOutputSchema(def.outputSchema) } : {}),
  }));
}


interface InnerConfirmationRun {
  outerArgs: Record<string, unknown>;
  /** The outer execute call's owner; the state signed at a pause belongs to it. */
  outerCaller: string;
  callerId: string;
  tokenScope: string;
  catalogKey?: string;
  paused: boolean;
  queue: Promise<void>;
  id: string;
  pause: SandboxPause;
  controller: AbortController;
  publish: (result: CallToolResult) => void;
  next: Promise<CallToolResult>;
  decision?: (accepted: boolean) => void;
  timer?: NodeJS.Timeout;
  detach?: () => void;
  progress?: ToolCallPipelineOptions['reportProgress'];
  done?: Promise<CallToolResult>;
  pending?: { principal: string; tool: string; args: string; approvalId: string };
  sentWrites: number;
  approvals: number;
}

const pausedRuns = new WeakMap<ConfirmationState, Map<string, InnerConfirmationRun>>();
const reservedRuns = new Set<InnerConfirmationRun>();

function disposeRun(run: InnerConfirmationRun): void {
  clearTimeout(run.timer);
  run.detach?.();
  run.controller.abort();
  run.decision?.(false);
  run.pause.resume();
}

export async function disposePausedRuns(store: ConfirmationState): Promise<void> {
  store.closing = true;
  const active = [...runs(store).values()];
  // Running scripts are cancelled too: after a disconnect or shutdown, no further writes may be sent.
  for (const run of active) disposeRun(run);
  await Promise.allSettled(active.flatMap(run => run.done ? [run.done] : []));
}
function runs(store: ConfirmationState): Map<string, InnerConfirmationRun> {
  let map = pausedRuns.get(store);
  if (!map) { map = new Map(); pausedRuns.set(store, map); }
  return map;
}
function resetEvent(run: InnerConfirmationRun): void {
  run.next = new Promise(resolve => { run.publish = resolve; });
}
function attachRequest(run: InnerConfirmationRun, options: ToolCallPipelineOptions): void {
  run.detach?.();
  run.progress = options.reportProgress;
  const signal = options.signal;
  const abort = () => { run.controller.abort(); run.pause.resume(); };
  if (signal?.aborted) abort();
  else signal?.addEventListener('abort', abort, { once: true });
  run.detach = () => signal?.removeEventListener('abort', abort);
}

interface ToolCallPipelineOptions {
  clientTools: ReadonlyMap<string, import('./types.js').McpToolDefinition>;
  virtualTools: readonly VirtualTool[];
  extensions: PolarionExtensions;
  maxResponseChars: number;
  logger: PipelineLogger;
  signal?: AbortSignal;
  /** Set for calls inside `execute`: once aborted, a confirmation no longer authorizes the call. */
  confirmationDeadline?: AbortSignal;
  rateLimiter: ToolCallRateLimiter;
  markUntrusted: boolean;
  telemetry: TelemetryHooks;
  transport: 'stdio' | 'http';
  verifyWrites?: boolean;
  writeLimits?: WriteLimits;
  correlationId?: string;
  server: Server;
  modernElicitation?: boolean;
  modernConfirmation?: { state?: VerifiedConfirmation; responses?: Record<string, unknown>; store: ConfirmationState; inner?: boolean };
  innerRun?: InnerConfirmationRun;
  catalogKey?: string;
  reportProgress?: (progress: { progress: number; total?: number; message?: string }) => Promise<void>;
  /** Set in code mode: the SDK behind `execute`. Inner calls run with these composites and without this field. */
  codeMode?: { ops: readonly SdkOperation[]; config: CodeModeConfig; composites: readonly VirtualTool[] };
  /** True when a policy hook is configured, so an inner Code Mode call can require confirmation even when the outer call does not. */
  policyActive?: boolean;
}

function requiresConfirmation(toolName: string, annotations: import('./types.js').McpToolAnnotations | undefined): boolean {
  if (annotations?.readOnlyHint === true) return false;
  return annotations?.destructiveHint === true || /^(?:delete|patchAll)/i.test(toolName) || /bulk/i.test(toolName);
}

function sentWritesWarning(run: InnerConfirmationRun): string {
  return run.sentWrites ? `${run.sentWrites} write call(s) were already sent to Polarion; any that succeeded remain applied and should be verified.` : 'No write calls were sent.';
}

function matchingPendingRun(store: ConfirmationState | undefined, state: VerifiedConfirmation | undefined, scope: string): InnerConfirmationRun | undefined {
  if (!store || !state?.usable || !state.pending?.runId) return undefined;
  const run = runs(store).get(state.pending.runId);
  if (!run?.paused || run.tokenScope !== scope || !run.pending || run.pending.approvalId !== state.pending.approvalId || run.pending.principal !== state.pending.principal || run.pending.tool !== state.pending.tool || run.pending.args !== state.pending.args) return undefined;
  return run;
}

/** A current approval that cannot be used ends its run, so the run neither waits for expiry nor keeps its slot. */
async function stopPendingRun(run: InnerConfirmationRun, result: CallToolResult | undefined): Promise<void> {
  disposeRun(run);
  await run.done;
  result?.content.push({ type: 'text', text: `The paused script was stopped; do not retry this approval. ${sentWritesWarning(run)}` });
}

function actionSummary(toolName: string, args: Record<string, unknown>): string {
  const safe = JSON.stringify(args, (key, value) => /^(?:pat|token|secret|password|authorization)$/i.test(key) || /(?:token|secret)$/i.test(key) ? '[REDACTED]' : value);
  return `${toolName} ${safe ?? '{}'}`;
}

async function requestDestructiveConfirmation(server: Server, toolName: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<'accepted' | 'declined' | 'cancelled' | 'fallback'> {
  const elicitation = server.getClientCapabilities()?.elicitation;
  if (!elicitation || (!elicitation.form && elicitation.url)) return args.confirm === true ? 'accepted' : 'fallback';
  try {
    const response = await server.request({ method: 'elicitation/create', params: {
      mode: 'form',
      message: `Confirm this Polarion action: ${actionSummary(toolName, args)}`,
      requestedSchema: {
        type: 'object',
        properties: { confirm: { type: 'boolean', title: 'Confirm action', description: 'Allow this Polarion tool call to proceed.' } },
        required: ['confirm'],
      },
    } }, { signal });
    if (response.action === 'accept' && response.content?.confirm === true) return 'accepted';
    return response.action === 'cancel' ? 'cancelled' : 'declined';
  } catch {
    return 'cancelled';
  }
}

/** Applies auth, policy, execution, and audit once for every MCP tools/call request. */
async function callToolPipeline(toolName: string, args: Record<string, unknown>, options: ToolCallPipelineOptions): Promise<CallToolResult> {
  // Discover mode is a wrapper for the real tool. Dispatch before the pipeline
  // so only the target call consumes policy, limiter, audit, telemetry, and marking.
  if (options.virtualTools.some(tool => tool.name === 'call_tool')) {
    const virtual = options.virtualTools.find(tool => tool.name === 'call_tool');
    if (toolName === virtual?.name) {
      const target = String(args.name ?? '');
      if (!options.clientTools.has(target)) return { content: [{ type: 'text', text: `Error: Unknown or filtered tool: ${target}` }], isError: true };
      return callToolPipeline(target, (args.arguments ?? {}) as Record<string, unknown>, options);
    }
  }
  const started = Date.now();
  const correlationId = options.correlationId ?? randomUUID();
  const virtual = options.virtualTools.find(tool => tool.name === toolName);
  const generated = options.clientTools.get(toolName);
  const annotations = virtual?.annotations ?? generated?.annotations;
  const destructive = requiresConfirmation(toolName, annotations);
  const bearerToken = getBearerToken();
  const callArgs = { ...args };
  delete callArgs.confirm;
  const userScope = tokenScope(bearerToken);
  let principal = { id: userScope ?? 'anonymous' } as Awaited<ReturnType<PolarionExtensions['authProvider']['validateRequest']>>;
  let outcome = 'error' as 'success' | 'error' | 'denied' | 'confirmation-required';
  let result: CallToolResult | undefined;
  let resumed = false;
  const span = (() => {
    try { return options.telemetry.onSpanStart({ name: 'polarion.tools.call', correlationId, tool: toolName }); } catch { return undefined; }
  })();
    let beforeMutatingSend: (() => void) | undefined;
    let modernExecuteConfirmation = false;
    let approvedRule: object | undefined;
    let dependencyDenied = false;
    // Resolved once per call, so an approval is checked against the same instance the call is sent to.
    let instance: Promise<{ apiBaseUrl: string }> | undefined;
    const resolveInstance = () => instance ??= Promise.resolve(options.extensions.instanceResolver.resolve(principal));
    const confirmationCaller = async () => confirmationPrincipal(principal.id, userScope ?? '', (await resolveInstance()).apiBaseUrl);
    const execute = async (): Promise<void> => {
      if (options.innerRun?.paused) {
        result = { content: [{ type: 'text', text: 'Call not sent: execute is paused for confirmation.' }], isError: true };
        outcome = 'confirmation-required';
        return;
      }
      if (virtual) {
        const resolved = await resolveInstance();
        // The inner run exists whenever a policy is configured: a rule can demand
        // confirmation for an inner call even when the outer `execute` call itself
        // was allowed without one.
        const innerRun: InnerConfirmationRun | undefined = (modernExecuteConfirmation || options.policyActive === true) && options.codeMode && options.modernElicitation === true && options.modernConfirmation
          ? { outerArgs: args, outerCaller: await confirmationCaller(), callerId: principal.id, tokenScope: userScope, catalogKey: options.catalogKey, paused: false, sentWrites: 0, approvals: 0, queue: Promise.resolve(), id: randomUUID(), pause: new SandboxPause(), controller: new AbortController(), publish: () => undefined, next: Promise.resolve({ content: [] }) }
          : undefined;
        if (innerRun) { resetEvent(innerRun); attachRequest(innerRun, options); }
        const virtualResult = Promise.resolve(virtual.handler(callArgs, {
          callTool: options.codeMode ? async (name, innerArgs, confirmationDeadline) => {
            const call = async (): Promise<CallToolResult> => {
              if (innerRun?.paused) return { content: [{ type: 'text', text: 'Call not sent: execute is paused for confirmation.' }], isError: true };
              return callToolPipeline(name, innerArgs, {
                ...options, signal: innerRun?.controller.signal ?? options.signal, reportProgress: innerRun ? progress => innerRun.progress?.(progress) ?? Promise.resolve() : options.reportProgress, confirmationDeadline, virtualTools: options.codeMode!.composites, codeMode: undefined, correlationId: undefined, innerRun,
                modernConfirmation: options.modernConfirmation ? { store: options.modernConfirmation.store, inner: true } : undefined,
              });
            };
            if (!innerRun) return call();
            const op = options.codeMode!.ops.find(i => i.name === name);
            if (op?.readOnly && (await options.extensions.policyHook.beforeCall({ tool: name, args: innerArgs, user: principal, readOnly: true, destructive: false, dryRunCapable: op.dryRunCapable })).action !== 'requireConfirmation') return call();
            const queued = innerRun.queue.then(call);
            innerRun.queue = queued.then(() => undefined, () => undefined);
            return queued;
          } : undefined,
          callPolarionTool: async (name, callArgs) => {
            // Dependencies bypass the name list, but only a composite that may write reaches a write. Read-only
            // deployments and sessions list read-only composites only, so this also enforces their restriction.
            const definition = dependencyTools.get(name);
            if (definition && (virtual.annotations?.readOnlyHint === true || requestCallerRole.getStore() === 'read') && definition.annotations?.readOnlyHint !== true) {
              dependencyDenied = true;
              const project = auditProjectId(callArgs);
              await options.extensions.auditSink.record({ timestamp: new Date().toISOString(), correlationId, tool: name, argsHash: hashAuditValue(callArgs), userIdHash: createHash('sha256').update(principal.id).digest('hex'), outcome: 'denied', durationMs: 0, ...(project !== undefined ? { project } : {}), caller: userScope });
              return { content: [{ type: 'text', text: `Error: Read-only tool filter: ${name}` }], isError: true };
            }
            if (!definition) return { content: [{ type: 'text', text: `Error: Unknown tool requested: ${name}` }], isError: true };
            // Every dependency call runs the policy with its own name and arguments;
            // anything but allow is denied, so a blocked operation cannot be reached
            // through a composite that the rule does not name.
            const dependencyDecision = await options.extensions.policyHook.beforeCall({
              tool: name, args: callArgs, user: principal,
              readOnly: definition.annotations?.readOnlyHint === true,
              destructive: requiresConfirmation(name, definition.annotations),
              dryRunCapable: definition.inputSchema?.properties?.dry_run !== undefined,
            });
            if (dependencyDecision.action === 'deny' || (dependencyDecision.action === 'requireConfirmation' && !(definition.annotations?.readOnlyHint === true && approvedRule !== undefined && dependencyDecision.rule === approvedRule))) {
              dependencyDenied = true;
              const project = auditProjectId(callArgs);
              await options.extensions.auditSink.record({ timestamp: new Date().toISOString(), correlationId, tool: name, argsHash: hashAuditValue(callArgs), userIdHash: createHash('sha256').update(principal.id).digest('hex'), outcome: 'denied', durationMs: 0, ...(project !== undefined ? { project } : {}), caller: userScope });
              const reason = dependencyDecision.action === 'deny' ? dependencyDecision.reason : `Error: ${name} requires confirmation by MCP_POLICY, which cannot be granted inside a composite call, so it was not sent. Write the rule for the composite instead.`;
              return { content: [{ type: 'text', text: reason }], isError: true };
            }
            return executeToolWithPagination(name, definition, callArgs, securitySchemes, executeApiTool, {
              apiBaseUrl: resolved.apiBaseUrl, maxResponseChars: options.maxResponseChars, signal: options.signal, beforeMutatingSend, verifyWrites: options.verifyWrites, writeLimits: options.writeLimits,
              beforeNextPage: () => {
                const retryAfter = options.rateLimiter.check(principal.id);
                if (retryAfter !== undefined) throw new Error(`Tool call rate limit exceeded. Retry in ${retryAfter} seconds.`);
              },
            });
          },
          requestBearerToken: bearerToken,
          userScope,
          apiBaseUrl: resolved.apiBaseUrl,
          transport: options.transport,
          logger: options.logger,
          signal: innerRun?.controller.signal ?? options.signal ?? new AbortController().signal,
          sandboxPause: innerRun?.pause,
          reportProgress: innerRun ? progress => innerRun.progress?.(progress) ?? Promise.resolve() : options.reportProgress ?? (async () => undefined),
        }));
        if (innerRun) {
          innerRun.done = virtualResult.finally(() => { innerRun.detach?.(); clearTimeout(innerRun.timer); runs(options.modernConfirmation!.store).delete(innerRun.id); reservedRuns.delete(innerRun); });
          result = await Promise.race([innerRun.done, innerRun.next]);
        } else result = await virtualResult;
        if (innerRun?.paused) {
          outcome = 'confirmation-required';
          return;
        }
        outcome = dependencyDenied ? 'denied' : result.isError ? 'error' : 'success';
      } else if (generated) {
        const resolved = await resolveInstance();
        result = await executeToolWithPagination(toolName, generated, callArgs, securitySchemes, executeApiTool, {
          apiBaseUrl: resolved.apiBaseUrl, maxResponseChars: options.maxResponseChars, signal: options.signal, beforeMutatingSend, verifyWrites: options.verifyWrites, writeLimits: options.writeLimits,
          beforeNextPage: () => {
            const retryAfter = options.rateLimiter.check(principal.id);
            if (retryAfter !== undefined) throw new Error(`Tool call rate limit exceeded. Retry in ${retryAfter} seconds.`);
          },
        });
      outcome = result.isError ? 'error' : 'success';
      } else {
        options.logger.error(`[ERROR] Unknown tool requested: ${toolName}`);
        result = { content: [{ type: 'text', text: `Error: Unknown tool requested: ${toolName}` }], isError: true };
        outcome = 'error';
      }
    };
  try {
    if (options.codeMode && !options.virtualTools.some(tool => tool.name === toolName)) {
      result = { content: [{ type: 'text', text: `Error: Unknown tool requested: ${toolName}. Code Mode exposes only search and execute.` }], isError: true };
      outcome = 'denied';
      return result;
    }
    const pendingRun = matchingPendingRun(options.modernConfirmation?.store, options.modernConfirmation?.state, userScope);
    if (pendingRun) {
      const refusal = pendingRun.catalogKey !== options.catalogKey ? 'The tool restrictions differ from those used to start the paused script.'
        : options.modernElicitation !== true ? 'The retry does not declare form elicitation support.' : undefined;
      if (refusal) {
        result = { content: [{ type: 'text', text: refusal }], isError: true };
        return result;
      }
    }
    principal = await options.extensions.authProvider.validateRequest({ bearerToken, userScope });
    const retryAfter = options.rateLimiter.check(principal.id);
    if (retryAfter !== undefined) {
      outcome = 'denied';
      result = { content: [{ type: 'text', text: `Tool call rate limit exceeded. Retry in ${retryAfter} seconds.` }], isError: true };
      return result;
    }
    if (requestCallerRole.getStore() === 'read' && annotations?.readOnlyHint !== true) {
      outcome = 'denied';
      result = { content: [{ type: 'text', text: 'Error: Read-only caller cannot invoke write tools.' }], isError: true };
      return result;
    }
    const decision = await options.extensions.policyHook.beforeCall({
      tool: toolName, args, user: principal,
      readOnly: annotations?.readOnlyHint === true,
      destructive,
      // A readOnly rule may trust dry_run only when the tool actually supports it.
      dryRunCapable: generated?.inputSchema?.properties?.dry_run !== undefined || virtual?.dryRunSafe === true,
    });
    modernExecuteConfirmation = decision.action === 'requireConfirmation';
    const suppliedState = options.modernConfirmation?.state;
    if (suppliedState && decision.action !== 'deny') {
      const binding = confirmationBinding(await confirmationCaller(), toolName, args);
      if (!suppliedState.usable || suppliedState.principal !== binding.principal || suppliedState.tool !== binding.tool || suppliedState.args !== binding.args) {
        outcome = 'confirmation-required';
        result = { content: [{ type: 'text', text: suppliedState.pending ? 'Invalid or already used confirmation. Calls approved earlier in this script may already have been sent; verify them before retrying.' : 'Invalid or already used confirmation.' }], isError: true };
        return result;
      }
      const response = inputResponse(options.modernConfirmation?.responses, 'confirm');
      const runId = suppliedState.pending?.runId;
      if (suppliedState.pending && !runId) {
        result = { content: [{ type: 'text', text: 'Unknown or expired execute run. Calls approved earlier in this script may already have been sent; verify them before retrying.' }], isError: true };
        resumed = true;
      } else if (runId) {
        const store = options.modernConfirmation!.store;
        const run = runs(store).get(runId);
        if (!run || !run.paused || !run.decision || !run.pending || run.pending.principal !== binding.principal || run.pending.principal !== suppliedState.pending?.principal || run.pending.tool !== suppliedState.pending?.tool || run.pending.args !== suppliedState.pending?.args || run.pending.approvalId !== suppliedState.pending?.approvalId) {
          result = { content: [{ type: 'text', text: 'Unknown or expired execute run. Calls approved earlier in this script may already have been sent; verify them before retrying.' }], isError: true };
          resumed = true;
        } else {
          clearTimeout(run.timer);
          const accepted = response.kind === 'elicit' && response.action === 'accept' && response.content?.confirm === true;
          if (!accepted) {
            disposeRun(run);
            await run.done;
            result = { content: [{ type: 'text', text: `The destructive tool call was declined or cancelled. ${sentWritesWarning(run)}` }], isError: true };
            outcome = 'confirmation-required';
          } else {
            resetEvent(run);
            attachRequest(run, options);
            run.paused = false;
            run.decision(true);
            run.pause.resume();
            result = await Promise.race([run.done!, run.next]);
            outcome = run.paused ? 'confirmation-required' : result.isError ? 'error' : 'success';
          }
          resumed = true;
        }
      }
      if (!resumed && (response.kind !== 'elicit' || response.action !== 'accept' || response.content?.confirm !== true)) {
        outcome = 'confirmation-required';
        const cancelled = response.kind !== 'elicit' || response.action === 'cancel';
        result = { content: [{ type: 'text', text: cancelled ? 'The destructive tool call was cancelled.' : 'The destructive tool call was declined.' }], isError: true };
        return result;
      }
    }
    if (resumed) {
      // The continuation uses the same result processing below as a direct call.
    } else if (decision.action === 'deny') {
      outcome = 'denied';
      result = { content: [{ type: 'text', text: decision.reason }], isError: true };
    } else {
      // Normalize and validate before confirmation selection, so malformed flags
      // cannot turn a preview request into a write and virtual schemas are not
      // merely descriptive.
      const dryRun = normalizeDryRun(args.dry_run);
      if (dryRun !== undefined) callArgs.dry_run = dryRun;
      if (virtual) {
        const properties = virtual.inputSchema?.properties as Record<string, unknown> | undefined;
        const openSchema = properties === undefined || virtual.inputSchema.additionalProperties === true;
        const unknown = openSchema ? [] : Object.keys(callArgs).filter(key => !key.startsWith('_') && key !== 'dry_run' && !Object.hasOwn(properties, key));
        if (unknown.length) throw new Error(`Invalid arguments for tool '${toolName}': unknown argument(s) ${unknown.join(', ')}`);
        // dry_run is a shared control: strict schemas that do not declare it must not reject it.
        const schemaInput = Object.fromEntries(Object.entries(callArgs).filter(([key]) => !key.startsWith('_') && (key !== 'dry_run' || (properties !== undefined && Object.hasOwn(properties, key)))));
        let validated: Record<string, unknown>;
        try {
          validated = compileZodSchema(virtual.inputSchema).parse(schemaInput) as Record<string, unknown>;
        } catch (error) {
          if (error instanceof Error && error.name === 'ZodError') {
            const issues = (error as Error & { issues?: Array<{ path: PropertyKey[]; message: string }> }).issues ?? [];
            throw new Error(`Invalid arguments for tool '${toolName}': ${issues.map(issue => `${issue.path.join('.') || 'arguments'}: ${issue.message}`).join(', ')}`, { cause: error });
          }
          throw new Error(`Could not validate arguments for tool '${toolName}': ${error instanceof Error ? error.message : String(error)}`, { cause: error });
        }
        // Keep protocol metadata and the shared dry_run control available to
        // handlers, matching the generated executor's reserved-key behavior.
        Object.assign(callArgs, openSchema ? schemaInput : validated, Object.fromEntries(Object.entries(args).filter(([key]) => key.startsWith('_'))));
        if (dryRun !== undefined) callArgs.dry_run = dryRun;
      }
      const safePreview = dryRun === true && (generated?.inputSchema?.properties?.dry_run !== undefined || virtual?.dryRunSafe === true);
      let countedSend = false;
      if (options.innerRun && annotations?.readOnlyHint !== true && !safePreview) beforeMutatingSend = () => {
        if (options.confirmationDeadline?.aborted || options.signal?.aborted) throw new Error(SCRIPT_ENDED);
        if (!countedSend) { countedSend = true; options.innerRun!.sentWrites += 1; }
      };
      // An unknown or filtered tool cannot run, so there is nothing to confirm.
      if (decision.action === 'requireConfirmation' && !safePreview && (virtual || generated)) {
        const expired = options.confirmationDeadline;
        const promptSignal = expired && options.signal ? AbortSignal.any([options.signal, expired]) : expired ?? options.signal;
        let confirmation: 'accepted' | 'declined' | 'cancelled' | 'fallback' | 'unavailable' = 'unavailable';
        if (expired?.aborted) confirmation = 'cancelled';
        else if (options.modernElicitation === true && options.modernConfirmation?.inner && options.innerRun) {
          const run = options.innerRun;
          const pending = { ...confirmationBinding(await confirmationCaller(), toolName, args), approvalId: randomUUID() };
          {
            if (options.modernConfirmation.store.closing) {
              result = { content: [{ type: 'text', text: 'Call not sent: server is shutting down.' }], isError: true };
              return result;
            }
            if (run.approvals >= 9) {
              result = { content: [{ type: 'text', text: 'Call not sent: the limit of 9 inner approvals per execute was reached.' }], isError: true };
              return result;
            }
            if (!reservedRuns.has(run)) {
              const callerCount = [...reservedRuns].filter(item => item.callerId === run.callerId).length;
              const reason = reservedRuns.size >= 8 ? 'process limit of 8 paused runs' : callerCount >= 2 ? 'caller limit of 2 paused runs' : undefined;
              if (reason) { result = { content: [{ type: 'text', text: `Call not sent: ${reason} reached.` }], isError: true }; return result; }
              reservedRuns.add(run);
              runs(options.modernConfirmation.store).set(run.id, run);
            }
            run.paused = true;
            outcome = 'confirmation-required';
            try {
              const requestState = await options.modernConfirmation.store.mint(run.outerCaller, 'execute', run.outerArgs, { ...pending, runId: run.id, tokenScope: run.tokenScope });
              // The run stays paused: a write queued behind this call must not go out while it is undecided.
              if (expired?.aborted || run.controller.signal.aborted) {
                result = { content: [{ type: 'text', text: SCRIPT_ENDED }], isError: true };
                return result;
              }
              run.pause.pause();
              const pendingResult = inputRequired({ requestState, inputRequests: { confirm: inputRequired.elicit({
                message: `Confirm this Polarion action: ${actionSummary(toolName, args)}`,
                requestedSchema: { type: 'object', properties: { confirm: { type: 'boolean', title: 'Confirm action', description: 'Allow this Polarion tool call to proceed.' } }, required: ['confirm'] },
              }) } }) as unknown as CallToolResult;
              run.pending = pending;
              run.approvals += 1;
              const decision = new Promise<boolean>(resolve => { run.decision = resolve; });
              runs(options.modernConfirmation.store).set(run.id, run);
              run.timer = setTimeout(() => { disposeRun(run); }, options.modernConfirmation.store.pauseTimeoutMs);
              run.timer.unref();
              run.detach?.();
              run.publish(pendingResult);
              confirmation = await decision ? 'accepted' : 'declined';
            } catch {
              run.controller.abort();
              run.pause.resume();
              run.publish({ content: [{ type: 'text', text: `Call not sent: Confirmation capacity exhausted. ${sentWritesWarning(run)}` }], isError: true });
              confirmation = 'unavailable';
            }
          }
        } else if (options.modernElicitation === true && options.modernConfirmation && !options.modernConfirmation.inner) {
          const { state, responses, store } = options.modernConfirmation;
          if (!state) {
            outcome = 'confirmation-required';
            const owner = await confirmationCaller();
            let requestState: string;
            try { requestState = await store.mint(owner, toolName, args); }
            catch { return { content: [{ type: 'text', text: 'Confirmation capacity exhausted.' }], isError: true }; }
            return inputRequired({ requestState, inputRequests: { confirm: inputRequired.elicit({
              message: `Confirm this Polarion action: ${actionSummary(toolName, args)}`,
              requestedSchema: { type: 'object', properties: { confirm: { type: 'boolean', title: 'Confirm action', description: 'Allow this Polarion tool call to proceed.' } }, required: ['confirm'] },
            }) } }) as unknown as CallToolResult;
          }
          const response = inputResponse(responses, 'confirm');
          confirmation = response.kind !== 'elicit' || response.action === 'cancel' ? 'cancelled' : response.action === 'accept' && response.content?.confirm === true ? 'accepted' : 'declined';
        } else if (options.modernElicitation === false) confirmation = args.confirm === true ? 'accepted' : 'fallback';
        else if (options.modernElicitation === undefined) confirmation = await requestDestructiveConfirmation(options.server, toolName, args, promptSignal);
        if (expired?.aborted) {
          outcome = 'confirmation-required';
          result = { content: [{ type: 'text', text: SCRIPT_ENDED }], isError: true };
        } else if (confirmation !== 'accepted') {
          outcome = 'confirmation-required';
          const text = confirmation === 'unavailable' ? 'This destructive tool requires confirmation, which is not yet available for modern clients.' : confirmation === 'fallback'
            ? options.confirmationDeadline
              // Inner Code Mode call: confirm was stripped, so repeating the script cannot grant it and may repeat earlier writes.
              ? 'Call not sent: this destructive operation requires confirmation, and this client cannot approve it inside a script, even with confirm: true. Do not run the script again: writes it sent earlier may have been applied, so verify them first.'
              : 'This destructive tool requires confirmation; repeat the call with confirm: true; use dry_run: true first to preview.'
            : confirmation === 'declined' ? 'The destructive tool call was declined.' : 'The destructive tool call was cancelled.';
          result = { content: [{ type: 'text', text }], isError: true };
        } else {
          // Checks before the send (guards, pacing) take time, so the window is checked again at the send itself.
          let heldBack = false;
          if (expired) {
            const previous = beforeMutatingSend;
            beforeMutatingSend = () => { if (expired.aborted) { heldBack = true; throw new Error(SCRIPT_ENDED); } previous?.(); };
          }
          approvedRule = decision.rule;
          await execute();
          if (heldBack) outcome = 'confirmation-required';
        }
      } else {
        await execute();
      }
    }
  } catch (error) {
    result = { content: [{ type: 'text', text: error instanceof Error ? error.message : 'Tool call failed' }], isError: true };
    outcome = 'error';
  } finally {
    const run = matchingPendingRun(options.modernConfirmation?.store, options.modernConfirmation?.state, userScope);
    if (!resumed && run) await stopPendingRun(run, result);
    const durationMs = Math.max(0, Date.now() - started);
    const dryRunFlag = (() => { try { return normalizeDryRun(args.dry_run); } catch { return undefined; } })();
    const project = auditProjectId(args);
    let auditArgs = args;
    if (generated && args.requestBody !== undefined) {
      try {
        const multipart = generated.requestBodyContentType?.toLowerCase().startsWith('multipart/form-data');
        const body = multipart && typeof args.requestBody === 'string' ? JSON.parse(args.requestBody) : args.requestBody;
        const conversion = convertMarkdownRequestBody(body);
        if (conversion.converted) auditArgs = { ...args, requestBody: multipart && typeof args.requestBody === 'string' ? JSON.stringify(conversion.body) : conversion.body };
      } catch { /* Invalid input remains auditable without affecting the refusal. */ }
    }
    await options.extensions.auditSink.record({
      timestamp: new Date().toISOString(), correlationId,
      // An unknown name is recorded as unknown; the raw client-supplied string is not audit data.
      tool: virtual || generated || dependencyTools.has(toolName) ? toolName : 'unknown',
      argsHash: hashAuditValue(auditArgs),
      userIdHash: createHash('sha256').update(principal.id).digest('hex'),
      outcome, durationMs,
      ...(dryRunFlag !== undefined ? { dryRun: dryRunFlag } : {}),
      ...(project !== undefined ? { project } : {}),
      caller: userScope,
    });
    try { options.telemetry.onSpanEnd(span, { correlationId, tool: toolName, outcome, durationMs }); } catch { /* telemetry must not change the tool result */ }
    options.logger.toolCall?.({ correlationId, tool: toolName, outcome, durationMs, msg: outcome === 'success' ? 'Tool call completed' : 'Tool call ended', secrets: bearerToken ? [bearerToken] : [] });
  }
  if (result && 'inputRequests' in result) return result;
  if (options.markUntrusted && !result!.isError) {
    if (result!.structuredContent !== undefined) result!.structuredContent = annotatePolarionResult(result!.structuredContent, true) as Record<string, unknown>;
    result!.content = result!.content.map(item => item.type === 'text'
      ? { ...item, text: annotateToolText(item.text, options.markUntrusted) }
      : item);
  }
  // Upstream error bodies can echo user-authored content (titles, query fragments).
  if (options.markUntrusted && result!.isError && outcome === 'error' && generated) {
    result!.content = result!.content.map(item => item.type === 'text' ? { ...item, text: markUntrustedText(item.text) } : item);
  }
  // Virtual handlers and the marker annotation both run after the executor's
  // cap, so the cap is applied to the final text the client receives, errors included.
  const definition = virtual ?? generated;
  if (definition) {
    const maxChars = options.maxResponseChars ?? DEFAULT_MAX_RESPONSE_CHARS;
    result!.content = result!.content.map(item => item.type === 'text'
      ? { ...item, text: capToolResponseText(item.text, maxChars, definition) }
      : item);
  }
  return result!;
}

export interface PolarionServerOptions {
  verifyWrites?: boolean;
  writeLimits?: WriteLimits;
  maxResponseChars?: number;
  filter?: ToolFilter;
  extensions?: Partial<PolarionExtensions>;
  apiBaseUrl?: string;
  logger?: Pick<Console, 'debug' | 'info' | 'warn' | 'error'>;
  logFormat?: LogFormat;
  logLevel?: LogLevel;
  telemetry?: TelemetryHooks;
  /** Require policy confirmation before calls classified as destructive. Defaults off. */
  confirmDestructive?: boolean;
  /** Deployment call policy from `MCP_POLICY`; composes on the built-in hook and can only narrow it. */
  policy?: PolicyHook;
  /** Overrides Code Mode sandbox limits (timeoutMs, memoryBytes, maxHostCalls, ...); unset fields keep the defaults. */
  codeModeLimits?: Partial<SandboxLimits>;
  /** Calls per user per rolling minute; zero disables the limiter. */
  rateLimitTools?: number;
  /** Clock injection for deterministic sliding-window tests. */
  now?: () => number;
  /** Shared across HTTP sessions to enforce a deployment-wide per-user budget. */
  rateLimiter?: ToolCallRateLimiter;
  /** Shared across HTTP sessions; keys remain scoped by caller and deployment. */
  /** Wrap user-authored Polarion strings in untrusted-content markers. */
  markUntrusted?: boolean;
  /** Current transport; local file uploads are restricted to stdio. Defaults to HTTP-safe. */
  transport?: 'stdio' | 'http';
  protocolEra?: 'modern' | 'legacy';
  confirmationState?: ConfirmationState;
  /** Bundled plugin skills loaded once per process; unset serves no skills extension. */
  skills?: SkillCatalog;
}

/**
 * Builds the extension set for a server or tool caller. `options.policy`
 * (from `MCP_POLICY`) composes on top of the built-in or injected hook and can
 * only narrow its decision, never widen it.
 */
function resolveExtensions(apiBaseUrl: string, options: PolarionServerOptions): PolarionExtensions {
  const builtin = createDefaultExtensions(apiBaseUrl, options.confirmDestructive ?? false);
  const extensions = { ...builtin, ...options.extensions };
  if (options.policy) extensions.policyHook = composePolicyHook(options.extensions?.policyHook ?? builtin.policyHook, options.policy);
  return extensions;
}

/** True when any policy hook is configured, so Code Mode must be ready to confirm inner calls. */
function policyActive(options: PolarionServerOptions): boolean {
  return options.confirmDestructive === true || options.policy !== undefined || options.extensions?.policyHook !== undefined;
}

/**
 * Builds a caller that runs tools through the same pipeline as MCP tools/call
 * (auth, rate limit, policy, confirmation, audit, marking) for transports with
 * no MCP client, such as the Custom GPT REST routes. With no client to prompt,
 * a destructive call needs `confirm: true` in its arguments.
 */
export function createToolCaller(options: PolarionServerOptions & { tools: ReadonlyMap<string, import('./types.js').McpToolDefinition> }):
  (name: string, args: Record<string, unknown>, signal?: AbortSignal) => Promise<CallToolResult> {
  const logger: PipelineLogger = options.logger ?? createLogger({ format: options.logFormat, level: options.logLevel });
  const apiBaseUrl = options.apiBaseUrl ?? API_BASE_URL;
  const extensions = resolveExtensions(apiBaseUrl, options);
  const rateLimiter = options.rateLimiter ?? new ToolCallRateLimiter(options.rateLimitTools ?? 0, options.now);
  const noClient = { getClientCapabilities: () => undefined } as unknown as Server;
  return (name, args, signal) => callToolPipeline(name, args, {
    clientTools: options.tools, virtualTools: [], extensions,
    maxResponseChars: options.maxResponseChars ?? DEFAULT_MAX_RESPONSE_CHARS,
    logger, signal, rateLimiter, markUntrusted: options.markUntrusted ?? false,
    telemetry: options.telemetry ?? NOOP_TELEMETRY, transport: 'http', server: noClient, verifyWrites: options.verifyWrites ?? true, writeLimits: options.writeLimits,
    policyActive: policyActive(options),
  });
}

const catalogCache = new Map<string, {
  clientTools: Map<string, import('./types.js').McpToolDefinition>;
  guidanceNames: Set<string>;
  mode: 'full' | 'code';
  codeMode: { ops: readonly SdkOperation[]; config: CodeModeConfig; composites: readonly VirtualTool[] } | undefined;
  virtualTools: readonly VirtualTool[];
  listedTools: any[];
}>();

/**
 * Cache hints for the methods whose results come from the catalog fixed for the
 * process lifetime. 2026-07-28 clients may cache the lists for five minutes;
 * they stay private because they differ by caller (tool filter, X-MCP-Readonly
 * header, client capabilities). `resources/read` and `server/discover` get no
 * hint: they return live data, and the SDK marks results without a configured
 * hint as uncacheable (`ttlMs: 0`).
 */
const LIST_CACHE_HINTS: ServerOptions['cacheHints'] = {
  'tools/list': { ttlMs: 300_000, cacheScope: 'private' },
  'prompts/list': { ttlMs: 300_000, cacheScope: 'private' },
  'resources/list': { ttlMs: 300_000, cacheScope: 'private' },
  'resources/templates/list': { ttlMs: 300_000, cacheScope: 'private' },
};

export function createPolarionServer(options: PolarionServerOptions = {}): Server {
  const logger: PipelineLogger = options.logger ?? createLogger({ format: options.logFormat, level: options.logLevel });
  registerCompositeTools();
  const rawTimeout = process.env.MCP_CODE_TIMEOUT_MS;
  const timeout = rawTimeout && /^\d+$/.test(rawTimeout) ? Number(rawTimeout) : 0;
  const limits = { ...(timeout > 0 && timeout <= 600_000 ? { timeoutMs: timeout } : {}), ...options.codeModeLimits };
  const catalogKey = JSON.stringify({ registry: virtualToolRevision(), mode: process.env.MCP_MODE, readOnly: process.env.MCP_READ_ONLY, tools: process.env.MCP_TOOLS, filterReadOnly: options.filter?.readOnly, filterAllow: options.filter?.allow ? [...options.filter.allow].sort() : null, limits });
  let catalog = catalogCache.get(catalogKey);
  if (!catalog) {
    const deploymentFilter = parseToolFilter(process.env);
    const filter: ToolFilter = {
      readOnly: deploymentFilter.readOnly || options.filter?.readOnly,
      allow: deploymentFilter.allow,
    };
    const clientTools = filterTools(enabledTools, options.filter ?? {});
    // `auto` and `discover` were removed; configurationWarnings tells the operator, the server behaves as `code`.
    const requestedMode = process.env.MCP_MODE?.trim() || 'code';
    if (!['code', 'full', 'auto', 'discover'].includes(requestedMode)) throw new Error('MCP_MODE must be code or full');
    const composites = listVirtualTools(filter).filter(tool => !options.filter?.allow || options.filter.allow.has(tool.name) || (options.filter.allow.has('all-reads') && tool.annotations?.readOnlyHint === true));
    const guidanceNames = new Set([...clientTools.keys(), ...composites.map(tool => tool.name)]);
    const mode = requestedMode === 'full' ? 'full' : 'code';
    const codeConfig: CodeModeConfig = {
      writes: [...clientTools.values()].some(tool => tool.annotations?.readOnlyHint !== true) || composites.some(tool => tool.annotations?.readOnlyHint !== true),
      maxWriteCalls: 20,
      limits,
    };
    const codeOps = mode === 'code'
      ? buildSdk(clientTools, composites, codeConfig, name => toolsetsForDefinition(clientTools.get(name)!)[0] ?? 'other', def => sanitizeInputSchema(withExpectedUpdatedProperty({ ...def, inputSchema: withVerifyProperty(def as never) } as never)))
      : [];
    const codeMode = mode === 'code' ? { ops: codeOps, config: codeConfig, composites: composites.filter(tool => codeOps.some(op => op.name === tool.name)) } : undefined;
    const virtualTools = mode === 'code' ? codeModeTools(codeOps, codeConfig) : composites;
    const allNames = new Set(clientTools.keys());
    for (const tool of virtualTools) {
      if (allNames.has(tool.name)) throw new Error(`Virtual tool conflicts with generated tool: ${tool.name}`);
      allNames.add(tool.name);
    }
    const listedTools = mode === 'code' ? virtualTools.map(def => ({ name: def.name, title: def.title, description: def.description, inputSchema: sanitizeInputSchema(def.inputSchema), annotations: def.annotations })) : [
      ...toolsForClient(clientTools),
      ...virtualTools.map(def => ({
      name: def.name,
      title: def.title,
      description: def.description,
      inputSchema: sanitizeInputSchema(def.inputSchema),
      ...(def.annotations ? { annotations: def.annotations } : {}),
    })),
  ].sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    catalog = { clientTools, guidanceNames, mode, codeMode, virtualTools, listedTools };
    if (catalogCache.size >= 32) catalogCache.delete(catalogCache.keys().next().value!);
    catalogCache.set(catalogKey, catalog);
  }
  const { clientTools, guidanceNames, mode, codeMode, virtualTools, listedTools } = catalog;
  const apiBaseUrl = options.apiBaseUrl ?? API_BASE_URL;
  const extensions = resolveExtensions(apiBaseUrl, options);
  const rateLimiter = options.rateLimiter ?? new ToolCallRateLimiter(options.rateLimitTools ?? 0, options.now);
  const confirmationState = options.confirmationState ?? new ConfirmationState();
  const activePolicy = policyActive(options);
  /**
   * The high-level {@link McpServer} hosts the Skills over MCP extension: the
   * catalog's `attach` registers the skills methods and the `skill://` resource
   * template, and `registerResource` shares the same resource registry. The
   * returned low-level server (`mcp.server`) keeps this factory's signature.
   */
  const mcp = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    {
      requestState: { verify: (state, context) => confirmationState.verify(state, context) },
      supportedProtocolVersions: [...(options.protocolEra === 'modern' ? ['2026-07-28'] : []), '2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05', '2024-10-07'],
      instructions: mode === 'code' ? `${pruneDisabledTools(CODE_MODE_INSTRUCTIONS, guidanceNames)}\n\n${serverInstructions(guidanceNames)}` : serverInstructions(guidanceNames),
      cacheHints: LIST_CACHE_HINTS,
    },
  );

  // One skills extension per server; must run before connecting and before the
  // resource handlers below, which share McpServer's resource registry.
  if (options.skills) options.skills.attach(mcp);

  /**
   * Resources: SDK docs, OpenAPI specs, cached configs. Reading goes through
   * {@link readPolarionResource}, exactly like the former raw handler.
   */
  for (const resource of listPolarionResources(guidanceNames)) {
    mcp.registerResource(resource.name, resource.uri, { description: resource.description, mimeType: resource.mimeType }, async uri => await readPolarionResource(uri.href, guidanceNames));
  }

  /**
   * Resource templates: `polarion://project/...` reads still go through the
   * tool-call pipeline (policy, rate limit, untrusted marking) via
   * {@link readProjectResource}.
   */
  const readProject = (uri: URL) => readProjectResource(uri.href, { clientTools, virtualTools, extensions, maxResponseChars: options.maxResponseChars ?? DEFAULT_MAX_RESPONSE_CHARS, logger, rateLimiter, markUntrusted: options.markUntrusted ?? false, telemetry: options.telemetry ?? NOOP_TELEMETRY, transport: options.transport ?? 'http', server: mcp.server });
  if (clientTools.has('getWorkItem')) mcp.registerResource('Polarion Work Item', new ResourceTemplate(new PathTemplate('polarion://project/{projectId}/workitem/{workItemId}'), { list: undefined }), { mimeType: 'text/markdown' }, async uri => await readProject(uri));
  if (clientTools.has('getDocument')) mcp.registerResource('Polarion Document', new ResourceTemplate(new PathTemplate('polarion://project/{projectId}/document/{spaceId}/{documentName}'), { list: undefined }), { mimeType: 'text/markdown' }, async uri => await readProject(uri));
  if (clientTools.has('getProject')) mcp.registerResource('Polarion project', new ResourceTemplate(new PathTemplate('polarion://project/{projectId}'), { list: undefined }), { mimeType: 'text/markdown' }, async uri => await readProject(uri));

  const server = mcp.server;

  /**
   * The Polarion server advertises bare capabilities: `tools`, `resources` and
   * `prompts` with no flags, plus the skills extension when a catalog was
   * attached. McpServer only ever adds capability bits — every
   * `registerResource` advertises `resources.listChanged` and no public API
   * removes it — so normalize the advertised set before connecting.
   * `getCapabilities` returns the live capability object.
   */
  const advertised = server.getCapabilities();
  advertised.tools = {};      // API operations (GET, POST, PATCH, DELETE endpoints)
  advertised.resources = {};  // Documentation, configuration files and skills
  advertised.prompts = {};    // Pre-configured task templates


  /**
   * Handler: List Available Tools.
   *
   * Sanitizes each tool's input schema so property names are MCP-safe; the
   * executor maps the sanitized names back to the originals.
   */
  server.setRequestHandler('tools/list', async () => ({ tools: listedTools as any[] }));

  /**
   * Handler: Execute a Tool (API Call).
   *
   * Looks up the requested tool and delegates execution (validation, auth, HTTP
   * call, response formatting) to {@link executeApiTool}.
   */
  server.setRequestHandler('tools/call', (request, extra) => {
    const requestHeader = extra.http?.req?.headers.get('x-request-id');
    const progressToken = extra.mcpReq._meta?.progressToken;
    const capabilities = (extra.mcpReq.envelope as Record<string, { elicitation?: { form?: unknown; url?: unknown } }> | undefined)?.['io.modelcontextprotocol/clientCapabilities'];
    const elicitation = capabilities?.elicitation;
    const modernElicitation = options.protocolEra === 'modern' ? Boolean(elicitation && (elicitation.form || !elicitation.url)) : undefined;
    return callToolPipeline(
      request.params.name,
      (request.params.arguments ?? {}) as Record<string, unknown>,
      {
        clientTools, virtualTools, codeMode, extensions, catalogKey,
        maxResponseChars: options.maxResponseChars ?? DEFAULT_MAX_RESPONSE_CHARS,
        logger, signal: extra.mcpReq.signal, rateLimiter, markUntrusted: options.markUntrusted ?? false,
        telemetry: options.telemetry ?? NOOP_TELEMETRY,
        transport: options.transport ?? 'http',
        verifyWrites: options.verifyWrites,
        writeLimits: options.writeLimits,
        policyActive: activePolicy,
        correlationId: correlationIdFrom(typeof requestHeader === 'string' ? requestHeader : undefined), server,
        modernElicitation,
        modernConfirmation: options.protocolEra === 'modern' ? { store: confirmationState, state: extra.mcpReq.requestState<VerifiedConfirmation>(), responses: extra.mcpReq.inputResponses } : undefined,
        reportProgress: progressToken === undefined ? undefined : async progress => {
          await extra.mcpReq.notify({
            method: 'notifications/progress',
            params: { progressToken, ...progress },
          });
        },
      },
    );
  });

  /**
   * Handler: List Available Prompt templates.
   */
  server.setRequestHandler('prompts/list', async () => {
    return { prompts: getPolarionPrompts(guidanceNames) };
  });

  /**
   * Handler: Get a Specific Prompt template, customized with the given arguments.
   */
  server.setRequestHandler('prompts/get', async (request) => {
    const { name, arguments: args } = request.params;
    return getPolarionPrompt(name, args, guidanceNames);
  });

  return server;
}

const MAX_DYNAMIC_RESOURCE_CHARS = 100_000;

/** The SDK's `{name}` stops at a comma, but Polarion IDs and document names may contain one: match anything up to the next slash. */
class PathTemplate extends UriTemplate {
  override match(uri: string): Record<string, string> | null {
    const literals = this.toString().split(/\{\w+\}/).map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    // The handlers parse the URI themselves, so no variables are needed.
    return new RegExp(`^${literals.join('[^/]+')}$`).test(uri) ? {} : null;
  }
}
async function readProjectResource(uri: string, pipelineOptions: ToolCallPipelineOptions) {
  let match = /^polarion:\/\/project\/([^/]+)\/workitem\/([^/]+)$/.exec(uri);
  let name: string; let args: Record<string, unknown>;
  if (match) { name = 'getWorkItem'; args = { projectId: decodePolarionIdentifier(match[1]), workItemId: decodePolarionIdentifier(match[2], true) }; }
  else if ((match = /^polarion:\/\/project\/([^/]+)\/document\/([^/]+)\/([^/]+)$/.exec(uri))) { name = 'getDocument'; args = { projectId: decodePolarionIdentifier(match[1]), spaceId: decodePolarionIdentifier(match[2]), documentName: decodePolarionIdentifier(match[3]) }; }
  else if ((match = /^polarion:\/\/project\/([^/]+)$/.exec(uri))) { name = 'getProject'; args = { projectId: decodePolarionIdentifier(match[1]) }; }
  else throw new Error(`Invalid Polarion resource URI: ${uri}`);
  const result = await callToolPipeline(name, args, pipelineOptions);
  if (result.isError) throw new Error(result.content.map(item => item.type === 'text' ? item.text : '').join('\n'));
  let data: unknown = result.structuredContent;
  if (!data) { const text = result.content.find(item => item.type === 'text'); if (text?.type === 'text') { try { data = JSON.parse(text.text); } catch { data = text.text; } } }
  const rendered = renderRichTextFieldsAsMarkdown(data);
  let text = `# ${name}\n\n${JSON.stringify(rendered, null, 2)}`;
  if (text.length > MAX_DYNAMIC_RESOURCE_CHARS) text = `${text.slice(0, MAX_DYNAMIC_RESOURCE_CHARS)}\n\n[Truncated]`;
  return { contents: [{ uri, mimeType: 'text/markdown', text }] };
}
