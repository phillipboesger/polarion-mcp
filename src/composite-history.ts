import { attrs, errorResult, first, object, resultFailed, resultText, richMarkdown, rows, textResult, type JsonObject } from './composite-utils.js';
import { findHead, smallestTrue, ReadBudget, ReadBudgetExceeded } from './history-bisect.js';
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

const kinds: Record<string, { tool: string; resource: string; ids: string[] }> = {
  workitem: { tool: 'getWorkItem', resource: 'workitems', ids: ['workItemId'] },
  document: { tool: 'getDocument', resource: 'documents', ids: ['spaceId', 'documentName'] },
  page: { tool: 'getPage', resource: 'pages', ids: ['spaceId', 'pageName'] },
  testrun: { tool: 'getTestRun', resource: 'testruns', ids: ['testRunId'] },
  plan: { tool: 'getPlan', resource: 'plans', ids: ['planId'] },
  collection: { tool: 'getCollection', resource: 'collections', ids: ['collectionId'] },
};
const idNames = [...new Set(Object.values(kinds).flatMap(kind => kind.ids))];

export const getObjectHistory: VirtualTool = {
  name: 'get_object_history', title: 'Get object history', toolset: 'composites',
  description: 'List changes to a work item, document, page, test run, plan or collection, newest first. Revision listing is the fast path; revision reads can find history without listing access. Searches are bounded to 400 reads. Incoming work item links and work item edits inside documents are omitted. Document comments and work item moves, page comments, test record changes and run comments, plan item additions, and collection document additions can move the parent timestamp. Document and plan history do not track contained work item title edits. Test run entries include added, removed and changed test records, capped at five pages per revision. Comments and attachments may show no_field_change.',
  inputSchema: { type: 'object', properties: {
    type: { type: 'string', enum: ['workitem', 'document', 'page', 'testrun', 'plan', 'collection'], description: 'Object type.' },
    projectId: { type: 'string', minLength: 1, description: 'Project ID.' },
    workItemId: { type: 'string', minLength: 1, description: 'Work item ID.' },
    spaceId: { type: 'string', minLength: 1, description: 'Document or page space ID.' },
    documentName: { type: 'string', minLength: 1, description: 'Document name.' },
    pageName: { type: 'string', minLength: 1, description: 'Page name.' },
    testRunId: { type: 'string', minLength: 1, description: 'Test run ID within the project.' },
    planId: { type: 'string', minLength: 1, description: 'Plan ID.' },
    collectionId: { type: 'string', pattern: '^[0-9]+$', description: 'Numeric collection ID.' },
    limit: { type: 'integer', minimum: 1, maximum: 30, default: 10, description: 'Maximum number of changes.' },
    before_revision: { type: 'string', pattern: '^[0-9]+$', description: 'Only return changes before this revision.' },
    include_links: { type: 'boolean', description: 'Include outgoing work item link changes; only valid for work items.' },
  }, required: ['type', 'projectId'] },
  annotations: { readOnlyHint: true, openWorldHint: true },
  async handler(args, ctx) {
    const kind = typeof args.type === 'string' && Object.hasOwn(kinds, args.type) ? kinds[args.type] : undefined;
    if (!kind) return errorResult('type must be workitem, document, page, testrun, plan or collection.');
    if (typeof args.projectId !== 'string' || !args.projectId) return errorResult('projectId is required.');
    for (const id of idNames) {
      if (kind.ids.includes(id) ? typeof args[id] !== 'string' || !(args[id] as string).length : args[id] !== undefined) return errorResult(`For ${String(args.type)}, provide exactly these ID parameters: ${kind.ids.join(', ')}.`);
    }
    if ((args.type === 'workitem' || args.type === 'testrun') && String(args[kind.ids[0]!]).includes('/')) return errorResult(`${kind.ids[0]} must be a plain ID, not a project-scoped ID.`);
    if (args.type === 'collection' && !/^\d+$/.test(args.collectionId as string)) return errorResult('collectionId must be numeric.');
    if (args.type !== 'workitem' && args.include_links !== undefined) return errorResult('include_links is only valid for workitem.');
    const limit = args.limit ?? 10;
    if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 30) return errorResult('limit must be an integer from 1 to 30.');
    if (args.before_revision !== undefined && (typeof args.before_revision !== 'string' || !/^\d+$/.test(args.before_revision))) return errorResult('before_revision must be a numeric string.');
    if (args.before_revision !== undefined && BigInt(args.before_revision as string) < 2n) return errorResult('before_revision must be 2 or higher.');
    const entries: JsonObject[] = [];
    let lookup: 'revision_list' | 'bisect' = 'revision_list';
    const finish = (reason: string, message?: string) => textResult({ entries, lookup, next_before_revision: reason === 'limit' || reason === 'call_budget' ? entries.at(-1)?.revision ?? null : null, stopped_reason: reason, ...(message ? { message } : {}) });
    const budget = new ReadBudget();
    const call = async (name: string, params: JsonObject) => { ctx.signal.throwIfAborted(); budget.use(); const result = await ctx.callPolarionTool(name, params); ctx.signal.throwIfAborted(); return result; };
    const item = async (revision?: string) => call(kind.tool, { projectId: args.projectId, ...Object.fromEntries(kind.ids.map(id => [id, args[id]])), fields: { [kind.resource]: '@all' }, ...(args.type === 'workitem' && args.include_links !== false ? { include: 'linkedWorkItems' } : {}), ...(revision === undefined ? {} : { revision }) });
    try {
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
    let head: number | undefined;
    let lastRevision: number | undefined = before === undefined ? undefined : Number(before) + 1;
    let listUnavailable = false;
    const fallbackStop = (reason: string) => finish(reason, reason === 'revisions_forbidden' ? 'History needs permission to read repository revisions when revision-based lookup is unavailable.' : undefined);
    class ReadFailure extends Error { constructor(public result: Awaited<ReturnType<typeof call>>) { super('read failed'); } }
    const probeProject = async (revision: number) => {
      const result = await call('getProject', { projectId: args.projectId, revision: String(revision) });
      if (resultFailed(result)) { if (status(result, 404)) return false; throw new ReadFailure(result); }
      return true;
    };
    while (entries.length < limit) {
      const time = timestamp(first(current));
      if (!Number.isFinite(time)) return errorResult('Object is missing a valid updated timestamp.');
      const matched: JsonObject[] = [];
      let fallbackReason = listUnavailable ? 'revisions_forbidden' : 'revision_not_found';
      if (!listUnavailable) for (const offset of [0, -1, 1]) {
        const result = await day(new Date(time + offset * 86400000));
        if (result.error) {
          if (!status(result.error, 403)) return result.error;
          fallbackReason = 'revisions_forbidden'; listUnavailable = true; break;
        }
        if (result.truncated) { fallbackReason = 'truncated'; break; }
        matched.push(...result.data!.filter(row => Date.parse(attrs(row).created) === time && /^\d+$/.test(revisionNumber(row))));
        if (matched.length) break;
      }
      matched.sort((a, b) => BigInt(revisionNumber(a)) > BigInt(revisionNumber(b)) ? -1 : 1);
      let chosen: JsonObject | undefined; let previous: typeof current | undefined; let atRevision = current;
      for (const candidate of matched) {
        const revision = revisionNumber(candidate);
        const at = await item(revision); if (resultFailed(at)) return at;
        if (timestamp(first(at)) !== time) continue;
        const prior = await item((BigInt(revision) - 1n).toString());
        if (resultFailed(prior) && !status(prior, 404)) return prior;
        if (!resultFailed(prior) && timestamp(first(prior)) === time) continue;
        chosen = candidate; previous = prior; atRevision = at; break;
      }
      if (!chosen || !previous) {
        lookup = 'bisect';
        if (head === undefined) {
          try { head = await findHead(probeProject); }
          catch (error) { if (error instanceof ReadFailure) return status(error.result, 403) ? fallbackStop(fallbackReason) : error.result; throw error; }
        }
        if (head === undefined) return fallbackStop(fallbackReason);
        const hi = Math.min(head, lastRevision === undefined ? head : lastRevision - 1);
        let found: number | undefined;
        try {
          found = await smallestTrue(1, hi, async revision => {
            const result = await item(String(revision));
            if (resultFailed(result)) { if (status(result, 404)) return false; throw new ReadFailure(result); }
            const updated = timestamp(first(result));
            if (!Number.isFinite(updated)) throw new ReadFailure(errorResult('Object is missing a valid updated timestamp.'));
            return updated >= time;
          });
        } catch (error) { if (error instanceof ReadFailure) return error.result; throw error; }
        if (found === undefined) return fallbackStop(fallbackReason);
        atRevision = await item(String(found));
        if (resultFailed(atRevision)) return atRevision;
        if (timestamp(first(atRevision)) !== time) return finish('non_monotonic');
        previous = found === 1 ? errorResult('HTTP 404') : await item(String(found - 1));
        if (resultFailed(previous) && !status(previous, 404)) return previous;
        chosen = { id: `default/${found}`, attributes: { created: attrs(first(atRevision)).updated } };
      }
      const r = revisionNumber(chosen);
      lastRevision = Number(r);
      const detail = await call('getRevision', { repositoryName: String(chosen.id).split('/')[0], revision: r, fields: { revisions: '@all' } });
      if (resultFailed(detail) && !status(detail, 403)) return detail;
      const old = resultFailed(previous) ? {} : attrs(first(previous)); const now = attrs(first(atRevision));
      const changes = [...new Set([...Object.keys(old), ...Object.keys(now)])].filter(key => key !== 'updated' && JSON.stringify(comparable(old[key])) !== JSON.stringify(comparable(now[key]))).map(field => ({ field, from: shown(old[field]), to: shown(now[field]) }));
      const oldLinks = resultFailed(previous) ? [] : links(object(previous.structuredContent)); const newLinks = links(object(atRevision.structuredContent));
      const added = newLinks.filter(x => !oldLinks.some(y => JSON.stringify(x) === JSON.stringify(y))); const removed = oldLinks.filter(x => !newLinks.some(y => JSON.stringify(x) === JSON.stringify(y)));
      let records: JsonObject | undefined;
      if (args.type === 'testrun') {
        const loadRecords = async (revision: string) => {
          const data: JsonObject[] = [];
          for (let page = 1; page <= 5; page++) {
            const result = await call('getTestRecords', { projectId: args.projectId, testRunId: args.testRunId, revision, fields: { testrecords: '@all' }, 'page[size]': 100, 'page[number]': page });
            if (resultFailed(result)) return status(result, 404) ? { data, truncated: false } : { error: result };
            data.push(...rows(result));
            if (!object(object(result.structuredContent).links).next) return { data, truncated: false };
          }
          return { data, truncated: true };
        };
        const beforeRecords = resultFailed(previous) ? { data: [], truncated: false } : await loadRecords((BigInt(r) - 1n).toString());
        if (beforeRecords.error) return beforeRecords.error;
        const afterRecords = await loadRecords(r);
        if (afterRecords.error) return afterRecords.error;
        const identify = (row: JsonObject) => {
          const id = String(object(object(object(row.relationships).testCase).data).id ?? '').split('/');
          return { testCaseProjectId: id[0], testCaseId: id[1], iteration: attrs(row).iteration ?? 0 };
        };
        const key = (row: JsonObject) => JSON.stringify(identify(row));
        const oldRecords = new Map(beforeRecords.data!.map(row => [key(row), row]));
        const newRecords = new Map(afterRecords.data!.map(row => [key(row), row]));
        const addedRecords = [...newRecords].filter(([id]) => !oldRecords.has(id)).map(([, row]) => identify(row));
        const removedRecords = [...oldRecords].filter(([id]) => !newRecords.has(id)).map(([, row]) => identify(row));
        const changed = [...newRecords].flatMap(([id, row]) => {
          const oldRow = oldRecords.get(id); if (!oldRow) return [];
          const beforeAttrs = attrs(oldRow), afterAttrs = attrs(row);
          return [...new Set([...Object.keys(beforeAttrs), ...Object.keys(afterAttrs)])].filter(field => field !== 'updated' && JSON.stringify(comparable(beforeAttrs[field])) !== JSON.stringify(comparable(afterAttrs[field]))).map(field => ({ record: identify(row), field, from: shown(beforeAttrs[field]), to: shown(afterAttrs[field]) }));
        });
        records = { added: addedRecords, removed: removedRecords, changed, ...(beforeRecords.truncated || afterRecords.truncated ? { truncated: true } : {}) };
      }
      const info = first(detail); const author = object(object(object(info.relationships).author).data).id;
      entries.push({ type: args.type, revision: r, created: attrs(chosen).created, ...(author ? { author } : {}), ...(resultFailed(detail) ? { revision_details: 'unavailable' } : { message: attrs(info).message }), changes, ...(records ? { records } : {}), ...(args.type === 'workitem' ? { links: { added, removed } } : {}), ...(changes.length === 0 && added.length === 0 && removed.length === 0 && (!records || (!records.truncated && records.added.length === 0 && records.removed.length === 0 && records.changed.length === 0)) ? { no_field_change: true } : {}) });
      if (resultFailed(previous)) return finish('created');
      const prevTime = timestamp(first(previous));
      if (!Number.isFinite(prevTime)) return errorResult('Object is missing a valid updated timestamp.');
      if (prevTime >= time) return finish('non_monotonic');
      current = previous;
    }
    return finish('limit');
    } catch (error) { if (error instanceof ReadBudgetExceeded) return finish('call_budget'); throw error; }
  },
};
registerVirtualTool(getObjectHistory);
