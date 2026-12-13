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
const resourceProjects: Record<string, number[]> = {
  workitems: [0], linkedworkitems: [0, 3], testrecords: [0, 2],
  documents: [0], plans: [0], users: [], enumerations: [], projects: [0],
};
const bodyKeys = new Set(['data', 'type', 'id', 'attributes', 'relationships', 'links', 'meta', 'revision']);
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
  if (method === 'get' || config.data === undefined) return;
  if (['executeJob', 'generateCompletion', 'setLicense'].includes(context.tool)) return deny('unsupported operation');
  const body = config.data as unknown;
  const plain = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === 'object' && !Array.isArray(value) && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
  if (!plain(body) || !Object.hasOwn(body, 'data')) return deny('unsupported request body');
  const urlProject = segments[0] === 'projects' ? decodeURIComponent(segments[1]) : undefined;
  const authorize = (project: string, write: boolean): void => {
    if (!project || /[\\/?#%]/.test(project) || project === '.' || project === '..') return deny('unsafe body project');
    const rule = projectRules!.find(entry => entry.project.test(project) && (!entry.tool || entry.tool.test(context.tool)));
    if (!rule || rule.action === 'block' || (write && rule.action === 'readOnly' && !(preflight && context.dryRun))) return deny('body project is not permitted');
  };
  const visit = (value: unknown, attributes: boolean, relationship: string | undefined, topData: boolean): void => {
    if (Array.isArray(value)) { for (const item of value) visit(item, attributes, relationship, topData); return; }
    if (value === null || typeof value !== 'object') return;
    if (!plain(value)) return deny('unsupported request body');
    if (attributes) {
      if (typeof value.type === 'string' && typeof value.id === 'string') return deny('resource reference in attributes');
      for (const [key, child] of Object.entries(value)) {
        if (/project|query|path|source|target/i.test(key)) return deny('unsupported attribute');
        visit(child, true, relationship, false);
      }
      return;
    }
    if (Object.hasOwn(value, 'type')) {
      if (typeof value.type !== 'string' || !Object.hasOwn(resourceProjects, value.type)) return deny('unsupported resource type');
      if (Object.hasOwn(value, 'id')) {
        if (typeof value.id !== 'string' || !value.id) return deny('invalid resource id');
        const parts = value.id.split('/');
        const indexes = resourceProjects[value.type];
        if (value.type === 'projects' && parts.length !== 1) return deny('invalid resource id');
        if (indexes.length && parts.length === 1 && value.type !== 'projects') {
          if (!urlProject) return deny('missing URL project');
          authorize(urlProject, topData || (!!relationship && /target|destination/i.test(relationship) && relationship !== 'sourceDocument'));
        } else {
          for (const index of indexes) {
            if (index >= parts.length || parts.some(part => !part)) return deny('invalid resource id');
            authorize(parts[index], topData || (!!relationship && /target|destination/i.test(relationship) && relationship !== 'sourceDocument'));
          }
        }
      }
    } else if (Object.hasOwn(value, 'id')) return deny('resource id without type');
    for (const [key, child] of Object.entries(value)) {
      if (!bodyKeys.has(key)) return deny('unsupported request body key');
      if (key === 'relationships') {
        if (!plain(child)) return deny('invalid relationships');
        for (const [name, rel] of Object.entries(child)) visit(rel, false, name, false);
      } else if (key === 'attributes') visit(child, true, relationship, false);
      else if (key !== 'type' && key !== 'id') visit(child, false, relationship, value === body && key === 'data');
    }
  };
  visit(body, false, undefined, false);
}
