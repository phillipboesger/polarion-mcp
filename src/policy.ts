/**
 * Deployment call policy (`MCP_POLICY`): per-tool and per-project rules that
 * allow, require confirmation, force read-only, or block tool calls.
 *
 * The policy runs through the existing {@link PolicyHook} seam and can only
 * narrow what the server already allows: `MCP_READ_ONLY`, `MCP_TOOLS` and the
 * `X-MCP-Readonly` header decide which tools exist before the policy sees a
 * call, so no policy rule can re-enable a filtered operation. The composed
 * hook below also never relaxes a confirmation or denial from the built-in
 * hook.
 */

import { readFileSync } from 'node:fs';

import type { PolicyDecision, PolicyHook } from './extensions.js';
import { deriveProjectId } from './extensions.js';
import { normalizeDryRun } from './utils.js';

export type PolicyAction = 'allow' | 'requireConfirmation' | 'readOnly' | 'block';

export interface PolicyRule {
  /** Glob for the tool name; unset or empty matches every tool. */
  tool?: string;
  /** Glob for the Polarion project id derived from the arguments; unset or empty matches every project. */
  project?: string;
  /** What happens to matching calls. */
  action: PolicyAction;
  /** Text returned with a denial; defaults to a description of the rule. */
  reason?: string;
}

/** Parsed `MCP_POLICY`: the rules in order; the first match wins, and no match allows. */
export interface PolicyFile {
  rules: PolicyRule[];
}

const ACTIONS: readonly PolicyAction[] = ['allow', 'requireConfirmation', 'readOnly', 'block'];

function parseJson(text: string, origin: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    throw new Error(`MCP_POLICY ${origin} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
}

function parseRule(entry: unknown, index: number): PolicyRule {
  if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) throw new Error(`MCP_POLICY rule ${index}: each rule must be an object`);
  const source = entry as Record<string, unknown>;
  if (!ACTIONS.includes(source.action as PolicyAction)) throw new Error(`MCP_POLICY rule ${index}: action must be one of ${ACTIONS.join(', ')}`);
  const strings = ['tool', 'project', 'reason'] as const;
  for (const name of strings) {
    if (source[name] !== undefined && typeof source[name] !== 'string') throw new Error(`MCP_POLICY rule ${index}: ${name} must be a string`);
  }
  const tool = source.tool as string | undefined;
  const project = source.project as string | undefined;
  const reason = source.reason as string | undefined;
  return {
    ...(tool ? { tool } : {}),
    ...(project ? { project } : {}),
    action: source.action as PolicyAction,
    ...(reason ? { reason } : {}),
  };
}

/**
 * Parses the `MCP_POLICY` value in a startup function: a path to a JSON file or
 * inline JSON (the text starting with `{` or `[`). Unset or empty means no
 * restriction. Any invalid input throws with a message that names the variable,
 * so the entry point fails startup with a clear error.
 */
export function parsePolicy(value: string | undefined): PolicyFile {
  const text = value?.trim();
  if (!text) return { rules: [] };
  const parsed = text.startsWith('{') || text.startsWith('[') ? parseJson(text, 'value') : parseJson(readFileSync(text, 'utf8'), `file ${text}`);
  const rules = Array.isArray(parsed) ? parsed : (parsed as { rules?: unknown } | null)?.rules;
  if (!Array.isArray(rules)) throw new Error('MCP_POLICY must be an array of rules or an object with a rules array');
  return { rules: rules.map((rule, index) => parseRule(rule, index)) };
}

/**
 * Compiles a tool or project glob to a case-insensitive full match: `*` matches
 * any characters (including none and `.`), `?` matches exactly one. Anchored,
 * so `delete*` matches `deleteWorkItems` but not `patchDeleteWorkItems`.
 */
export function globToRegExp(pattern: string): RegExp {
  const source = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[\\s\\S]*').replace(/\?/g, '[\\s\\S]');
  return new RegExp(`^${source}$`, 'i');
}

function describeRule(rule: PolicyRule): string {
  const parts = [...(rule.tool ? [`tools '${rule.tool}'`] : []), ...(rule.project ? [`project '${rule.project}'`] : [])];
  return parts.length ? parts.join(', ') : 'every call';
}

function isDryRunPreview(args: Record<string, unknown>): boolean {
  try {
    return normalizeDryRun(args.dry_run) === true;
  } catch {
    return false;
  }
}

/** Builds the hook for a parsed policy. */
export function createPolicyHook(policy: PolicyFile): PolicyHook {
  const compiled = policy.rules.map(rule => ({
    rule,
    ...(rule.tool ? { tool: globToRegExp(rule.tool) } : {}),
    ...(rule.project ? { project: globToRegExp(rule.project) } : {}),
  }));
  return {
    beforeCall(input) {
      // A project rule only applies when the project is derivable from the
      // arguments; a rule without a project matches every project.
      const project = deriveProjectId(input.args);
      const match = compiled.find(entry =>
        (entry.tool?.test(input.tool) ?? true) && (entry.project ? project !== undefined && entry.project.test(project) : true));
      if (!match) return { action: 'allow' };
      switch (match.rule.action) {
        case 'requireConfirmation':
          return { action: 'requireConfirmation' };
        case 'block':
          return { action: 'deny', reason: match.rule.reason ?? `Blocked by MCP_POLICY: ${describeRule(match.rule)}` };
        case 'readOnly':
          if (input.readOnly || isDryRunPreview(input.args)) return { action: 'allow' };
          return { action: 'deny', reason: match.rule.reason ?? `Blocked by MCP_POLICY (read-only): ${describeRule(match.rule)}` };
        default:
          return { action: 'allow' };
      }
    },
  };
}

/**
 * Combines the built-in hook (destructive confirmation) with the policy hook.
 * The policy decides first and can only add restrictions: its `allow` still
 * runs the built-in hook, so a built-in requirement or denial always stands.
 */
export function composePolicyHook(builtin: PolicyHook, policy: PolicyHook): PolicyHook {
  return {
    async beforeCall(input): Promise<PolicyDecision> {
      const decision = await policy.beforeCall(input);
      if (decision.action === 'deny') return decision;
      if (decision.action === 'requireConfirmation') {
        const builtinDecision = await builtin.beforeCall(input);
        return builtinDecision.action === 'deny' ? builtinDecision : { action: 'requireConfirmation' };
      }
      return builtin.beforeCall(input);
    },
  };
}
