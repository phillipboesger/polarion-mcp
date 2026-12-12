import { createHash } from 'node:crypto';

export interface Principal {
  id: string;
  [key: string]: unknown;
}

export type PolicyDecision = { action: 'allow' } | { action: 'deny'; reason: string } | { action: 'requireConfirmation' };

export interface PolicyHook {
  beforeCall(input: { tool: string; args: Record<string, unknown>; user: Principal; readOnly: boolean; destructive: boolean }): Promise<PolicyDecision> | PolicyDecision;
}

export interface AuditEvent {
  timestamp: string;
  correlationId: string;
  tool: string;
  argsHash: string;
  userIdHash: string;
  outcome: 'success' | 'error' | 'denied' | 'confirmation-required';
  durationMs: number;
  /** True when the call carried a truthy `dry_run`; undefined when the flag was unset or malformed. */
  dryRun?: boolean;
  /** Polarion project id derived from the arguments, when one of the common keys carries it. */
  project?: string;
  /** Stable, non-reversible caller id derived from the token; the token itself is never recorded. */
  caller?: string;
}

export interface AuditSink {
  record(event: AuditEvent): Promise<void> | void;
}

export interface AuthProvider {
  validateRequest(input: { bearerToken?: string; userScope?: string }): Promise<Principal> | Principal;
}

export interface InstanceResolver {
  resolve(principal: Principal): Promise<{ apiBaseUrl: string }> | { apiBaseUrl: string };
}

export interface PolarionExtensions {
  policyHook: PolicyHook;
  auditSink: AuditSink;
  authProvider: AuthProvider;
  instanceResolver: InstanceResolver;
}

export function createDefaultExtensions(apiBaseUrl: string, confirmDestructive = false): PolarionExtensions {
  return {
    policyHook: { beforeCall: ({ destructive }) => confirmDestructive && destructive ? { action: 'requireConfirmation' } : { action: 'allow' } },
    auditSink: { record: () => undefined },
    authProvider: { validateRequest: ({ userScope }) => ({ id: userScope ?? 'anonymous' }) },
    instanceResolver: { resolve: () => ({ apiBaseUrl }) },
  };
}

export function hashAuditValue(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value) ?? 'undefined').digest('hex');
}

const PROJECT_ARG_KEYS = ['project', 'projectId', 'project_id'] as const;

/**
 * Derives the Polarion project id from tool arguments when one of the common
 * argument keys carries it as a string or number. Returns undefined otherwise;
 * the value is audit and policy metadata, never a request or response body.
 */
export function deriveProjectId(args: Record<string, unknown>): string | undefined {
  for (const key of PROJECT_ARG_KEYS) {
    const value = args[key];
    if (typeof value === 'string' || typeof value === 'number') {
      const text = String(value).trim();
      if (text.length > 0 && text.length <= 200) return text;
    }
  }
  return undefined;
}
