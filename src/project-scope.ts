/** Fail-closed project authorization for the request actually sent to Polarion. */
import type { AxiosRequestConfig } from 'axios';
import { globToRegExp, type PolicyFile } from './policy.js';
import { toolDefinitionMap } from './tools.js';
import { parseMultipart } from './multipart.js';
import { allowedAttributes, bodyFields, multipartParts, parameterFields, readOnlyRelationships, refusedTools, requiredEntryFields, resourceProjects, type BodyFieldKind } from './project-scope-fields.js';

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
const bodyKeys = new Set(['data', 'type', 'id', 'attributes', 'relationships', 'links', 'meta', 'revision']);
const globalReads = /^\/(?:metadata|user|users(?:\/.*)?|enumerations(?:\/.*)?|customfields(?:\/.*)?|actions\/getFieldsMetadata|roles|usergroups|projecttemplates)$/;

export function checkProjectEgress(config: AxiosRequestConfig, context?: EgressContext, preflight = false): void {
  if (!projectRules) return;
  const deny = (detail: string): never => { throw new Error(`Blocked by MCP_POLICY project scope: ${detail}`); };
  if (!context) return deny('missing egress context');
  const rejectSql = (value: unknown): void => {
    if (value instanceof URLSearchParams) {
      for (const [key, child] of value) if (key === 'query' && /\bsql\s*:/i.test(child)) return deny('SQL query is not permitted');
    } else if (Array.isArray(value)) {
      value.forEach(rejectSql);
    } else if (value && typeof value === 'object' && !Buffer.isBuffer(value)) {
      for (const [key, child] of Object.entries(value)) {
        if (key === 'query' && (Array.isArray(child) ? child : [child]).some(item => typeof item === 'string' && /\bsql\s*:/i.test(item))) return deny('SQL query is not permitted');
        rejectSql(child);
      }
    }
  };
  rejectSql(config.params);
  rejectSql(config.data);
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
  if (method !== 'get' && refusedTools.has(context.tool)) return deny('unsupported operation');
  // The one global write whose projects are all named in the body.
  const bodyScoped = context.tool === 'branchDocuments' && method === 'post' && path === '/all/documents/actions/branch' && config.data !== undefined;
  if (!projects.size && !bodyScoped) {
    if (method !== 'get' || !globalReads.test(path)) return deny('global route is not permitted');
    return;
  }
  for (const project of projects) {
    const rule = projectRules.find(entry => entry.project.test(project) && (!entry.tool || entry.tool.test(context.tool)));
    if (!rule || rule.action === 'block' || (rule.action === 'readOnly' && method !== 'get' && !(preflight && context.dryRun))) return deny(rule?.reason ?? `project '${project}' is not permitted for ${context.tool}`);
  }
  if (method === 'get' || config.data === undefined) return;
  const body = config.data as unknown;
  const plain = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === 'object' && !Array.isArray(value) && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
  const upload = Object.hasOwn(multipartParts, context.tool) ? multipartParts[context.tool] : undefined;
  if (upload ? !Buffer.isBuffer(body) : !plain(body)) return deny('unsupported request body');
  const urlProject = segments[0] === 'projects' ? decodeURIComponent(segments[1]) : undefined;
  const authorize = (project: string, write: boolean): void => {
    if (!project || /[\\/?#%]/.test(project) || project === '.' || project === '..') return deny('unsafe body project');
    const rule = projectRules!.find(entry => entry.project.test(project) && (!entry.tool || entry.tool.test(context.tool)));
    if (!rule || rule.action === 'block' || (write && rule.action === 'readOnly' && !(preflight && context.dryRun))) return deny('body project is not permitted');
  };
  // A qualified reference has `length` segments, project first; a bare one stays in the URL project.
  const reference = (value: unknown, length: number, write: boolean, bare: boolean): void => {
    if (typeof value !== 'string') return deny('invalid body reference');
    const parts = value.split('/');
    if (parts.some(part => !part)) return deny('invalid body reference');
    if (parts.length === length) return authorize(parts[0], write);
    if (!bare || parts.length !== 1 || !urlProject) return deny('unqualified body reference');
    authorize(urlProject, write);
  };
  const list = (value: unknown, check: (item: unknown) => void): void => {
    if (!Array.isArray(value)) return deny('invalid body field');
    value.forEach(check);
  };
  const text = (value: unknown): void => { if (typeof value !== 'string') return deny('invalid body field'); };
  const fields = (table: Record<string, BodyFieldKind>, value: unknown, prefix: string): void => {
    if (!plain(value)) return deny('unsupported request body');
    if (prefix && requiredEntryFields[context.tool]?.some(key => !Object.hasOwn(value, key))) return deny('missing body project');
    for (const [key, child] of Object.entries(value)) {
      const field = prefix + key;
      switch (Object.hasOwn(table, field) ? table[field] : undefined) {
        case 'targetProject': if (typeof child !== 'string') return deny('invalid body field'); authorize(child, true); break;
        case 'sourceDocument': reference(child, 3, false, false); break;
        case 'targetDocument': reference(child, 3, true, true); break;
        case 'part': reference(child, 4, true, true); break;
        case 'parts': list(child, item => reference(item, 4, true, true)); break;
        case 'workItem': reference(child, 2, true, true); break;
        case 'workItems': list(child, item => reference(item, 2, true, true)); break;
        case 'text': text(child); break;
        case 'texts': list(child, text); break;
        case 'flag': if (typeof child !== 'boolean') return deny('invalid body field'); break;
        case 'entries':
          if (!Array.isArray(child) || !child.length) return deny('invalid body field');
          child.forEach(item => fields(table, item, `${field}[].`));
          break;
        default: return deny('unsupported request body key');
      }
    }
  };
  let document: unknown = body;
  const visit = (value: unknown, attributes: boolean, relationship: string | undefined, topData: boolean): void => {
    if (Array.isArray(value)) { for (const item of value) visit(item, attributes, relationship, topData); return; }
    if (value === null || typeof value !== 'object') return;
    if (!plain(value)) return deny('unsupported request body');
    if (attributes) {
      if (typeof value.type === 'string' && typeof value.id === 'string') return deny('resource reference in attributes');
      for (const [key, child] of Object.entries(value)) {
        const allowed = typeof child === 'string' && !!allowedAttributes[context.tool]?.includes(key);
        if (!allowed && /project|query|path|source|target/i.test(key)) return deny('unsupported attribute');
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
        // Polarion may change the referenced resource too (backlink, plan, document), so write access is the default.
        const needsWrite = topData || relationship === undefined || !(readOnlyRelationships.has(relationship)
          || (relationship === 'workItem' && context.tool === 'postLinkedWorkItems'));
        if (value.type === 'projects' && parts.length !== 1) return deny('invalid resource id');
        if (indexes.length && parts.length === 1 && value.type !== 'projects') {
          if (indexes.length > 1) return deny('invalid resource id');
          if (!urlProject) return deny('missing URL project');
          authorize(urlProject, needsWrite);
        } else {
          for (const index of indexes) {
            if (index >= parts.length || parts.some(part => !part)) return deny('invalid resource id');
            authorize(parts[index], needsWrite);
          }
        }
      }
    } else if (Object.hasOwn(value, 'id')) return deny('resource id without type');
    for (const [key, child] of Object.entries(value)) {
      // `lid` only pairs upload metadata with its file.
      if (key === 'lid' && upload && typeof child === 'string') continue;
      if (!bodyKeys.has(key)) return deny('unsupported request body key');
      if (key === 'relationships') {
        if (!plain(child)) return deny('invalid relationships');
        for (const [name, rel] of Object.entries(child)) visit(rel, false, name, false);
      } else if (key === 'attributes') visit(child, true, relationship, false);
      else if (key !== 'type' && key !== 'id') visit(child, false, relationship, value === document && key === 'data');
    }
  };
  if (upload) {
    const header = Object.entries(config.headers ?? {}).find(([name]) => name.toLowerCase() === 'content-type')?.[1];
    const parts = parseMultipart(body as Buffer, String(header));
    if (!parts?.length) return deny('unsupported multipart body');
    const seen = new Set<string>();
    for (const part of parts) {
      const kind = Object.hasOwn(upload, part.name) ? upload[part.name] : undefined;
      if (!kind || part.file !== (kind === 'file')) return deny('unsupported multipart part');
      if (kind === 'file') continue;
      if (seen.has(part.name)) return deny('repeated multipart part');
      seen.add(part.name);
      const raw = part.content.toString();
      let value: unknown;
      try { value = JSON.parse(raw); } catch { return deny('unsupported multipart metadata'); }
      rejectSql(value);
      // Polarion may read duplicate keys differently, so only the canonical form is checked and sent.
      if (!plain(value) || JSON.stringify(value) !== raw) return deny('unsupported multipart metadata');
      if (kind === 'parameters') {
        for (const [key, field] of Object.entries(value)) {
          if (!parameterFields.includes(key) || typeof field !== 'string' || field.includes('/')) return deny('unsupported multipart parameter');
        }
        continue;
      }
      if (!Object.hasOwn(value, 'data')) return deny('unsupported multipart metadata');
      document = value;
      visit(value, false, undefined, false);
    }
    return;
  }
  if (Object.hasOwn(bodyFields, context.tool)) {
    // Without a URL project the list is the only thing that names one.
    if (bodyScoped && !Object.hasOwn(body as object, 'documentConfigurations')) return deny('missing body project');
    return fields(bodyFields[context.tool], body, '');
  }
  if (!Object.hasOwn(body as object, 'data')) return deny('unsupported request body');
  visit(body, false, undefined, false);
}
