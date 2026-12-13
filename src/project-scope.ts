/** Fail-closed project authorization for the request actually sent to Polarion. */
import type { AxiosRequestConfig } from 'axios';
import { globToRegExp, type PolicyFile } from './policy.js';
import { toolDefinitionMap } from './tools.js';

export interface EgressContext {
  tool: string;
  apiBaseUrl: string;
  body: unknown;
  dryRun: boolean;
}

let projectRules: { project: RegExp; tool?: RegExp; action: string; reason?: string }[] | undefined;

export function setProjectPolicy(policy: PolicyFile | undefined): void {
  const rules = policy?.rules.filter(rule => rule.project !== undefined) ?? [];
  projectRules = rules.length ? rules.map(rule => ({
    project: globToRegExp(rule.project!, true),
    ...(rule.tool ? { tool: globToRegExp(rule.tool) } : {}),
    action: rule.action,
    reason: rule.reason,
  })) : undefined;
}

export function projectPolicyInstalled(): boolean { return projectRules !== undefined; }

const projectParams = new Set(['projectId', 'testCaseProjectId', 'targetProjectId']);
const templates = [...toolDefinitionMap.values()].map(def => def.pathTemplate.split('/').slice(1));
const globalReads = /^\/(?:metadata|user|users(?:\/.*)?|enumerations(?:\/.*)?|customfields(?:\/.*)?|actions\/getFieldsMetadata|roles|usergroups|projecttemplates)$/;

export function checkProjectEgress(config: AxiosRequestConfig, context?: EgressContext, preflight = false): void {
  if (!projectRules) return;
  const deny = (detail: string): never => { throw new Error(`Blocked by MCP_POLICY project scope: ${detail}`); };
  if (!context) return deny('missing egress context');
  const raw = config.url;
  if (typeof raw !== 'string' || /[\\?#]/.test(raw) || /%(?:25|2f|5c|3f|23|2e)/i.test(raw)) return deny('unsafe URL');
  let base: URL;
  let url: URL;
  try { base = new URL(context.apiBaseUrl); url = new URL(raw); } catch { return deny('invalid URL'); }
  if (base.search || base.hash || base.username || base.password || url.origin !== base.origin || !raw.startsWith(context.apiBaseUrl + '/') || url.pathname !== raw.slice(url.origin.length) || !url.pathname.startsWith(base.pathname.replace(/\/$/, '') + '/')) return deny('URL outside API base');
  const path = url.pathname.slice(base.pathname.replace(/\/$/, '').length);
  if (path.includes('//')) return deny('empty path segment');
  const segments = path.split('/').slice(1);
  if (segments.some(s => s === '.' || s === '..')) return deny('unsafe path');
  const matches = templates.filter(parts => parts.length === segments.length && parts.every((part, i) => /^\{[^}]+\}$/.test(part) || part === segments[i]));
  if (!matches.length) return deny('unknown route');
  const projects = new Set<string>();
  for (const parts of matches) {
    for (let i = 0; i < parts.length; i++) {
      const name = /^\{([^}]+)\}$/.exec(parts[i])?.[1];
      if (name && projectParams.has(name)) {
        try {
          const decoded = decodeURIComponent(segments[i]);
          if (!decoded || /[\\/?#%]/.test(decoded) || decoded === '.' || decoded === '..') return deny('unsafe project');
          projects.add(decoded);
        } catch { return deny('invalid path encoding'); }
      }
    }
  }
  const method = String(config.method ?? 'get').toLowerCase();
  if (!projects.size) {
    if (method !== 'get' || !globalReads.test(path)) return deny('global route is not permitted');
    return;
  }
  for (const project of projects) {
    const rule = projectRules.find(entry => entry.project.test(project) && (!entry.tool || entry.tool.test(context.tool)));
    if (!rule || rule.action === 'block' || (rule.action === 'readOnly' && method !== 'get' && !(preflight && context.dryRun))) return deny(rule?.reason ?? `project '${project}' is not permitted for ${context.tool}`);
  }
  if (!preflight && method !== 'get' && config.data !== undefined) return deny('request bodies are not yet supported');
  if (preflight && !context.dryRun && method !== 'get' && config.data !== undefined) return deny('request bodies are not yet supported');
}
