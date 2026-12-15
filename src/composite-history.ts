import { attrs, errorResult, first, object, resultFailed, resultText, richMarkdown, rows, textResult, type JsonObject } from './composite-utils.js';
import { registerVirtualTool, type VirtualTool } from './virtual-tools.js';

const status = (result: { content: any[] }, code: number) => new RegExp(`(?:Status: |HTTP )${code}\\b`).test(resultText(result as any));
const timestamp = (item: JsonObject) => Date.parse(attrs(item).updated);
const revisionNumber = (row: JsonObject) => String(row.id ?? '').split('/').at(-1) ?? '';
const shown = (value: unknown): unknown => {
  const obj = object(value);
  if (typeof obj.value === 'string') return richMarkdown(value).slice(0, 500);
  if (typeof value === 'string') return value.slice(0, 500);
  if (value === undefined) return null;
  const json = JSON.stringify(value);
  return json && json.length > 500 ? json.slice(0, 500) : value;
};
const comparable = (value: unknown) => {
  const obj = object(value);
  return typeof obj.value === 'string' ? obj.value : value;
};
function links(result: JsonObject) {
  const included = Array.isArray(result.included) ? result.included : [];
  return included.filter((x: JsonObject) => x.type === 'linkedworkitems').map((x: JsonObject) => ({
    role: attrs(x).role, target: object(object(object(x.relationships).workItem).data).id,
    suspect: attrs(x).suspect, pinned_revision: attrs(x).revision,
  }));
}

export const getWorkItemHistory: VirtualTool = {
  name: 'get_work_item_history', title: 'Get work item history', toolset: 'composites',
  description: 'List changes to one work item, newest first. Incoming links and edits to work items inside a Document do not appear. Comment and attachment steps show as no_field_change. History needs permission to read repository revisions.',
  inputSchema: { type: 'object', properties: {
    projectId: { type: 'string', minLength: 1, description: 'Project ID.' }, workItemId: { type: 'string', minLength: 1, description: 'Work item ID.' },
    limit: { type: 'integer', minimum: 1, maximum: 30, default: 10, description: 'Maximum number of changes.' },
    before_revision: { type: 'string', pattern: '^[0-9]+$', description: 'Only return changes before this revision.' }, include_links: { type: 'boolean', default: true, description: 'Include outgoing link changes.' },
  }, required: ['projectId', 'workItemId'] },
  annotations: { readOnlyHint: true, openWorldHint: true },
  async handler(args, ctx) {
    const limit = args.limit ?? 10;
    if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 30) return errorResult('limit must be an integer from 1 to 30.');
    if (args.before_revision !== undefined && (typeof args.before_revision !== 'string' || !/^\d+$/.test(args.before_revision))) return errorResult('before_revision must be a numeric string.');
    if (args.before_revision !== undefined && BigInt(args.before_revision as string) < 2n) return errorResult('before_revision must be 2 or higher.');
    const entries: JsonObject[] = [];
    const finish = (reason: string, message?: string) => textResult({ entries, next_before_revision: reason === 'limit' ? entries.at(-1)?.revision ?? null : null, stopped_reason: reason, ...(message ? { message } : {}) });
    const call = async (name: string, params: JsonObject) => { ctx.signal.throwIfAborted(); const result = await ctx.callPolarionTool(name, params); ctx.signal.throwIfAborted(); return result; };
    const item = async (revision?: string) => call('getWorkItem', { projectId: args.projectId, workItemId: args.workItemId, fields: { workitems: '@all' }, ...(args.include_links === false ? {} : { include: 'linkedWorkItems' }), ...(revision === undefined ? {} : { revision }) });
    const before = args.before_revision === undefined ? undefined : (BigInt(args.before_revision as string) - 1n).toString();
    let current = await item(before);
    if (resultFailed(current)) return current;
    const cache = new Map<string, { data: JsonObject[]; truncated: boolean }>();
    const day = async (date: Date) => {
      const key = date.toISOString().slice(0, 10).replaceAll('-', '');
      const cached = cache.get(key); if (cached) return { ...cached };
      const data: JsonObject[] = [];
      for (let page = 1; page <= 10; page++) {
        const result = await call('getRevisions', { query: `created:[${key} TO ${key}]`, sort: '~created', fields: { revisions: '@all' }, 'page[size]': 100, 'page[number]': page });
        if (resultFailed(result)) return { error: result };
        const batch = rows(result); data.push(...batch);
        const next = object(object(result.structuredContent).links).next;
        if (!next) { const found = { data, truncated: false }; cache.set(key, found); return found; }
      }
      const found = { data, truncated: true }; cache.set(key, found); return found;
    };
    while (entries.length < limit) {
      const time = timestamp(first(current));
      if (!Number.isFinite(time)) return errorResult('Work item is missing a valid updated timestamp.');
      const matched: JsonObject[] = [];
      for (const offset of [0, -1, 1]) {
        const result = await day(new Date(time + offset * 86400000));
        if (result.error) return status(result.error, 403) ? finish('revisions_forbidden', 'History listing needs permission to read repository revisions; reading one revision with the revision parameter still works.') : result.error;
        if (result.truncated) return finish('truncated');
        matched.push(...result.data!.filter(row => Date.parse(attrs(row).created) === time && /^\d+$/.test(revisionNumber(row))));
        if (matched.length) break;
      }
      matched.sort((a, b) => BigInt(revisionNumber(a)) > BigInt(revisionNumber(b)) ? -1 : 1);
      let chosen: JsonObject | undefined; let previous: typeof current | undefined; let atRevision = current;
      for (const candidate of matched) {
        const r = revisionNumber(candidate);
        const at = await item(r); if (resultFailed(at)) return at;
        if (timestamp(first(at)) !== time) continue;
        const prior = await item((BigInt(r) - 1n).toString());
        if (resultFailed(prior) && !status(prior, 404)) return prior;
        if (!resultFailed(prior) && timestamp(first(prior)) === time) continue;
        chosen = candidate; previous = prior; atRevision = at; break;
      }
      if (!chosen || !previous) return finish('revision_not_found');
      const r = revisionNumber(chosen);
      const detail = await call('getRevision', { repositoryName: String(chosen.id).split('/')[0], revision: r, fields: { revisions: '@all' } });
      if (resultFailed(detail)) return detail;
      const old = resultFailed(previous) ? {} : attrs(first(previous)); const now = attrs(first(atRevision));
      const changes = [...new Set([...Object.keys(old), ...Object.keys(now)])].filter(key => key !== 'updated' && JSON.stringify(comparable(old[key])) !== JSON.stringify(comparable(now[key]))).map(field => ({ field, from: shown(old[field]), to: shown(now[field]) }));
      const oldLinks = resultFailed(previous) ? [] : links(object(previous.structuredContent)); const newLinks = links(object(atRevision.structuredContent));
      const added = newLinks.filter(x => !oldLinks.some(y => JSON.stringify(x) === JSON.stringify(y))); const removed = oldLinks.filter(x => !newLinks.some(y => JSON.stringify(x) === JSON.stringify(y)));
      const info = first(detail); const author = object(object(object(info.relationships).author).data).id;
      entries.push({ revision: r, created: attrs(chosen).created, ...(author ? { author } : {}), message: attrs(info).message, changes, links: { added, removed }, ...(changes.length === 0 && added.length === 0 && removed.length === 0 ? { no_field_change: true } : {}) });
      if (resultFailed(previous)) return finish('created');
      const prevTime = timestamp(first(previous));
      if (!Number.isFinite(prevTime)) return errorResult('Work item is missing a valid updated timestamp.');
      if (prevTime >= time) return finish('non_monotonic');
      current = previous;
    }
    return finish('limit');
  },
};
registerVirtualTool(getWorkItemHistory);
