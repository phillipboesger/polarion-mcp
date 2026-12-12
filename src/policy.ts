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
import { deriveTouchedProjects } from './extensions.js';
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
const RULE_KEYS: readonly string[] = ['tool', 'project', 'action', 'reason'];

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
  for (const key of Object.keys(source)) {
    if (!RULE_KEYS.includes(key)) throw new Error(`MCP_POLICY rule ${index}: unknown key '${key}' (allowed keys: ${RULE_KEYS.join(', ')})`);
  }
  if (!ACTIONS.includes(source.action as PolicyAction)) throw new Error(`MCP_POLICY rule ${index}: action must be one of ${ACTIONS.join(', ')}`);
  const strings = ['tool', 'project', 'reason'] as const;
  for (const name of strings) {
    if (source[name] !== undefined && typeof source[name] !== 'string') throw new Error(`MCP_POLICY rule ${index}: ${name} must be a string`);
  }
  const tool = source.tool as string | undefined;
  const project = source.project as string | undefined;
  const reason = source.reason as string | undefined;
  // Empty strings would silently mean every tool or project; reject them so the policy says what it does.
  if (tool !== undefined && tool.trim() === '') throw new Error(`MCP_POLICY rule ${index}: tool must not be an empty string`);
  if (project !== undefined && project.trim() === '') throw new Error(`MCP_POLICY rule ${index}: project must not be an empty string`);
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
  let rules: unknown;
  if (Array.isArray(parsed)) rules = parsed;
  else {
    if (typeof parsed !== 'object' || parsed === null) throw new Error('MCP_POLICY must be an array of rules or an object with a rules array');
    for (const key of Object.keys(parsed)) {
      if (key !== 'rules') throw new Error(`MCP_POLICY: unknown top-level key '${key}' (only 'rules' is allowed)`);
    }
    rules = (parsed as { rules?: unknown }).rules;
  }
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

function isDryRunPreview(input: { args: Record<string, unknown>; dryRunCapable?: boolean }): boolean {
  // Only a tool that supports dry_run can preview a write; on any other tool the flag is inert text.
  if (input.dryRunCapable !== true) return false;
  try {
    return normalizeDryRun(input.args.dry_run) === true;
  } catch {
    return false;
  }
}

/** The two Code Mode tools; their inner calls run the policy individually, so the outer wrapper is exempt from catch-all and project rules. */
const CODE_MODE_WRAPPERS = new Set(['search', 'execute']);

/** Builds the hook for a parsed policy. */
export function createPolicyHook(policy: PolicyFile): PolicyHook {
  const compiled = policy.rules.map(rule => ({
    rule,
    ...(rule.tool ? { tool: globToRegExp(rule.tool) } : {}),
    ...(rule.project ? { project: globToRegExp(rule.project) } : {}),
  }));
  return {
    beforeCall(input) {
      const projects = input.readOnly && (input.tool === 'getAllWorkItems' || input.tool === 'getProjects')
        ? [] : deriveTouchedProjects(input.args, input.tool);
      const wrapper = CODE_MODE_WRAPPERS.has(input.tool);
      const candidates = compiled.filter(entry => entry.tool?.test(input.tool) ?? true);
      const projectRules = candidates.filter(entry => entry.rule.project !== undefined);
      if (!wrapper && projects.length === 0 && projectRules.length > 0) {
        if (!input.readOnly || projectRules.some(entry => entry.rule.action === 'block')) {
          return { action: 'deny', reason: 'Blocked by MCP_POLICY: the call is not scoped to a derivable project.' };
        }
      }
      const matches = (projects.length && !wrapper ? projects : [undefined]).map(project => candidates.find(entry =>
        (wrapper ? entry.rule.tool === input.tool && entry.rule.project === undefined : true)
        && (entry.project ? project !== undefined && entry.project.test(project) : true)));
      const rank = { allow: 0, requireConfirmation: 1, readOnly: 2, block: 3 } as const;
      const effectiveRank = (entry: NonNullable<typeof matches[number]>): number =>
        entry.rule.action === 'readOnly' && (input.readOnly || isDryRunPreview(input)) ? 0 : rank[entry.rule.action];
      const match = matches.reduce<typeof matches[number]>((best, entry) =>
        entry && (!best || effectiveRank(entry) > effectiveRank(best)) ? entry : best, undefined);
      if (match) {
        switch (match.rule.action) {
          case 'requireConfirmation': return { action: 'requireConfirmation' };
          case 'block': return { action: 'deny', reason: match.rule.reason ?? `Blocked by MCP_POLICY: ${describeRule(match.rule)}` };
          case 'readOnly':
            if (input.readOnly || isDryRunPreview(input)) return { action: 'allow' };
            return { action: 'deny', reason: match.rule.reason ?? `Blocked by MCP_POLICY (read-only): ${describeRule(match.rule)}` };
          default: return { action: 'allow' };
        }
      }
      return { action: 'allow' };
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
