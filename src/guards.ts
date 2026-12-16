/**
 * Fail-closed pre-write validation ("guards") for Work Item writes, with type-scoped fallback on Polarion 2506/2512.
 *
 * Four independent checks, run in sequence by `executor.ts` (first failure
 * blocks the write, remaining checks are skipped):
 *
 * 1. **Enum fields** (`checkWorkItemEnumFields`/`checkWorkItemsEnumFields`) --
 *    Standard and custom Work Item enumeration fields against Polarion's
 *    `getAvailableOptions` action. Two lookup modes, confirmed against the
 *    REST API User Guide's worked examples: instance-scoped for existing
 *    items (`patchWorkItem`, `patchWorkItems`, `patchAllWorkItems`), or
 *    type-scoped for not-yet-existing items (`postWorkItems`).
 * 2. **Custom field keys** (`checkResourceCustomFieldKeys`) -- any
 *    `attributes` key that isn't a standard field against Polarion's
 *    `getFieldsMetadata` action. Covers every custom-field-capable resource
 *    type (Work Items, Documents, Plans, Collections, Test Runs, Test
 *    Records), on BOTH create and update: create uses the project- and
 *    type-scoped lookup (`getProjectFieldsMetadata`); update uses the
 *    instance-scoped lookup (`getFieldsMetadataFor<Type>`, e.g.
 *    `getFieldsMetadataForWorkItem`) against the item's own resolved path,
 *    which needs no type at all -- this is what makes update coverage
 *    possible without first fetching the item to learn its type. The
 *    response shape is confirmed live against a stock Polarion 2606
 *    instance: a single object keyed by field id (`{data: {attributes:
 *    {fieldId: {...}}}}`), NOT the `{data: [{id, ...}]}` JSON:API list
 *    shape `getAvailableOptions` uses -- Polarion's own "actions" endpoints
 *    don't share one response convention. Fails closed (empty result set)
 *    if a lookup can't be completed at all, rather than silently passing
 *    everything through.
 * 3. **User references** (`checkWorkItemUserReferences`) -- every user id
 *    in `relationships.assignee`/`votes`/`watches` against `getUser`,
 *    across all 4 covered write tools.
 * 4. **Status transitions** (`checkStatusTransitions`) -- check current status
 *    and workflow actions before allowing direct status writes.
 *
 * Deliberately NOT covered (documented, not silently dropped -- see
 * docs/usage.md):
 * - `categories` -- Polarion exposes no standalone `categories` resource
 *   endpoint to check existence against (confirmed absent from the
 *   generated tool set); would need a different, unconfirmed mechanism.
 * - `module` (the owning Document) and `linkedRevisions` -- existence is
 *   checkable in principle (`getDocument`/`getRevision` both exist), but
 *   their JSON:API ids need extra parsing this pass didn't build out.
 * - Custom enumeration values on resources other than Work Items.
 *
 * Fail-closed: if a check itself can't be completed (network error, auth
 * failure, unexpected response shape), the write is refused rather than
 * let through. For a bulk write, the *first* target that fails validation
 * blocks the entire batch (Polarion's bulk endpoints are all-or-nothing per
 * request anyway).
 */

import axios, { type AxiosRequestConfig } from 'axios';
import { sendWithRetry, httpsAgent, type SendWithRetryOpts } from './httpClient.js';
import { formatApiError, encodeSegment } from './utils.js';
import { callerCacheScope } from './config.js';

const STANDARD_WORK_ITEM_ENUM_FIELDS = ['status', 'severity', 'priority', 'resolution'] as const;

/** How long a field's valid-options list is trusted before re-fetching. */
const DEFAULT_CACHE_TTL_MS = 60_000;

interface CacheEntry {
  options: Set<string>;
  names: Map<string, string>;
  expiresAt: number;
}

// Exported only for tests to reset/inspect between cases; not part of the public guard API.
export const _optionsCache = new Map<string, CacheEntry>();

/** Most entries any guard cache holds; keys include caller x item, so they would grow forever. */
export const MAX_CACHE_ENTRIES = 5000;

/**
 * Stores a cache entry, first dropping expired entries and, beyond
 * {@link MAX_CACHE_ENTRIES}, the oldest ones.
 *
 * @param cache - One of the guard caches.
 * @param key - Cache key.
 * @param entry - Entry with its expiry.
 */
function cacheSet<T extends { expiresAt: number }>(cache: Map<string, T>, key: string, entry: T): void {
  if (cache.size >= MAX_CACHE_ENTRIES) {
    const now = Date.now();
    for (const [k, v] of cache) if (v.expiresAt <= now) cache.delete(k);
    for (const k of cache.keys()) {
      if (cache.size < MAX_CACHE_ENTRIES) break;
      cache.delete(k);
    }
  }
  cache.delete(key);
  cache.set(key, entry);
}

/**
 * Forgets the cached enum options of one Work Item. Called after a write to
 * it: the allowed statuses depend on the workflow state it just moved to.
 *
 * @param projectId - Project id.
 * @param workItemId - Work Item id.
 */
export function invalidateWorkItemOptions(projectId: string, workItemId: string): void {
  const marker = `::${projectId}/${workItemId}::`;
  for (const key of _optionsCache.keys()) if (key.includes(marker)) _optionsCache.delete(key);
}

/** Upper bound on option pages read for one field (Polarion's default page is 100). */
const MAX_OPTION_PAGES = 20;

/**
 * Extracts option ids from a `getAvailableOptions`/`getCurrentOptions`
 * response body: `{data: [{id, ...}, ...]}` (confirmed shape per the REST
 * API User Guide's enumeration examples).
 */
function extractOptionIds(responseData: unknown): string[] {
  if (!responseData || typeof responseData !== 'object') return [];
  const data = (responseData as { data?: unknown }).data;
  if (!Array.isArray(data)) return [];
  return data
    .map((entry) => (entry && typeof entry === 'object' ? (entry as { id?: unknown }).id : undefined))
    .filter((id): id is string => typeof id === 'string');
}

export interface EnumGuardRequestContext {
  baseUrl: string;
  headers: Record<string, string>;
  rejectUnauthorized: boolean;
}

export type EnumGuardResult = { ok: true } | { ok: false; reason: string };

export type StatusGuardResource = 'workitem' | 'testrun' | 'document';
export interface StatusGuardTarget {
  resource: StatusGuardResource;
  projectId: string;
  id: string;
  spaceId?: string;
  status: string;
}
export const MAX_STATUS_LOOKUPS = 25;

export async function checkStatusTransitions(
  targets: StatusGuardTarget[], requestContext: EnumGuardRequestContext,
  sendOpts: SendWithRetryOpts | undefined, options?: { allowDirectStatusWrite?: boolean },
): Promise<EnumGuardResult> {
  if (options?.allowDirectStatusWrite === true) return { ok: true };
  const refusal = (target: StatusGuardTarget, current: string, detail: string): EnumGuardResult => ({
    ok: false,
    reason: `Status write refused: ${target.id}, current status ${current}, requested status ${target.status}. ${detail} Direct status writes skip transitions, conditions, functions and cleared fields and are only allowed through the admin override MCP_ALLOW_DIRECT_STATUS_WRITE=true.`,
  });
  if (targets.length > MAX_STATUS_LOOKUPS) return refusal(targets[0], 'unknown', `Count ${targets.length} exceeds cap ${MAX_STATUS_LOOKUPS}; split the request or use workflowAction.`);
  for (const target of targets) {
    let current = 'unknown';
    try {
      const collection = target.resource === 'workitem' ? 'workitems' : target.resource === 'testrun' ? 'testruns' : 'documents';
      const prefix = `/projects/${encodeSegment(target.projectId)}`;
      const path = target.resource === 'document'
        ? `${prefix}/spaces/${encodeSegment(target.spaceId ?? '')}/documents/${encodeSegment(target.id)}`
        : `${prefix}/${collection}/${encodeSegment(target.id)}`;
      const config = { method: 'GET', url: `${requestContext.baseUrl}${path}`, headers: requestContext.headers, httpsAgent: httpsAgent(requestContext.rejectUnauthorized) };
      const response = await sendWithRetry({ ...config, params: { [`fields[${collection}]`]: 'status' } }, sendOpts);
      if (typeof response.data?.data?.attributes?.status !== 'string') throw new Error('Unexpected current status response shape');
      current = response.data.data.attributes.status;
      if (current === target.status) continue;
      if (target.resource === 'document') return refusal(target, current, 'Documents expose no workflow lookup; change status through workflowAction (action id from the Polarion workflow configuration), or an administrator may enable the override.');
      const lookup = await sendWithRetry({ ...config, url: `${config.url}/actions/getWorkflowActions`, params: { 'page[size]': 100 } }, sendOpts);
      const actions: unknown = lookup.data?.data;
      if (!Array.isArray(actions) || actions.some((a) => !a || typeof a !== 'object' || typeof a.nativeActionId !== 'string' || typeof a.targetStatus !== 'string' || (a.available !== undefined && typeof a.available !== 'boolean'))) throw new Error('Unexpected workflow actions response shape');
      const matches = actions.filter((a) => a.targetStatus === target.status);
      const available = matches.filter((a) => a.available !== false);
      // Test Run REST cannot execute workflow actions, so conditions and functions do not run.
      if (target.resource === 'testrun' && available.length) continue;
      if (target.resource === 'workitem' && available.length) return refusal(target, current, `Use ${available.map((a) => `workflowAction=${a.nativeActionId} (requiredFields: ${JSON.stringify(a.requiredFields ?? [])})`).join(', ')}.`);
      if (target.resource === 'workitem' && matches.length) return refusal(target, current, `Unavailable actions: ${JSON.stringify(matches.map((a) => ({ nativeActionId: a.nativeActionId, unavailableReason: a.unavailableReason }))) }.`);
      return refusal(target, current, `Workflow actions: ${JSON.stringify(actions.map((a) => ({ nativeActionId: a.nativeActionId, targetStatus: a.targetStatus, available: a.available, requiredFields: a.requiredFields, unavailableReason: a.unavailableReason })))}.`);
    } catch (error) {
      const detail = axios.isAxiosError(error) ? formatApiError(error) : error instanceof Error ? error.message : String(error);
      return refusal(target, current, `Workflow validation failed: ${detail}.`);
    }
  }
  return { ok: true };
}

/** One Work Item to validate: either an existing item (`workItemId` set) or a new one (`type` set). */
export interface WorkItemEnumCheckTarget {
  projectId: string;
  /** Set for an existing item -- resolves options via the instance-scoped endpoint. */
  workItemId?: string;
  /** Set for a not-yet-existing item -- resolves options via the type-scoped endpoint. */
  type?: string;
  attributes: Record<string, unknown>;
  /** JSON:API relationships object, if the write includes one -- consumed by checkWorkItemUserReferences. */
  relationships?: Record<string, unknown>;
  /** Refuses writes whose global bulk-update id lacks the required project prefix. */
  unresolvedReason?: string;
}

const workItemTypeCache = new Map<string, { type: string; expiresAt: number }>();

async function resolveWorkItemType(path: string, context: EnumGuardRequestContext, sendOpts: SendWithRetryOpts, ttl: number): Promise<string | undefined> {
  const key = `${callerCacheScope()}::${context.baseUrl}::${path}`;
  const cached = workItemTypeCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.type;
  try {
    const response = await sendWithRetry({ method: 'GET', url: `${context.baseUrl}${path}`, params: { 'fields[workitems]': 'type' }, headers: context.headers, httpsAgent: httpsAgent(context.rejectUnauthorized) }, sendOpts);
    const type = response.data?.data?.attributes?.type;
    if (typeof type !== 'string' || !type) return undefined;
    cacheSet(workItemTypeCache, key, { type, expiresAt: Date.now() + ttl });
    return type;
  } catch { return undefined; }
}

async function fetchOptions(
  target: WorkItemEnumCheckTarget,
  field: string,
  requestContext: EnumGuardRequestContext,
  sendOpts: SendWithRetryOpts,
  cacheTtlMs: number
): Promise<{ options: Set<string>; names: Map<string, string>; capped?: boolean } | { error: string }> {
  const scope = target.workItemId ? `${target.projectId}/${target.workItemId}` : `${target.projectId}::type=${target.type}`;
  const cacheKey = `${callerCacheScope()}::${requestContext.baseUrl}::${scope}::${field}`;
  const cached = _optionsCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return { options: cached.options, names: cached.names };
  }

  let config: AxiosRequestConfig = target.workItemId
    ? {
        method: 'GET',
        url: `${requestContext.baseUrl}/projects/${encodeSegment(target.projectId)}/workitems/${encodeSegment(target.workItemId)}/fields/${encodeSegment(field)}/actions/getAvailableOptions`,
        headers: requestContext.headers,
        httpsAgent: httpsAgent(requestContext.rejectUnauthorized),
      }
    : {
        method: 'GET',
        url: `${requestContext.baseUrl}/projects/${encodeSegment(target.projectId)}/workitems/fields/${encodeSegment(field)}/actions/getAvailableOptions`,
        params: { type: target.type },
        headers: requestContext.headers,
        httpsAgent: httpsAgent(requestContext.rejectUnauthorized),
      };

  try {
    // Options are paged; a value on a later page must not be refused.
    const options = new Set<string>();
    const names = new Map<string, string>();
    for (let page = 1; page <= MAX_OPTION_PAGES; page++) {
      let response;
      try {
        response = await sendWithRetry({ ...config, params: { ...config.params, 'page[size]': 100, 'page[number]': page } }, sendOpts);
      } catch (error) {
        // Only a missing endpoint (404 on the first page) falls back; mixing two endpoints' pages would be wrong.
        if (page !== 1 || !target.workItemId || !axios.isAxiosError(error) || error.response?.status !== 404 || config.params?.type) throw error;
        const path = `/projects/${encodeSegment(target.projectId)}/workitems/${encodeSegment(target.workItemId)}`;
        const type = await resolveWorkItemType(path, requestContext, sendOpts, cacheTtlMs);
        if (!type) throw error;
        config = { ...config, url: `${requestContext.baseUrl}/projects/${encodeSegment(target.projectId)}/workitems/fields/${encodeSegment(field)}/actions/getAvailableOptions`, params: { type } };
        response = await sendWithRetry({ ...config, params: { ...config.params, 'page[size]': 100, 'page[number]': page } }, sendOpts);
      }
      for (const id of extractOptionIds(response.data)) options.add(id);
      for (const entry of response.data?.data ?? []) {
        if (typeof entry?.id === 'string' && typeof entry?.name === 'string') names.set(entry.id, entry.name);
      }
      const hasNext = !!(response.data as { links?: { next?: unknown } } | undefined)?.links?.next;
      if (!hasNext) break;
      if (page === MAX_OPTION_PAGES) {
        // The lookup is incomplete; warn and fail open for this field rather than reject a valid option beyond the safety cap.
        console.warn(`[WARN] Enum options for '${field}' exceeded the ${MAX_OPTION_PAGES}-page lookup cap; skipping validation for this field.`);
        return { options, names, capped: true };
      }
    }
    cacheSet(_optionsCache, cacheKey, { options, names, expiresAt: Date.now() + cacheTtlMs });
    return { options, names };
  } catch (error) {
    const detail = axios.isAxiosError(error) ? formatApiError(error) : error instanceof Error ? error.message : String(error);
    return { error: detail };
  }
}

async function checkOneTarget(
  target: WorkItemEnumCheckTarget,
  requestContext: EnumGuardRequestContext,
  sendOpts: SendWithRetryOpts,
  cacheTtlMs: number
): Promise<EnumGuardResult> {
  const scopeLabel = target.workItemId ? `Work Item ${target.projectId}/${target.workItemId}` : `a new '${target.type}' Work Item in ${target.projectId}`;
  if (target.unresolvedReason) return { ok: false, reason: target.unresolvedReason };

  const fields: Array<[string, string[]]> = [];
  for (const field of STANDARD_WORK_ITEM_ENUM_FIELDS) {
    const value = target.attributes[field];
    if (typeof value === 'string' && value !== '') fields.push([field, [value]]);
  }
  const customKeys = Object.keys(target.attributes).filter((key) => !STANDARD_ATTRIBUTE_KEYS.workitems.has(key));
  if (customKeys.length) {
    const metadataTarget: CustomFieldKeyCheckTarget = {
      resourceType: 'workitems', attributes: target.attributes, scopeLabel,
      ...(target.workItemId ? { instancePath: `/projects/${encodeSegment(target.projectId)}/workitems/${encodeSegment(target.workItemId)}` } : { projectId: target.projectId, type: target.type }),
    };
    const metadataResult = await fetchFieldMetadata(metadataTarget, customKeys, requestContext, sendOpts, cacheTtlMs);
    // Without metadata the custom-field key guard runs next and refuses the write (or warns on a dry run).
    if (!('reason' in metadataResult)) {
      for (const key of customKeys) {
        if (metadataResult.metadata[key]?.type?.kind !== 'enumeration') continue;
        const value = target.attributes[key];
        if (typeof value === 'string' && value !== '') fields.push([key, [value]]);
        else if (Array.isArray(value) && value.length && value.every((v) => typeof v === 'string')) fields.push([key, value]);
      }
    }
  }
  for (const [field, values] of fields) {
    const result = await fetchOptions(target, field, requestContext, sendOpts, cacheTtlMs);
    if ('error' in result) {
      return { ok: false, reason: `Cannot validate '${field}' options for ${scopeLabel}: ${result.error}. ` +
        `Refusing the write -- an unvalidated enum value can persist as a silent, invisible ghost. ` +
        `Retry once Polarion is reachable, or omit '${field}' from this write.` };
    }
    if (result.capped) continue;
    for (const value of values) {
      if (!result.options.has(value)) {
        const optionList = result.options.size > 0 ? [...result.options].join(', ') : '(none returned -- this field may not be a validated enumeration)';
        const labelMatches = [...result.names].filter(([, name]) => name.trim().toLowerCase() === value.trim().toLowerCase());
        // Two options sharing a label would make the hint a guess.
        const labelId = labelMatches.length === 1 ? labelMatches[0][0] : undefined;
        return { ok: false, reason: labelId !== undefined
          ? `'${field}' value '${value}' is the label of option '${labelId}' for ${scopeLabel}; send the option id '${labelId}'. Valid options: ${optionList}.`
          : `'${field}' value '${value}' is not a valid option for ${scopeLabel}. Valid options: ${optionList}.` };
      }
    }
  }

  return { ok: true };
}

/**
 * Validates a single existing Work Item's enum attributes (`patchWorkItem`).
 * Thin wrapper over {@link checkWorkItemsEnumFields} for the common single-item case.
 */
export async function checkWorkItemEnumFields(
  projectId: string,
  workItemId: string,
  attributes: Record<string, unknown>,
  requestContext: EnumGuardRequestContext,
  sendOpts: SendWithRetryOpts = {},
  cacheTtlMs = DEFAULT_CACHE_TTL_MS
): Promise<EnumGuardResult> {
  return checkWorkItemsEnumFields([{ projectId, workItemId, attributes }], requestContext, sendOpts, cacheTtlMs);
}

/**
 * Validates enum attributes across one or more Work Item targets (bulk
 * create/update). Stops and returns the first failing target's reason --
 * Polarion's bulk endpoints are all-or-nothing per request, so there's no
 * value in continuing to validate the rest once one target is refused.
 */
export async function checkWorkItemsEnumFields(
  targets: WorkItemEnumCheckTarget[],
  requestContext: EnumGuardRequestContext,
  sendOpts: SendWithRetryOpts = {},
  cacheTtlMs = DEFAULT_CACHE_TTL_MS
): Promise<EnumGuardResult> {
  for (const target of targets) {
    const result = await checkOneTarget(target, requestContext, sendOpts, cacheTtlMs);
    if (!result.ok) return result;
  }
  return { ok: true };
}

// ===========================================================================
// Custom field key validation (all custom-field-capable resource types,
// create AND update)
// ===========================================================================

/**
 * Attribute keys `openapi-mcp-generator` puts in every generated tool schema
 * for a resource type (union of its create + update tool schemas) -- any
 * other `attributes` key is a candidate custom field. Extracted
 * programmatically from `src/tools.ts`'s generated `inputSchema`s
 * (2026-09-04), not hand-maintained by eye.
 */
const STANDARD_ATTRIBUTE_KEYS: Record<string, Set<string>> = {
  workitems: new Set([
    'type', 'title', 'status', 'severity', 'priority', 'resolution', 'description',
    'dueDate', 'hyperlinks', 'initialEstimate', 'remainingEstimate', 'resolvedOn', 'timeSpent',
  ]),
  documents: new Set([
    'autoSuspect', 'homePageContent', 'moduleName', 'outlineNumbering', 'renderingLayouts',
    'status', 'structureLinkRole', 'title', 'type', 'usesOutlineNumbering',
  ]),
  plans: new Set([
    'allowedTypes', 'calculationType', 'capacity', 'color', 'defaultEstimate', 'description',
    'dueDate', 'estimationField', 'finishedOn', 'homePageContent', 'id', 'isTemplate', 'name',
    'previousTimeSpent', 'prioritizationField', 'sortOrder', 'startDate', 'startedOn', 'status',
    'useReportFromTemplate',
  ]),
  collections: new Set(['description', 'id', 'name']),
  testruns: new Set([
    'finishedOn', 'groupId', 'homePageContent', 'id', 'idPrefix', 'isTemplate', 'keepInHistory',
    'query', 'selectTestCasesBy', 'status', 'title', 'type', 'useReportFromTemplate',
  ]),
  testrecords: new Set(['comment', 'duration', 'executed', 'result', 'testCaseRevision']),
};

interface FieldKeyCacheEntry {
  keys: Set<string>;
  metadata: Record<string, any>;
  expiresAt: number;
}

// Exported only for tests to reset/inspect between cases; not part of the public guard API.
export const _fieldKeyCache = new Map<string, FieldKeyCacheEntry>();

/**
 * Extracts field ids from a `getFieldsMetadata` response. Confirmed live
 * against a stock Polarion 2606 instance: unlike `getAvailableOptions`
 * (`{data: [{id, ...}]}`, a JSON:API list), `getFieldsMetadata` returns a
 * single object whose `attributes` is a map keyed by field id --
 * `{data: {attributes: {title: {...}, myCustomField: {...}, ...}}}`. Field
 * ids are the map's own keys, not an `id` property on each entry.
 *
 * Was previously delegating to `extractOptionIds` (list shape) -- always
 * returned `[]` for this object shape, failing closed on every custom field.
 */
function extractFieldIds(responseData: unknown): string[] {
  if (!responseData || typeof responseData !== 'object') return [];
  const data = (responseData as { data?: unknown }).data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) return [];
  const attributes = (data as { attributes?: unknown }).attributes;
  if (!attributes || typeof attributes !== 'object' || Array.isArray(attributes)) return [];
  return Object.keys(attributes);
}

/**
 * One resource instance (update) or prospective instance (create) to
 * validate custom field keys for. Exactly one of `instancePath` (update) or
 * `projectId` (create) must be set -- see {@link checkResourceCustomFieldKeys}.
 */
export interface CustomFieldKeyCheckTarget {
  /** Polarion's own `resourceType` id for `getFieldsMetadata` -- a key of {@link STANDARD_ATTRIBUTE_KEYS}. */
  resourceType: string;
  attributes: Record<string, unknown>;
  /** Human-readable label for error messages, e.g. "Document 'p/_default/MyDoc'" or "a new 'task' Work Item in p". */
  scopeLabel: string;
  /** Create only: the target project. Resolves fields via the project- and type-scoped lookup. */
  projectId?: string;
  /** Create only: the item's subtype, if its resource type has one (Work Item/Document/Test Run). Omit for a typeless resource (Plan/Collection/Test Record) -- the lookup then covers the type-less field set. */
  type?: string;
  /** Update only: the already-resolved REST path to the existing instance (e.g. `/projects/p/workitems/WI-1`). Resolves fields via the instance-scoped lookup, so an update never needs to learn the item's type first. */
  instancePath?: string;
  /**
   * Set instead of `instancePath`/`projectId` when the target's identity
   * couldn't be resolved at all (e.g. a bulk-update item whose composite
   * `id` doesn't match the expected format) -- refuses the write
   * immediately with this reason, without attempting a lookup, rather than
   * silently skipping validation for that item.
   */
  unresolvedReason?: string;
}

async function fetchFieldMetadata(
  target: CustomFieldKeyCheckTarget, candidateKeys: string[], requestContext: EnumGuardRequestContext,
  sendOpts: SendWithRetryOpts, cacheTtlMs: number
): Promise<{ keys: Set<string>; metadata: Record<string, any> } | { reason: string }> {
  const cacheKey = target.instancePath
    ? `${callerCacheScope()}::${requestContext.baseUrl}::instance::${target.instancePath}`
    : `${callerCacheScope()}::${requestContext.baseUrl}::${target.projectId}::fields::${target.resourceType}::${target.type ?? "~"}`;
  const cached = _fieldKeyCache.get(cacheKey);
  let fieldIds: Set<string>;
  let metadata: Record<string, any>;

  if (cached && cached.expiresAt > Date.now()) {
    fieldIds = cached.keys;
    metadata = cached.metadata;
  } else {
    const config: AxiosRequestConfig = target.instancePath
      ? {
          method: 'GET',
          url: `${requestContext.baseUrl}${target.instancePath}/actions/getFieldsMetadata`,
          headers: requestContext.headers,
          httpsAgent: httpsAgent(requestContext.rejectUnauthorized),
        }
      : {
          method: 'GET',
          url: `${requestContext.baseUrl}/projects/${encodeSegment(target.projectId!)}/actions/getFieldsMetadata`,
          params: { resourceType: target.resourceType, targetType: target.type ?? '~' },
          headers: requestContext.headers,
          httpsAgent: httpsAgent(requestContext.rejectUnauthorized),
        };
    try {
      let response;
      try {
        response = await sendWithRetry(config, sendOpts);
      } catch (error) {
        const match = target.resourceType === 'workitems' && target.instancePath?.match(/^\/projects\/([^/]+)\/workitems\/[^/]+$/);
        if (!match || !axios.isAxiosError(error) || error.response?.status !== 404) throw error;
        const type = await resolveWorkItemType(target.instancePath!, requestContext, sendOpts, cacheTtlMs);
        if (!type) throw error;
        response = await sendWithRetry({ ...config, url: `${requestContext.baseUrl}/projects/${match[1]}/actions/getFieldsMetadata`, params: { resourceType: 'workitems', targetType: type } }, sendOpts);
      }
      fieldIds = new Set(extractFieldIds(response.data));
      metadata = response.data?.data?.attributes ?? {};
      if (fieldIds.size === 0) {
        return {
          reason:
            `Cannot verify custom field keys (${candidateKeys.join(', ')}) for ${target.scopeLabel}: ` +
            `the field metadata lookup returned no fields. Refusing the write -- an unknown key persists silently, ` +
            `invisible to the UI. Ask the user to confirm these field ids exist for this type.`,
        };
      }
      cacheSet(_fieldKeyCache, cacheKey, { keys: fieldIds, metadata, expiresAt: Date.now() + cacheTtlMs });
    } catch (error) {
      const detail = axios.isAxiosError(error) ? formatApiError(error) : error instanceof Error ? error.message : String(error);
      // Polarion 2506 has no field metadata endpoint at all; custom-field writes stay refused there by design.
      const versionHint = axios.isAxiosError(error) && error.response?.status === 404
        ? ` If the project and item exist, this Polarion has no field metadata endpoint (2506 and older): writes that set custom fields need Polarion 2512 or newer; standard fields still work.`
        : ` Retry once Polarion is reachable.`;
      return {
        reason:
          `Cannot validate custom field keys for ${target.scopeLabel}: ${detail}. ` +
          `Refusing the write -- an unknown key persists silently, invisible to the UI.` + versionHint,
      };
    }
  }

  return { keys: fieldIds, metadata };
}

/**
 * Validates that every non-standard key in a target's `attributes` (i.e.
 * every candidate custom field) is a real field for that resource, per
 * Polarion's `getFieldsMetadata` action -- project- and type-scoped for a
 * create (`target.projectId`/`target.type`), instance-scoped for an update
 * (`target.instancePath`). The instance-scoped lookup only needs the
 * item's own id, not its type, which is what lets update coverage exist at
 * all without an extra "fetch the item first to learn its type" round-trip.
 *
 * Fail-closed: an unresolvable metadata lookup refuses the write, same as
 * the enum guard.
 */
export async function checkResourceCustomFieldKeys(
  target: CustomFieldKeyCheckTarget,
  requestContext: EnumGuardRequestContext,
  sendOpts: SendWithRetryOpts = {},
  cacheTtlMs = DEFAULT_CACHE_TTL_MS,
  warnings?: string[]
): Promise<EnumGuardResult> {
  const standardKeys = STANDARD_ATTRIBUTE_KEYS[target.resourceType];
  if (!standardKeys) {
    // Only reachable if a caller passes a resourceType outside the fixed,
    // internally-controlled set in STANDARD_ATTRIBUTE_KEYS -- fail loud
    // rather than silently treating every attribute as a candidate custom
    // field (or worse, none).
    return { ok: false, reason: `Internal error: unknown resourceType '${target.resourceType}' for ${target.scopeLabel}.` };
  }
  const candidateKeys = Object.keys(target.attributes).filter((k) => !standardKeys.has(k));
  if (candidateKeys.length === 0) return { ok: true };

  if (target.unresolvedReason) {
    return { ok: false, reason: target.unresolvedReason };
  }

  const result = await fetchFieldMetadata(target, candidateKeys, requestContext, sendOpts, cacheTtlMs);
  if ('reason' in result) return { ok: false, reason: result.reason };
  const { keys: fieldIds, metadata } = result;

  if (warnings) {
    for (const key of candidateKeys) {
      const field = metadata[key];
      if (field?.readOnly === true || field?.readonly === true || field?.writable === false) warnings.push(`Field '${key}' is read-only or not writable for ${target.scopeLabel}.`);
    }
  }
  const unknownKeys = candidateKeys.filter((k) => !fieldIds.has(k));
  if (unknownKeys.length > 0) {
    // fieldIds includes every field getFieldsMetadata returns -- OOTB fields
    // (title, status, ...) as well as custom ones -- so filter back down to
    // non-standard keys before presenting them as "custom fields".
    const knownCustomFields = [...fieldIds].filter((k) => !standardKeys.has(k));
    return {
      ok: false,
      reason:
        `Unknown field key(s) ${unknownKeys.join(', ')} for ${target.scopeLabel}, not defined for this type. ` +
        `Other field ids this type has: ${knownCustomFields.join(', ') || '(none)'}.`,
    };
  }

  return { ok: true };
}

// ===========================================================================
// Relationship target existence checks (assignee / votes / watches -> users)
// ===========================================================================

interface UserExistsCacheEntry {
  expiresAt: number;
}

// Exported only for tests to reset/inspect between cases; not part of the public guard API.
export const _userExistsCache = new Map<string, UserExistsCacheEntry>();

/** Pulls `{type:"users", id}` ids out of a JSON:API relationship's `data` (single object or array). */
function extractUserIds(relationshipData: unknown): string[] {
  const entries = Array.isArray(relationshipData) ? relationshipData : relationshipData ? [relationshipData] : [];
  return entries
    .map((e) => (e && typeof e === 'object' ? (e as { id?: unknown; type?: unknown }) : null))
    .filter((e): e is { id: string; type: string } => !!e && e.type === 'users' && typeof e.id === 'string')
    .map((e) => e.id);
}

/**
 * Validates that every user referenced in `relationships.assignee`/`votes`/
 * `watches` (confirmed relationship names per the generated Work Item
 * schema) actually exists, via `getUser`. Distinguishes a confirmed-missing
 * user (404 -> a real, specific rejection) from an unresolvable lookup
 * (network/auth error -> fail-closed, same reasoning as the other guards).
 * Existence is cached (positives only -- a user that doesn't exist yet
 * might be created later, so a miss is never cached as a permanent no).
 */
export async function checkWorkItemUserReferences(
  relationships: Record<string, unknown> | undefined,
  requestContext: EnumGuardRequestContext,
  sendOpts: SendWithRetryOpts = {},
  cacheTtlMs = DEFAULT_CACHE_TTL_MS
): Promise<EnumGuardResult> {
  if (!relationships) return { ok: true };

  const userIds = new Set<string>();
  for (const key of ['assignee', 'votes', 'watches']) {
    const rel = (relationships as Record<string, unknown>)[key] as { data?: unknown } | undefined;
    if (rel?.data) for (const id of extractUserIds(rel.data)) userIds.add(id);
  }
  if (userIds.size === 0) return { ok: true };

  for (const userId of userIds) {
    const cacheKey = `${callerCacheScope()}::${requestContext.baseUrl}::${userId}`;
    const cached = _userExistsCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) continue;

    const config: AxiosRequestConfig = {
      method: 'GET',
      url: `${requestContext.baseUrl}/users/${encodeSegment(userId)}`,
      headers: requestContext.headers,
      httpsAgent: httpsAgent(requestContext.rejectUnauthorized),
    };
    try {
      await sendWithRetry(config, sendOpts);
      cacheSet(_userExistsCache, cacheKey, { expiresAt: Date.now() + cacheTtlMs });
    } catch (error) {
      if (axios.isAxiosError(error) && error.response?.status === 404) {
        return { ok: false, reason: `User '${userId}' does not exist. Refusing the write.` };
      }
      const detail = axios.isAxiosError(error) ? formatApiError(error) : error instanceof Error ? error.message : String(error);
      return {
        ok: false,
        reason: `Cannot confirm User '${userId}' exists: ${detail}. Refusing the write -- an unresolvable reference persists silently. Retry once Polarion is reachable.`,
      };
    }
  }

  return { ok: true };
}

/**
 * Splits a JSON:API Work Item id into its project and work-item parts.
 * Bulk endpoints (`patchWorkItems`, `patchAllWorkItems`, `deleteWorkItems`)
 * use the full composite form (`"PROJECT/WORKITEMID"`, confirmed via the
 * REST API guide's PATCH examples) even when a `projectId` path/body param
 * is also present. Falls back to `fallbackProjectId` + the raw id when no
 * `/` separator is present (defensive; not expected in practice).
 */
export function splitWorkItemId(id: string, fallbackProjectId?: string): { projectId: string; workItemId: string } | null {
  const slash = id.indexOf('/');
  if (slash > 0 && slash < id.length - 1) {
    return { projectId: id.slice(0, slash), workItemId: id.slice(slash + 1) };
  }
  if (fallbackProjectId) {
    return { projectId: fallbackProjectId, workItemId: id };
  }
  return null;
}
