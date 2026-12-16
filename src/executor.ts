/**
 * API tool execution logic
 *
 * This module contains the core logic for executing API operations.
 * It handles the complete request lifecycle:
 * 1. Argument validation
 * 2. URL and parameter construction
 * 3. Authentication and security
 * 4. HTTP request execution
 * 5. Response formatting
 * 6. Error handling
 *
 * Key Concepts:
 * - Tool: A single API operation (e.g., "getWorkItem")
 * - Definition: Complete specification of the operation (method, path, params, security)
 * - Arguments: Parameters provided by the AI assistant
 * - Security Schemes: Authentication methods (Bearer, OAuth2, API Key, Basic Auth)
 */

import { convertMarkdownRequestBody } from './markdown-input.js';
import { ZodError, type ZodIssue } from "zod";
import axios, { type AxiosRequestConfig } from "axios";
import FormData from "form-data";
import type { CallToolResult } from "@modelcontextprotocol/server";
import type { JsonObject, McpToolDefinition } from "./types.js";
import { readArg, encodeSegment, formatApiError, getZodSchemaFromJsonSchema, logSafe, normalizeDryRun, sanitizeInputSchema, mimeTypeForFile, describeByteLimit, DEFAULT_UPLOAD_MAX_BYTES } from "./utils.js";
import { DEFAULT_VERIFY_MAX_ITEMS, isSingleResourceRoute, isVerifiableRoute, readBackFields, verificationMessage, verifyTargets, type VerifyTarget, type WriteLimits, type WriteVerification } from "./write-verification.js";
import { API_BASE_URL, getBearerToken, shouldRejectUnauthorized } from "./config.js";
import { checkProjectEgress } from "./project-scope.js";
import { MUTATING_METHODS, sendWithRetry, httpsAgent, type SendWithRetryOpts } from "./httpClient.js";
import {
  checkWorkItemsEnumFields,
  checkStatusTransitions,
  checkResourceCustomFieldKeys,
  checkWorkItemUserReferences,
  splitWorkItemId,
  invalidateWorkItemOptions,
  type WorkItemEnumCheckTarget,
  type CustomFieldKeyCheckTarget,
  type EnumGuardResult,
  type StatusGuardTarget,
} from "./guards.js";
import { renderRichTextFieldsAsMarkdown } from "./markdown.js";
import { containsUntrustedMarker, OPEN, CLOSE, UNTRUSTED_CONTENT_NOTICE } from "./untrusted-content.js";
import { conciseDefaultFields, isConciseResponseFormat, shapeConciseResponse } from "./shaping.js";
import { isDownloadTool, downloadResult, MAX_DOWNLOAD_BYTES } from "./binary.js";
import { checkExpectedUpdated, supportsExpectedUpdated, validExpectedUpdated } from './overwrite-guard.js';

/**
 * Sanitized -> original argument names per tool (e.g. "page_size_" -> "page[size]").
 * tools/list advertises the sanitized names, so they are what clients send.
 */
const nameMapCache = new WeakMap<McpToolDefinition, Record<string, string>>();

function nameMapFor(definition: McpToolDefinition): Record<string, string> {
  let nameMap = nameMapCache.get(definition);
  if (!nameMap) {
    nameMap = {};
    sanitizeInputSchema(definition.inputSchema, nameMap);
    nameMapCache.set(definition, nameMap);
  }
  return nameMap;
}

// Re-exported for backward compatibility -- tests and any external code that
// imported `sendWithRetry` from `executor.js` before it moved to `httpClient.js`.
export { sendWithRetry };

export const DEFAULT_MAX_RESPONSE_CHARS = 100_000;
const MIN_RESPONSE_CHARS = JSON.stringify({ truncated: true, totalChars: Number.MAX_SAFE_INTEGER, preview: '', hint: 'Use fields and page_size_ to shrink the response.' }).length;

function truncateResponse(text: string, maxChars: number, definition: Pick<McpToolDefinition, 'inputSchema'>): string {
  const properties = definition.inputSchema?.properties ?? {};
  const suggestions = [
    properties.fields ? 'fields' : undefined,
    properties['page[size]'] || properties.page_size_ ? 'page_size_' : undefined,
  ].filter(Boolean);
  const hint = suggestions.length ? `Use ${suggestions.join(' and ')} to shrink the response.` : 'Narrow the query to shrink the response.';
  const codePoints = Array.from(text);
  // Keep the untrusted-content notice on the envelope when the cut text carried markers.
  const notice = containsUntrustedMarker(text) ? { _notice: UNTRUSTED_CONTENT_NOTICE } : {};
  const envelopeFor = (count: number) => JSON.stringify({ truncated: true, totalChars: text.length, preview: codePoints.slice(0, count).join(''), hint, ...notice });
  // The envelope only grows with the preview, so a binary search finds the
  // largest fitting preview without re-stringifying the whole text per code point.
  let low = 0;
  let high = codePoints.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (envelopeFor(mid).length <= maxChars) low = mid;
    else high = mid - 1;
  }
  return envelopeFor(low);
}

/** Applies the executor's text-size cap to a composed response. */
export function capToolResponseText(text: string, maxChars: number, definition: Pick<McpToolDefinition, 'inputSchema'>): string {
  if (text.length <= maxChars) return text;
  return refitTruncationEnvelope(text, maxChars) ?? truncateResponse(text, maxChars, definition);
}

/**
 * Shrinks the preview of an existing truncation envelope instead of wrapping it
 * again: untrusted-content annotation runs after the executor's cap and can push
 * the envelope back over it. Keeps the original `totalChars`.
 */
function refitTruncationEnvelope(text: string, maxChars: number): string | undefined {
  let envelope: { truncated?: unknown; preview?: unknown; totalChars?: unknown };
  try { envelope = JSON.parse(text); } catch { return undefined; }
  if (!envelope || typeof envelope !== 'object' || envelope.truncated !== true
    || typeof envelope.preview !== 'string' || typeof envelope.totalChars !== 'number') return undefined;
  // A marked preview is one untrusted span: cut inside it and keep the wrapper intact.
  const wrapped = envelope.preview.startsWith(OPEN) && envelope.preview.endsWith(CLOSE);
  const inner = wrapped ? envelope.preview.slice(OPEN.length, envelope.preview.length - CLOSE.length) : envelope.preview;
  const codePoints = Array.from(inner);
  const cut = (count: number) => codePoints.slice(0, count).join('');
  const fit = (count: number) => JSON.stringify({ ...envelope, preview: wrapped ? `${OPEN}${cut(count)}${CLOSE}` : cut(count) });
  if (fit(0).length > maxChars) return undefined;
  let low = 0;
  let high = codePoints.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (fit(mid).length <= maxChars) low = mid;
    else high = mid - 1;
  }
  return fit(low);
}

/** Parses the response text cap from the entry-point environment. */
export function parseMaxResponseChars(value: string | undefined): number {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= MIN_RESPONSE_CHARS
    ? parsed
    : DEFAULT_MAX_RESPONSE_CHARS;
}

/**
 * Builds the enum-guard targets for a Work Item write tool, or `null` if
 * `definition` isn't one of the (small, explicit) set of tools the guard
 * covers. See `guards.ts` for what's validated and why.
 */
/**
 * @param item - One JSON:API resource object from a write body.
 * @returns Its attributes; an empty object when it only writes relationships
 *   (so user references are still checked); null when it writes neither.
 */
function writtenAttributes(item: any): Record<string, unknown> | null {
  if (item?.attributes && typeof item.attributes === 'object') return item.attributes;
  return item?.relationships && typeof item.relationships === 'object' ? {} : null;
}

/**
 * Builds the status-guard targets for a write that sets `attributes.status`
 * directly, or `null` when the guard does not apply: no covered route or no
 * string status in the body, or a `changeTypeTo` (new workflow, validated by the
 * enum guard). A request-level `workflowAction` does not exempt a body status:
 * the caller checks that combination. Covers Work Items, Test
 * Runs and Documents; see `checkStatusTransitions` for the verdict per resource.
 */
function buildStatusGuardTargets(
  definition: McpToolDefinition,
  validatedArgs: JsonObject,
  nameMap: Record<string, string>,
  requestBodyData: any
): StatusGuardTarget[] | null {
  if (definition.method.toLowerCase() !== 'patch') return null;
  const items: unknown[] = Array.isArray(requestBodyData?.data)
    ? requestBodyData.data
    : requestBodyData?.data ? [requestBodyData.data] : [];
  const statusOf = (item: any): string | undefined =>
    typeof item?.attributes?.status === 'string' && item.attributes.status ? item.attributes.status : undefined;
  const projectId = readArg(validatedArgs, 'projectId', nameMap);
  const fallback = typeof projectId === 'string' ? projectId : undefined;
  const template = definition.pathTemplate;
  const targets: StatusGuardTarget[] = [];

  if (template === '/projects/{projectId}/workitems/{workItemId}' || template === '/projects/{projectId}/testruns/{testRunId}') {
    const resource = template.endsWith('{workItemId}') ? 'workitem' : 'testrun';
    const id = readArg(validatedArgs, resource === 'workitem' ? 'workItemId' : 'testRunId', nameMap);
    const status = statusOf(items[0]);
    // changeTypeTo moves the item to another workflow; the enum guard validates the status against the destination type.
    const changeTypeTo = readArg(validatedArgs, 'changeTypeTo', nameMap);
    if (typeof changeTypeTo === 'string' && changeTypeTo) return null;
    if (fallback && typeof id === 'string' && status) targets.push({ resource, projectId: fallback, id, status });
  } else if (template === '/projects/{projectId}/spaces/{spaceId}/documents/{documentName}') {
    const spaceId = readArg(validatedArgs, 'spaceId', nameMap);
    const id = readArg(validatedArgs, 'documentName', nameMap);
    const status = statusOf(items[0]);
    if (fallback && typeof spaceId === 'string' && typeof id === 'string' && status) {
      targets.push({ resource: 'document', projectId: fallback, spaceId, id, status });
    }
  } else if (template === '/projects/{projectId}/workitems' || template === '/all/workitems' || template === '/projects/{projectId}/testruns') {
    const resource = template.endsWith('/testruns') ? 'testrun' : 'workitem';
    for (const item of items) {
      const id = (item as any)?.id;
      const status = statusOf(item);
      if (typeof id !== 'string' || !status) continue;
      const split = splitWorkItemId(id, template === '/all/workitems' ? undefined : fallback);
      if (split) targets.push({ resource, projectId: split.projectId, id: split.workItemId, status });
    }
  }
  return targets.length > 0 ? targets : null;
}

function buildWorkItemEnumTargets(
  definition: McpToolDefinition,
  validatedArgs: JsonObject,
  nameMap: Record<string, string>,
  requestBodyData: any
): WorkItemEnumCheckTarget[] | null {
  const method = definition.method.toLowerCase();
  const dataItems: unknown[] = Array.isArray(requestBodyData?.data)
    ? requestBodyData.data
    : requestBodyData?.data
      ? [requestBodyData.data]
      : [];
  if (dataItems.length === 0) return null;

  // patchWorkItem: single existing item, projectId + workItemId are path params.
  if (method === 'patch' && definition.pathTemplate === '/projects/{projectId}/workitems/{workItemId}') {
    const projectId = readArg(validatedArgs, 'projectId', nameMap);
    const workItemId = readArg(validatedArgs, 'workItemId', nameMap);
    const attributes = writtenAttributes(dataItems[0]);
    const relationships = (dataItems[0] as any)?.relationships;
    if (typeof projectId !== 'string' || typeof workItemId !== 'string' || !attributes) return null;
    const changeTypeTo = readArg(validatedArgs, 'changeTypeTo', nameMap);
    // Polarion changes the workflow when this action changes an item's type.
    // Status options therefore belong to the destination type, not the current item.
    if (typeof changeTypeTo === 'string' && changeTypeTo) {
      return [{ projectId, type: changeTypeTo, attributes, relationships }];
    }
    return [{ projectId, workItemId, attributes, relationships }];
  }

  // postWorkItems: bulk create, new items -- no workItemId yet, resolve options by attributes.type.
  if (method === 'post' && definition.pathTemplate === '/projects/{projectId}/workitems') {
    const projectId = readArg(validatedArgs, 'projectId', nameMap);
    if (typeof projectId !== 'string') return null;
    const targets: WorkItemEnumCheckTarget[] = [];
    for (const item of dataItems) {
      const attributes = (item as any)?.attributes;
      const relationships = (item as any)?.relationships;
      const type = attributes?.type;
      if (attributes && typeof attributes === 'object' && typeof type === 'string') {
        targets.push({ projectId, type, attributes, relationships });
      }
    }
    return targets.length > 0 ? targets : null;
  }

  // patchWorkItems (project-scoped) / patchAllWorkItems (global): bulk update of existing
  // items. Each item's `id` is the full "PROJECT/WORKITEMID" composite; fall back to the
  // tool's own `projectId` param (project-scoped variant only) if an id has no '/' in it.
  const isBulkPatch =
    (method === 'patch' && definition.pathTemplate === '/projects/{projectId}/workitems') ||
    (method === 'patch' && definition.pathTemplate === '/all/workitems');
  if (isBulkPatch) {
    const fallbackProjectId = readArg(validatedArgs, 'projectId', nameMap);
    const targets: WorkItemEnumCheckTarget[] = [];
    for (const item of dataItems) {
      const id = (item as any)?.id;
      const attributes = writtenAttributes(item);
      const relationships = (item as any)?.relationships;
      if (typeof id !== 'string' || !attributes) continue;
      const split = splitWorkItemId(id, typeof fallbackProjectId === 'string' && definition.pathTemplate !== '/all/workitems' ? fallbackProjectId : undefined);
      if (split) targets.push({ projectId: split.projectId, workItemId: split.workItemId, attributes, relationships });
      else if (definition.pathTemplate === '/all/workitems') targets.push({
        projectId: '', workItemId: id, attributes, relationships,
        unresolvedReason: `Cannot resolve global patchWorkItems id '${id}': ids must include their project prefix (for example 'PROJECT/WI-1'). Refusing the write.`,
      });
    }
    return targets.length > 0 ? targets : null;
  }

  return null;
}

/**
 * Runs the Work Item-specific user-reference guard over `targets`, stopping
 * at the first failure. The enum-field guard (`checkWorkItemsEnumFields`) is
 * called directly at the STEP 7a call site instead of through a wrapper.
 * The custom-field-key guard sits BETWEEN these two steps in the actual
 * write flow but is resource-type-generic, not Work-Item-specific, so it's
 * built and run separately via
 * {@link buildCustomFieldKeyTargets}/`checkResourceCustomFieldKeys` -- that
 * split is what lets it also cover Documents, Plans, Collections, Test
 * Runs, and Test Records.
 */
async function runWorkItemUserReferenceGuard(
  targets: WorkItemEnumCheckTarget[],
  requestContext: { baseUrl: string; headers: Record<string, string>; rejectUnauthorized: boolean },
  sendOpts: SendWithRetryOpts | undefined
): Promise<EnumGuardResult> {
  for (const target of targets) {
    const userResult = await checkWorkItemUserReferences(target.relationships, requestContext, sendOpts);
    if (!userResult.ok) return userResult;
  }
  return { ok: true };
}

/** Human-readable resource-type label for custom-field-key guard error messages. */
const CUSTOM_FIELD_RESOURCE_LABELS: Record<string, string> = {
  workitems: 'Work Item',
  documents: 'Document',
  plans: 'Plan',
  collections: 'Collection',
  testruns: 'Test Run',
  testrecords: 'Test Record',
};

/**
 * One entry per custom-field-capable write tool: which resource type it
 * writes, and how to validate its custom field keys.
 * - `create`: bulk create (`data` is always an array for every `post*`
 *   tool here) -- validated project- and type-scoped, per item.
 * - `update-single`: one existing instance -- validated instance-scoped,
 *   using the tool's own already-resolved `urlPath` (no id-parsing needed).
 * - `update-bulk`: many existing instances by composite id in the body --
 *   validated instance-scoped per item, using `bulkInstancePath` to turn
 *   the item's own `"a/b/..."` id into the same instance path shape
 *   `update-single` would have used for that one item. `bulkIdSegments` is
 *   the expected split length; an id that doesn't match sets
 *   `unresolvedReason` on that item's target instead of skipping it, so an
 *   item with a candidate custom field but an unparsable id still fails
 *   closed rather than silently going unchecked.
 */
interface CustomFieldToolSpec {
  method: string;
  pathTemplate: string;
  resourceType: string;
  mode: 'create' | 'update-single' | 'update-bulk';
  /** Whether this resource type has a subtype concept (`attributes.type`, e.g. Work Item/Document/Test Run). False for Plan/Collection/Test Record -- their create lookup omits targetType, and `attributes.type` (if a custom field happened to be named that) is never misread as a subtype. */
  typed: boolean;
  bulkIdSegments?: number;
  bulkInstancePath?: (segments: string[]) => string;
}

const CUSTOM_FIELD_TOOL_SPECS: CustomFieldToolSpec[] = [
  { method: 'post', pathTemplate: '/projects/{projectId}/workitems', resourceType: 'workitems', mode: 'create', typed: true },
  { method: 'patch', pathTemplate: '/projects/{projectId}/workitems/{workItemId}', resourceType: 'workitems', mode: 'update-single', typed: true },
  {
    method: 'patch', pathTemplate: '/projects/{projectId}/workitems', resourceType: 'workitems', mode: 'update-bulk', typed: true, bulkIdSegments: 2,
    bulkInstancePath: (s) => `/projects/${encodeSegment(s[0])}/workitems/${encodeSegment(s[1])}`,
  },
  {
    method: 'patch', pathTemplate: '/all/workitems', resourceType: 'workitems', mode: 'update-bulk', typed: true, bulkIdSegments: 2,
    bulkInstancePath: (s) => `/projects/${encodeSegment(s[0])}/workitems/${encodeSegment(s[1])}`,
  },
  { method: 'post', pathTemplate: '/projects/{projectId}/spaces/{spaceId}/documents', resourceType: 'documents', mode: 'create', typed: true },
  { method: 'patch', pathTemplate: '/projects/{projectId}/spaces/{spaceId}/documents/{documentName}', resourceType: 'documents', mode: 'update-single', typed: true },
  { method: 'post', pathTemplate: '/projects/{projectId}/plans', resourceType: 'plans', mode: 'create', typed: false },
  { method: 'patch', pathTemplate: '/projects/{projectId}/plans/{planId}', resourceType: 'plans', mode: 'update-single', typed: false },
  { method: 'post', pathTemplate: '/projects/{projectId}/collections', resourceType: 'collections', mode: 'create', typed: false },
  { method: 'patch', pathTemplate: '/projects/{projectId}/collections/{collectionId}', resourceType: 'collections', mode: 'update-single', typed: false },
  { method: 'post', pathTemplate: '/projects/{projectId}/testruns', resourceType: 'testruns', mode: 'create', typed: true },
  { method: 'patch', pathTemplate: '/projects/{projectId}/testruns/{testRunId}', resourceType: 'testruns', mode: 'update-single', typed: true },
  {
    method: 'patch', pathTemplate: '/projects/{projectId}/testruns', resourceType: 'testruns', mode: 'update-bulk', typed: true, bulkIdSegments: 2,
    bulkInstancePath: (s) => `/projects/${encodeSegment(s[0])}/testruns/${encodeSegment(s[1])}`,
  },
  { method: 'post', pathTemplate: '/projects/{projectId}/testruns/{testRunId}/testrecords', resourceType: 'testrecords', mode: 'create', typed: false },
  {
    method: 'patch', pathTemplate: '/projects/{projectId}/testruns/{testRunId}/testrecords/{testCaseProjectId}/{testCaseId}/{iteration}',
    resourceType: 'testrecords', mode: 'update-single', typed: false,
  },
  {
    method: 'patch', pathTemplate: '/projects/{projectId}/testruns/{testRunId}/testrecords', resourceType: 'testrecords', mode: 'update-bulk', typed: false, bulkIdSegments: 5,
    bulkInstancePath: (s) =>
      `/projects/${encodeSegment(s[0])}/testruns/${encodeSegment(s[1])}/testrecords/${encodeSegment(s[2])}/${encodeSegment(s[3])}/${encodeSegment(s[4])}`,
  },
];

// Exported so a test can assert every entry resolves to a real generated tool
// with a matching method/pathTemplate -- src/tools.ts is regenerated from
// Polarion's OpenAPI spec (npm run regenerate), and a future spec change to
// any of these paths would otherwise silently disable custom-field-key
// protection for that tool with an all-green test suite.
export { CUSTOM_FIELD_TOOL_SPECS };

/**
 * Builds the custom-field-key guard targets for a write tool, or `null` if
 * `definition` isn't one of the tools {@link CUSTOM_FIELD_TOOL_SPECS} covers.
 * `urlPath` is the tool's already-resolved request path (path params
 * substituted, computed earlier in STEP 3) -- reused directly as the
 * instance path for `update-single` tools, so no separate id-parsing is
 * needed for the single-item case.
 */
function buildCustomFieldKeyTargets(
  definition: McpToolDefinition,
  validatedArgs: JsonObject,
  nameMap: Record<string, string>,
  requestBodyData: any,
  urlPath: string
): CustomFieldKeyCheckTarget[] | null {
  const method = definition.method.toLowerCase();
  const spec = CUSTOM_FIELD_TOOL_SPECS.find((s) => s.method === method && s.pathTemplate === definition.pathTemplate);
  if (!spec) return null;

  const dataItems: unknown[] = Array.isArray(requestBodyData?.data)
    ? requestBodyData.data
    : requestBodyData?.data
      ? [requestBodyData.data]
      : [];
  if (dataItems.length === 0) return null;

  const label = CUSTOM_FIELD_RESOURCE_LABELS[spec.resourceType] ?? spec.resourceType;

  if (spec.mode === 'create') {
    const projectId = readArg(validatedArgs, 'projectId', nameMap);
    if (typeof projectId !== 'string') return null;
    const targets: CustomFieldKeyCheckTarget[] = [];
    for (const item of dataItems) {
      const attributes = (item as any)?.attributes;
      if (!attributes || typeof attributes !== 'object') continue;
      const type = spec.typed && typeof attributes.type === 'string' ? attributes.type : undefined;
      targets.push({
        resourceType: spec.resourceType,
        projectId,
        type,
        attributes,
        scopeLabel: type ? `a new '${type}' ${label} in ${projectId}` : `a new ${label} in ${projectId}`,
      });
    }
    return targets.length > 0 ? targets : null;
  }

  if (spec.mode === 'update-single') {
    const attributes = (dataItems[0] as any)?.attributes;
    if (!attributes || typeof attributes !== 'object') return null;
    return [{
      resourceType: spec.resourceType,
      attributes,
      instancePath: urlPath,
      scopeLabel: `${label} '${urlPath}'`,
    }];
  }

  // update-bulk: resolve each item's own instance path from its composite id.
  // Work Items get the same "PROJECT/WORKITEMID (or bare id, falling back to
  // the tool's own projectId)" handling as the enum guard (splitWorkItemId),
  // so the two guards agree on which items are resolvable instead of one
  // silently covering an item the other doesn't. An id that still can't be
  // resolved sets `unresolvedReason` instead of being skipped -- the target
  // is still built (unless attributes itself is unusable), so the guard
  // fails closed rather than silently omitting that item's validation.
  const bulkFallbackProjectId = spec.resourceType === 'workitems' ? readArg(validatedArgs, 'projectId', nameMap) : undefined;
  const targets: CustomFieldKeyCheckTarget[] = [];
  for (const item of dataItems) {
    const id = (item as any)?.id;
    const attributes = (item as any)?.attributes;
    if (typeof id !== 'string' || !attributes || typeof attributes !== 'object') continue;

    let instancePath: string | undefined;
    if (spec.resourceType === 'workitems') {
      const split = splitWorkItemId(id, typeof bulkFallbackProjectId === 'string' ? bulkFallbackProjectId : undefined);
      if (split) instancePath = `/projects/${encodeSegment(split.projectId)}/workitems/${encodeSegment(split.workItemId)}`;
    } else {
      const segments = id.split('/');
      if (segments.length === spec.bulkIdSegments) instancePath = spec.bulkInstancePath!(segments);
    }

    targets.push({
      resourceType: spec.resourceType,
      attributes,
      instancePath,
      unresolvedReason: instancePath
        ? undefined
        : `Cannot resolve ${label} '${id}' to validate its custom field keys -- unexpected id format. Refusing the write rather than silently skipping validation for this item.`,
      scopeLabel: `${label} '${id}'`,
    });
  }
  return targets.length > 0 ? targets : null;
}

/**
 * Polarion's multipart/form-data endpoints (attachments, icons, avatar,
 * Word/Excel import) each expect a different set of form field names, but the
 * OpenAPI generator collapses them all into a single JSON-string `requestBody`
 * param (see docs/openapi-and-generation.md), documented per-tool in plain
 * English (e.g. "Attachment metadata and file data", "'file' ... and
 * 'parameters'"). This parses that JSON and maps its top-level keys onto real
 * multipart fields using the field names Polarion's spec actually uses (verified
 * against the official OpenAPI spec's per-operation `multipart/form-data` schemas):
 * - "resource": JSON object metadata -> a JSON-stringified part, deliberately
 *   sent WITHOUT an explicit Content-Type -- Polarion's server-side
 *   `ResourceContentProcessor` (the handler behind `postWorkItemAttachments` and
 *   every other `post*Attachments`/`postGlobalIcons`/`postProjectIcons` bulk-create
 *   tool, plus every `patch*Attachment` replace-content tool, all of which use a
 *   "resource" part) reads it via Jersey's `FormDataBodyPart.getValue()`, which
 *   throws `IllegalStateException: Media type is not text/plain.` for any part
 *   whose Content-Type isn't `text/plain` -- confirmed live against a stock
 *   Polarion 2606 instance (server log: `ResourceContentProcessor.lambda$0` ->
 *   `FormDataBodyPart.getValue()`; live-retested the same request with the
 *   Content-Type omitted and got a real `201 Created`). Leaving the
 *   `contentType` option unset makes the `form-data` package omit the
 *   Content-Type header on that part entirely (not send `text/plain`
 *   explicitly); per RFC 2046 §5.1 (and Jersey's own `BodyPart` default), a
 *   part with no Content-Type is treated as `text/plain` by the receiver,
 *   which is what `getValue()` requires. NOT independently confirmed for
 *   `importExcelTestResults` (also uses a "resource" part, but on a different
 *   controller family -- test runs, not attachments) -- grouped here rather
 *   than kept a special case since it shares the exact same field name and
 *   JSON-metadata shape as every attachment/icon tool above.
 * - "parameters": JSON object metadata for `importWordDocument` only -- kept
 *   with an explicit `application/json` Content-Type (unchanged from before
 *   this fix). Deliberately NOT merged with "resource" above: it's read by a
 *   different controller (document import, not `ResourceContentProcessor`)
 *   that could plausibly bind it as a typed DTO via a JSON `MessageBodyReader`
 *   rather than `getValue()`, which would need `application/json` to resolve
 *   -- i.e. the opposite fix. Not live-tested either way; left as-is rather
 *   than guessed at.
 * - "files": an array of base64-encoded file contents -> one binary part per entry
 *   (all `post*Attachments`/`postGlobalIcons`/`postProjectIcons` bulk-create tools).
 * - "file"/"content": a single base64-encoded file content -> one binary part
 *   ("file" for `importWordDocument`/`importExcelTestResults`; "content" for every
 *   `patch*Attachment` replace-content tool and `updateAvatar`).
 * - anything else: strings pass through as plain fields; objects/arrays as
 *   JSON-stringified parts with an explicit `application/json` Content-Type
 *   (kept as before -- no currently-known multipart tool's field-name shape
 *   reaches this branch, so it's left unverified/unchanged rather than
 *   guessed at).
 */
/**
 * Decodes a file sent as base64 (standard or URL-safe alphabet).
 *
 * @param value - The encoded file.
 * @param label - Where it came from, for the error message.
 * @returns The file bytes.
 * @throws Error if the value is empty or not base64: Buffer.from() would
 *   otherwise silently turn plain text into garbage bytes and upload them.
 */
function decodeBase64File(value: string, label: string): Buffer {
  const compact = value.replace(/\s+/g, '');
  if (!compact || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(compact) || compact.replace(/=+$/, '').length % 4 === 1) {
    throw new Error(`${label} must be the file content encoded as base64`);
  }
  return Buffer.from(compact, compact.includes('-') || compact.includes('_') ? 'base64url' : 'base64');
}

function buildMultipartFormData(requestBody: unknown, attachment = false, maxFileBytes = DEFAULT_UPLOAD_MAX_BYTES): FormData {
  // Attachments are decoded for the size check and again for the form; decode each payload once.
  const decoded = new Map<string, Buffer>();
  const decode = (value: string, label: string): Buffer => {
    let bytes = decoded.get(value);
    if (!bytes) { bytes = decodeBase64File(value, label); decoded.set(value, bytes); }
    return bytes;
  };
  let parsed: unknown = requestBody;
  if (typeof requestBody === 'string') {
    try {
      parsed = JSON.parse(requestBody);
    } catch {
      throw new Error(
        'requestBody for a multipart/form-data tool must be a JSON string, e.g. ' +
        '\'{"resource":{"data":[{"type":"...","attributes":{"fileName":"..."}}]},"files":["<base64>"]}\''
      );
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('requestBody for a multipart/form-data tool must decode to a JSON object of form field names');
  }

  if (attachment) {
    const body = parsed as JsonObject;
    const files = body.files ?? body.file ?? body.content;
    const values = Array.isArray(files) ? files : files === undefined ? [] : [files];
    if (!values.length) throw new Error('Attachment upload requires a file part.');
    for (const [index, value] of values.entries()) {
      if (typeof value !== 'string') throw new Error(`requestBody.files[${index}] must be a base64-encoded string`);
      if (!value.trim()) throw new Error('Attachment file must not be empty; provide base64 content.');
      if (decode(value, 'Attachment file').length > maxFileBytes) throw new Error(`Attachment file exceeds the ${describeByteLimit(maxFileBytes)} limit.`);
    }
  }

  // Name each file part after its attachment, so Polarion never falls back to "file-0".
  const fileNames: unknown[] = Array.isArray((parsed as JsonObject).resource?.data)
    ? (parsed as JsonObject).resource.data.map((item: any) => item?.attributes?.fileName)
    : [];
  const partName = (index: number, fallback: string) => (typeof fileNames[index] === 'string' && fileNames[index]) || fallback;

  const form = new FormData();
  for (const [key, rawValue] of Object.entries(parsed as JsonObject)) {
    if (rawValue === undefined || rawValue === null) continue;
    // Models mix up one file and a list of one: accept both shapes.
    let value: unknown = rawValue;
    if (key === 'files' && typeof value === 'string') value = [value];
    if ((key === 'file' || key === 'content') && Array.isArray(value) && value.length === 1) value = value[0];
    if ((key === 'files' && !Array.isArray(value)) || ((key === 'file' || key === 'content') && typeof value !== 'string')) {
      throw new Error(`requestBody.${key} must be ${key === 'files' ? 'a list of base64-encoded files' : 'one base64-encoded file'}`);
    }

    if (key === 'resource' && typeof value === 'object') {
      form.append(key, JSON.stringify(value));
    } else if (key === 'parameters' && typeof value === 'object') {
      form.append(key, JSON.stringify(value), { contentType: 'application/json' });
    } else if (key === 'files' && Array.isArray(value)) {
      value.forEach((item, index) => {
        if (typeof item !== 'string') {
          throw new Error(`requestBody.files[${index}] must be a base64-encoded string, got ${typeof item}`);
        }
        form.append('files', decode(item, `requestBody.files[${index}]`), { filename: partName(index, `file-${index}`) });
      });
    } else if ((key === 'file' || key === 'content') && typeof value === 'string') {
      form.append(key, decode(value, `requestBody.${key}`), { filename: partName(0, key) });
    } else if (typeof value === 'string') {
      form.append(key, value);
    } else {
      // No currently-known multipart tool hits this branch (see the field-name
      // list above) -- kept conservative/unchanged (explicit JSON content-type)
      // since it's unverified, unlike "resource"/"parameters" below.
      form.append(key, JSON.stringify(value), { contentType: 'application/json' });
    }
  }
  return form;
}

/**
 * Stand-in for the dry_run preview when the real request body is a FormData
 * stream (JSON.stringify on it yields `{}`, hiding everything useful). Mirrors
 * the fields buildMultipartFormData() would send, but replaces base64 file
 * payloads with their decoded byte length so previews stay short and never
 * echo raw binary data back to the caller.
 */
function summarizeMultipartForPreview(requestBody: unknown): unknown {
  let parsed: unknown = requestBody;
  if (typeof requestBody === 'string') {
    try {
      parsed = JSON.parse(requestBody);
    } catch {
      return requestBody;
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return parsed;

  const summary: JsonObject = {};
  const fileNames = Array.isArray((parsed as JsonObject).resource?.data) ? (parsed as JsonObject).resource.data.map((item: any) => item?.attributes?.fileName) : [];
  const describe = (item: unknown, index: number, fallback: string) => {
    const fileName = typeof fileNames[index] === 'string' ? fileNames[index] : fallback;
    return typeof item === 'string' ? { fileName, size: Buffer.from(item, 'base64').length, mimeType: mimeTypeForFile(fileName) } : '<invalid file>';
  };
  for (const [key, value] of Object.entries(parsed as JsonObject)) {
    if (key === 'files' && (Array.isArray(value) || typeof value === 'string')) {
      summary[key] = (Array.isArray(value) ? value : [value]).map((item, index) => describe(item, index, `file-${index}`));
    } else if ((key === 'file' || key === 'content') && typeof value === 'string') {
      summary[key] = describe(value, 0, key);
    } else {
      summary[key] = value;
    }
  }
  return summary;
}

/**
 * Attributes also accept null (see nullableAttributes), which turns their type
 * error into a union error; report the original branch's message instead.
 */
function issueBranch(issue: ZodIssue): ZodIssue | undefined {
  if (issue.code !== 'invalid_union') return undefined;
  const last = issue.errors.at(-1)?.[0];
  return last?.code === 'invalid_type' && last.expected === 'null' ? issue.errors[0]?.[0] : undefined;
}
const issueCode = (issue: ZodIssue): string => issueBranch(issue)?.code ?? issue.code;
const issueMessage = (issue: ZodIssue): string => issueBranch(issue)?.message ?? issue.message;

/**
 * Execute an API tool (main entry point for API operations)
 *
 * This is the main orchestrator function that:
 * 1. Validates input arguments against JSON Schema
 * 2. Constructs the HTTP request (URL, headers, body)
 * 3. Applies authentication/security
 * 4. Executes the request
 * 5. Formats the response
 *
 * @param toolName - Name of the tool to execute (e.g., "getWorkItem")
 * @param definition - Complete tool definition from OpenAPI spec
 * @param toolArgs - Arguments provided by AI assistant (may use sanitized names)
 * @param allSecuritySchemes - Available authentication methods from OpenAPI spec
 * @param sendOpts - Forwarded to {@link sendWithRetry} (and to the enum guard's own
 *   lookups); production call sites omit this and get the real axios client with
 *   production pacing/retry defaults. Tests use it to inject a fake httpClient and
 *   near-zero pacing/backoff/delays.
 * @returns Formatted API response or error message
 */
// Stryker disable all: keep the executor baseline practical; mutate the guarded HTTP dispatch path below.
export async function executeApiTool(
  toolName: string,
  definition: McpToolDefinition,
  toolArgs: JsonObject,
  allSecuritySchemes: Record<string, any>,
  sendOpts?: SendWithRetryOpts,
  maxResponseChars = DEFAULT_MAX_RESPONSE_CHARS,
  apiBaseUrl = API_BASE_URL,
  verifyWrites = true,
  limits: WriteLimits = {}
): Promise<CallToolResult> {
  let requestFacts = '';
  try {
    // ===== STEP 0: Strip dry_run before validation =====
    // Always stripped, regardless of whether the regenerated schema already
    // advertises `dry_run` — so Zod validation never rejects it during any
    // transition period, and it never leaks into `validatedArgs` sent to Polarion.
    const isMutating = MUTATING_METHODS.has(definition.method.toLowerCase());
    const argsForValidation: JsonObject = (typeof toolArgs === 'object' && toolArgs !== null) ? { ...toolArgs } : {};
    // Models often send booleans as strings; an unreadable value must never
    // fall through to the real (possibly irreversible) write.
    const rawDryRun = argsForValidation.dry_run;
    delete argsForValidation.dry_run;
    const hasExpectedUpdated = supportsExpectedUpdated(definition) && Object.hasOwn(argsForValidation, 'expected_updated');
    const expectedUpdated = argsForValidation.expected_updated;
    if (hasExpectedUpdated) {
      delete argsForValidation.expected_updated;
      if (!validExpectedUpdated(expectedUpdated)) return { content: [{ type: 'text', text: `Invalid arguments for tool '${toolName}': expected_updated must be an ISO date-time string` }], isError: true };
    }
    const rawVerify = argsForValidation.verify;
    delete argsForValidation.verify;
    let dryRun: boolean | undefined;
    try { dryRun = normalizeDryRun(rawDryRun); }
    catch { return { content: [{ type: 'text', text: `Invalid arguments for tool '${toolName}': dry_run must be true or false` }], isError: true }; }
    sendOpts = { ...sendOpts, egress: { tool: toolName, apiBaseUrl, body: undefined, dryRun: dryRun === true } };
    let verify: boolean | undefined;
    try { verify = normalizeDryRun(rawVerify); }
    catch { return { content: [{ type: 'text', text: `Invalid arguments for tool '${toolName}': verify must be true or false` }], isError: true }; }

    // Validation runs against the original schema, whose keys are the
    // original names; a sanitized name would otherwise be stripped by Zod.
    const nameMap = nameMapFor(definition);
    for (const [safe, original] of Object.entries(nameMap)) {
      if (safe in argsForValidation && !(original in argsForValidation)) {
        argsForValidation[original] = argsForValidation[safe];
        delete argsForValidation[safe];
      }
    }
    // Models send numbers as strings and numeric ids as numbers; convert the
    // unambiguous cases for top-level parameters instead of refusing them.
    for (const [key, prop] of Object.entries((definition.inputSchema?.properties ?? {}) as Record<string, { type?: string }>)) {
      const value = argsForValidation[key];
      if ((prop.type === 'number' || prop.type === 'integer') && typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value.trim())) {
        argsForValidation[key] = Number(value);
      } else if (prop.type === 'string' && typeof value === 'number' && Number.isFinite(value)) {
        argsForValidation[key] = String(value);
      }
    }

    // Zod drops unknown keys silently, so a misspelled `pageSize` would return
    // the unpaged default while the model believes it paged. Names starting
    // with "_" are protocol/client metadata and pass.
    const advertisedName = (original: string): string => Object.entries(nameMap).find(([, o]) => o === original)?.[0] ?? original;
    const knownKeys = Object.keys((definition.inputSchema?.properties ?? {}) as Record<string, unknown>);
    const unknownKeys = Object.keys(argsForValidation).filter(key => !knownKeys.includes(key) && !key.startsWith('_'));
    if (unknownKeys.length > 0) {
      const valid = [...knownKeys.map(advertisedName), ...(isMutating ? ['dry_run'] : [])].join(', ');
      return {
        content: [{ type: 'text', text: `Invalid arguments for tool '${toolName}': unknown argument(s) ${unknownKeys.join(', ')}. Valid arguments: ${valid}` }],
        isError: true,
      };
    }

    let markdownConverted = false;
    if (isMutating && definition.requestBodyContentType && argsForValidation.requestBody !== undefined) {
      const multipart = definition.requestBodyContentType.toLowerCase().startsWith('multipart/form-data');
      let body: unknown = argsForValidation.requestBody;
      if (multipart && typeof body === 'string') {
        try { body = JSON.parse(body); } catch { /* Existing validation reports malformed JSON. */ }
      }
      const conversion = convertMarkdownRequestBody(body);
      markdownConverted = conversion.converted;
      argsForValidation.requestBody = multipart && typeof conversion.body !== 'string' ? JSON.stringify(conversion.body) : conversion.body;
    }

    // ===== STEP 1: Validate Arguments =====
    // Use Zod schema to ensure arguments match expected types
    let validatedArgs: JsonObject;
    try {
      const zodSchema = getZodSchemaFromJsonSchema(definition.inputSchema, toolName);
      validatedArgs = zodSchema.parse(argsForValidation) as JsonObject;
    } catch (error: unknown) {
      if (error instanceof ZodError) {
        // Format Zod validation errors for readability
        const validationErrorMessage = `Invalid arguments for tool '${toolName}': ${error.issues.map(e => `${[typeof e.path[0] === 'string' ? advertisedName(e.path[0]) : e.path[0], ...e.path.slice(1)].join('.')} (${issueCode(e)}): ${issueMessage(e)}`).join(', ')}`;
        return { content: [{ type: 'text', text: validationErrorMessage }], isError: true };
      } else {
        const errorMessage = error instanceof Error ? error.message : String(error);
        return { content: [{ type: 'text', text: `Internal error during validation setup: ${errorMessage}` }], isError: true };
      }
    }

    const conciseResponse = !isMutating && isConciseResponseFormat(validatedArgs);
    if (conciseResponse && validatedArgs.fields === undefined) {
      const defaultFields = conciseDefaultFields(toolName);
      if (defaultFields) validatedArgs.fields = defaultFields;
    }

    // ===== STEP 2: Prepare Request Components =====
    let urlPath = definition.pathTemplate; // e.g., "/projects/{projectId}/workitems/{workItemId}"
    const queryParams: Record<string, any> = {}; // e.g., { "page[size]": 10 }
    const download = isDownloadTool(definition);
    const headers: Record<string, string> = { 'Accept': download ? '*/*' : 'application/json' };
    let requestBodyData: any = undefined;

    // ===== STEP 3: Apply Parameters to Request =====
    // Process each parameter according to its type:
    // - path: Replace {paramName} in URL with value
    // - query: Add to URL query string
    // - header: Add to HTTP headers
    definition.executionParameters.forEach((param) => {
      // Read the argument value (handles name mapping)
      const value = readArg(validatedArgs, param.name, nameMap);

      // 🔧 FILTER OUT INVALID VALUES
      // Custom GPT sometimes sends empty strings, 'HEAD', or other invalid values for optional parameters
      // We skip these to avoid API errors
      if (typeof value !== 'undefined' && value !== null) {
        // Skip empty strings for optional parameters
        if (value === '' && param.in === 'query') {
          console.error(`[WARN] Skipping empty value for optional parameter '${param.name}'`);
          return;
        }

        // Skip invalid revision values (HEAD, empty string, etc.)
        if (param.in === 'query' && param.name === 'revision' && (value === '' || value === 'HEAD' || value === 'head')) {
          console.error(`[WARN] Skipping invalid revision value: '${value}'`);
          return;
        }

        if (param.in === 'path') {
          // An empty segment would silently address another endpoint
          // (getWorkItem with workItemId "" is the list call).
          if (String(value).trim() === '') {
            throw new Error(`Path parameter '${param.name}' must not be empty`);
          }
          // Path parameters: Replace placeholder in URL
          // Example: "/projects/{projectId}" -> "/projects/myproject"
          urlPath = urlPath.replace(`{${param.name}}`, encodeSegment(String(value)));
        }
        else if (param.in === 'query') {
          // Query parameters: Add to query string
          // Special handling for "fields" parameter which uses bracket notation
          if (param.name === 'fields' && typeof value === 'object' && value) {
            // Convert { workitems: "id,title" } to fields[workitems]=id,title
            for (const [k, val] of Object.entries(value as Record<string, string>)) {
              queryParams[`fields[${k}]`] = val;
            }
          } else {
            queryParams[param.name] = value;
          }
        }
        else if (param.in === 'header') {
          // Header parameters: Add to HTTP headers
          // Header names are converted to lowercase per HTTP specification
          headers[param.name.toLowerCase()] = String(value);
        }
      }
    });

    // Ensure all path parameters are resolved
    // If any {placeholders} remain, we're missing a required parameter
    if (urlPath.includes('{')) {
      throw new Error(`Failed to resolve path parameters: ${urlPath}`);
    }

    // Construct the full URL
    // Combine base URL (from config) with the path we built
    const requestUrl = apiBaseUrl ? `${apiBaseUrl}${urlPath}` : urlPath;

    // ===== STEP 4: Handle Request Body =====
    const requestBody = readArg(validatedArgs, 'requestBody', nameMap);
    let dryRunBodyPreview: unknown;
    if (definition.requestBodyContentType === 'multipart/form-data' && typeof requestBody === 'undefined' && isMutating) {
      throw new Error(`requestBody is required for '${toolName}': an upload needs the file and its metadata`);
    }
    if (definition.requestBodyContentType && typeof requestBody !== 'undefined') {
      if (definition.requestBodyContentType === 'multipart/form-data') {
        // Build a real multipart body with a boundary instead of sending the raw
        // JSON string with a bare "multipart/form-data" Content-Type (see #5) --
        // Polarion's parser can't make sense of that and rejects it with a
        // content-less 400 before any JSON:API validation runs.
        const form = buildMultipartFormData(requestBody, /attachments/i.test(definition.pathTemplate) && definition.method.toLowerCase() === 'post', limits.uploadMaxBytes);
        // A buffer, not the one-shot form stream: a retry must send the whole body again.
        requestBodyData = form.getBuffer();
        Object.assign(headers, form.getHeaders());
        dryRunBodyPreview = summarizeMultipartForPreview(requestBody);
      } else {
        requestBodyData = requestBody;
        if (definition.method.toLowerCase() === 'patch' && definition.pathTemplate === '/projects/{projectId}/workitems/{workItemId}' && readArg(validatedArgs, 'workflowAction', nameMap) && requestBodyData?.data && !Array.isArray(requestBodyData.data) && requestBodyData.data.attributes === undefined && requestBodyData.data.relationships === undefined) {
          requestBodyData = { ...requestBodyData, data: { ...requestBodyData.data, attributes: {} } };
        }
        headers['content-type'] = definition.requestBodyContentType;
        dryRunBodyPreview = requestBodyData;
      }
    }

    // ===== STEP 5: Apply Security/Authentication =====
    // Security requirements are defined in OpenAPI spec
    // Format: [ { "schemeA": [], "schemeB": ["scope1"] }, { "schemeC": [] } ]
    // Meaning: (schemeA AND schemeB) OR schemeC
    //
    // We try each requirement group until we find one where all schemes are available
    const appliedSecurity = definition.securityRequirements?.find(req => {
      // Check if all schemes in this requirement are available
      return Object.entries(req).every(([schemeName, _scopesArray]) => {
        const scheme = allSecuritySchemes[schemeName];
        if (!scheme) return false;

        // Polarion authenticates with a Bearer token only.
        if (scheme.type === 'http' && scheme.scheme?.toLowerCase() === 'bearer') {
          return !!getBearerToken();
        }

        return false;
      });
    });

    // ===== STEP 6: Actually Apply the Security =====
    // If we found matching security scheme(s), apply them to the request
    if (appliedSecurity) {
      // Apply each security scheme from this requirement (combined with AND)
      for (const [schemeName] of Object.entries(appliedSecurity)) {
        const scheme = allSecuritySchemes[schemeName];
        if (scheme?.type === 'http' && scheme.scheme?.toLowerCase() === 'bearer') {
          const token = getBearerToken();
          if (token) {
            headers['authorization'] = `Bearer ${token}`;
            console.error(`[INFO] Applied Bearer token for '${schemeName}'`);
          }
        }
      }
    }
    // Log warning if security is required but not available
    else if (definition.securityRequirements?.length > 0) {
      // Generate a readable representation of the security requirements
      const securityRequirementsString = definition.securityRequirements
        .map(req => {
          const parts = Object.entries(req)
            .map(([name, scopesArray]) => {
              const scopes = scopesArray as string[];
              if (scopes.length === 0) return name;
              return `${name} (scopes: ${scopes.join(', ')})`;
            })
            .join(' AND ');
          return `[${parts}]`;
        })
        .join(' OR ');

      console.error("[WARN] Tool '%s' requires security: %s, but no suitable credentials found.", logSafe(toolName), logSafe(securityRequirementsString));
      // Sending it anyway only earns a bare "No access token" from Polarion (or a DNS error when
      // API_BASE_URL is unset); say what to configure instead.
      return {
        content: [{
          type: 'text',
          text: `No Polarion token is configured for '${toolName}'. Set BEARER_TOKEN to a Polarion Personal Access Token (stdio and the REST wrapper), or send it as "Authorization: Bearer <token>" (Streamable HTTP).`,
        }],
        isError: true,
      };
    }

    // Stryker restore all
    // ===== STEP 7: Execute the HTTP Request =====
    // Prepare the axios request configuration
    const config: AxiosRequestConfig = {
      method: definition.method.toUpperCase(), // GET, POST, PATCH, DELETE, etc.
      url: requestUrl,
      params: queryParams, // Query string parameters
      headers: headers, // HTTP headers (including auth)
      ...(requestBodyData !== undefined && { data: requestBodyData }), // Request body (if applicable)
      // One byte over the cap is enough to refuse it without buffering more.
      ...(download ? { responseType: 'arraybuffer' as const, maxContentLength: MAX_DOWNLOAD_BYTES + 1 } : {}),
      httpsAgent: httpsAgent(shouldRejectUnauthorized()),
    };
    sendOpts.egress!.body = requestBodyData;
    checkProjectEgress(config, sendOpts.egress, true);
    // Appended to upstream errors that carry no body, so an empty 400 stays diagnosable. Names and sizes only: no credentials, no file content.
    const parts = dryRunBodyPreview && definition.requestBodyContentType === 'multipart/form-data'
      ? Object.entries(dryRunBodyPreview as Record<string, unknown>).map(([name, value]) => `${name}: ${name === 'files' || name === 'file' || name === 'content' ? JSON.stringify(value) : 'present'}`).join(', ')
      : '';
    requestFacts = `Method: ${definition.method.toUpperCase()}; path template: ${definition.pathTemplate}; content-type: ${definition.requestBodyContentType ?? 'none'}${parts ? `; multipart parts: ${parts}` : ''}`;

    // ===== STEP 7a: Pre-write guards (fail-closed validation) =====
    // Four independent checks, in this order (first failure blocks the write):
    // 1. Enum fields -- Work Item write tools only (patchWorkItem, postWorkItems,
    //    patchWorkItems, patchAllWorkItems).
    // 2. Status transitions -- direct `attributes.status` writes on Work Items,
    //    Test Runs and Documents (see checkStatusTransitions). In dry_run the
    //    refusal becomes a warning.
    // 3. Custom field keys -- every custom-field-capable resource type's create
    //    AND update tools (Work Items, Documents, Plans, Collections, Test Runs,
    //    Test Records).
    // 4. User references (assignee/votes/watches) -- Work Item write tools only.
    // See guards.ts for exactly what's validated and what's an explicit,
    // documented follow-up (categories, module/linkedRevisions existence).
    const guardRequestContext = { baseUrl: apiBaseUrl, headers, rejectUnauthorized: shouldRejectUnauthorized() };
    const warnings: string[] = [];

    const enumTargets = buildWorkItemEnumTargets(definition, validatedArgs, nameMap, requestBodyData);
    if (enumTargets) {
      const enumResult = await checkWorkItemsEnumFields(enumTargets, guardRequestContext, sendOpts);
      if (!enumResult.ok) {
        return { content: [{ type: 'text', text: `Write refused: ${enumResult.reason}` }], isError: true };
      }
    }

    const statusTargets = buildStatusGuardTargets(definition, validatedArgs, nameMap, requestBodyData);
    if (statusTargets) {
      const action = readArg(validatedArgs, 'workflowAction', nameMap);
      // An action plus a body status is still a direct status write: Polarion would not validate the status against the action.
      const statusResult: EnumGuardResult = typeof action === 'string' && action && limits.allowDirectStatusWrite !== true
        ? { ok: false, reason: `Status write refused: ${statusTargets[0].id}. Send either workflowAction or attributes.status, not both: the body status is not validated against the action. Remove attributes.status; the action sets the target status.` }
        : await checkStatusTransitions(statusTargets, guardRequestContext, sendOpts, { allowDirectStatusWrite: limits.allowDirectStatusWrite });
      if (!statusResult.ok) {
        if (dryRun) warnings.push(statusResult.reason);
        else return { content: [{ type: 'text', text: `Write refused: ${statusResult.reason}` }], isError: true };
      }
    }

    const customFieldKeyTargets = buildCustomFieldKeyTargets(definition, validatedArgs, nameMap, requestBodyData, urlPath);
    if (customFieldKeyTargets) {
      for (const target of customFieldKeyTargets) {
        const fieldKeyResult = await checkResourceCustomFieldKeys(target, guardRequestContext, sendOpts, undefined, dryRun ? warnings : undefined);
        if (!fieldKeyResult.ok) {
          if (dryRun) warnings.push(fieldKeyResult.reason);
          else return { content: [{ type: 'text', text: `Write refused: ${fieldKeyResult.reason}` }], isError: true };
        }
      }
    }

    if (enumTargets) {
      const userResult = await runWorkItemUserReferenceGuard(enumTargets, guardRequestContext, sendOpts);
      if (!userResult.ok) {
        return { content: [{ type: 'text', text: `Write refused: ${userResult.reason}` }], isError: true };
      }
    }

    if (hasExpectedUpdated && typeof expectedUpdated === 'string') {
      const document = definition.pathTemplate.includes('/documents/');
      const id = String(validatedArgs[document ? 'documentName' : 'workItemId']);
      const refusal = await checkExpectedUpdated(config, sendOpts, expectedUpdated, document, id);
      if (refusal) return { content: [{ type: 'text', text: refusal }], isError: true };
    }

    // dry_run on a mutating tool: return a preview of the request that would
    // be sent, without writing to Polarion. Runs after the guards, so a
    // preview never shows a write the real call would refuse. GET tools
    // ignore dry_run entirely and always execute live (nothing unsafe to preview).
    if (dryRun && isMutating) {
      let diff: unknown;
      if (definition.method.toLowerCase() === 'patch' && !isSingleResourceRoute(definition)) {
        warnings.push('Before/after diff skipped: this route addresses a collection, not a single resource.');
      } else if (definition.method.toLowerCase() === 'patch') {
        try {
          const before = await sendWithRetry({ ...config, method: 'GET', data: undefined, params: { ...config.params, workflowAction: undefined, changeTypeTo: undefined, ...readBackFields(definition) } }, sendOpts);
          if (!before.data?.data?.attributes || typeof before.data.data.attributes !== 'object') throw new Error('Read response has no attributes');
          const current = before.data.data.attributes;
          const proposed = requestBodyData?.data?.attributes ?? {};
          const changed = Object.keys(proposed).filter(key => JSON.stringify(current[key]) !== JSON.stringify(proposed[key]));
          const shown = changed.filter(key => key in current);
          // Query actions change status or type without naming them in the body, so show the current values.
          const { workflowAction: action, changeTypeTo } = config.params ?? {};
          if (action) shown.push('status');
          if (changeTypeTo) shown.push('type');
          diff = {
            before: Object.fromEntries(shown.map(key => [key, current[key]])),
            after: Object.fromEntries(changed.map(key => [key, proposed[key]])),
            ...(action || changeTypeTo ? { requested: { workflowAction: action, changeTypeTo } } : {}),
            ...(requestBodyData?.data?.relationships ? { note: 'Relationships are not diffed; see body.' } : {}),
          };
        } catch (error) {
          diff = { status: 'unavailable', reason: axios.isAxiosError(error) ? formatApiError(error) : error instanceof Error ? error.message : 'unknown error' };
        }
      }
      const preview = {
        method: config.method,
        path: urlPath,
        query: config.params,
        body: dryRunBodyPreview,
        warnings,
        ...(markdownConverted ? { note: 'Rich text converted from Markdown.' } : {}),
        ...(diff ? { diff } : {}),
      };
      const credentials = Object.entries(headers).filter(([key]) => !['accept', 'content-type'].includes(key.toLowerCase())).flatMap(([, value]) => [value, value.replace(/^(Bearer|Basic)\s+/i, '')]).filter(value => value.length > 3);
      for (const schemeName of Object.keys(appliedSecurity ?? {})) {
        const scheme = allSecuritySchemes[schemeName];
        if (scheme?.type === 'apiKey' && scheme.in === 'query' && typeof queryParams[scheme.name] === 'string') credentials.push(queryParams[scheme.name]);
      }
      let serializedPreview = JSON.stringify(preview);
      for (const credential of credentials) serializedPreview = serializedPreview.split(credential).join('[REDACTED]');
      const safePreview = JSON.parse(serializedPreview);
      return {
        content: [
          {
            type: 'text',
            text: `Dry run: no mutating request was sent to Polarion. Preview:\n${serializedPreview}`
          }
        ],
        // SDK clients throw if a tool that declares an outputSchema returns a
        // non-error result without structuredContent; the advertised schema is
        // lenient, so the preview itself can serve as the structured content.
        ...(definition.outputSchema ? { structuredContent: { dry_run: true, preview: safePreview } } : {}),
      };
    }

    // Log request info to stderr (doesn't affect MCP output)
    // All console.error() calls go to stderr, which is for logging
    // MCP protocol messages go to stdout
    console.error('[INFO] Executing tool "%s": %s %s', logSafe(toolName), logSafe(config.method), logSafe(config.url));

    // Execute the request with pacing + retry-with-backoff on 429/5xx
    let workflowTarget: string | undefined;
    const workflowAction = readArg(validatedArgs, 'workflowAction', nameMap);
    if (verifyWrites && verify !== false && typeof workflowAction === 'string' && definition.pathTemplate === '/projects/{projectId}/workitems/{workItemId}' && definition.method.toLowerCase() === 'patch') {
      try {
        const lookup = await sendWithRetry({ ...config, method: 'GET', url: `${requestUrl}/actions/getWorkflowActions`, data: undefined, params: { ...config.params, workflowAction: undefined, changeTypeTo: undefined, 'page[size]': 100 } }, sendOpts);
        const actions = lookup.data?.data;
        const match = Array.isArray(actions) ? actions.find((action: any) => action.nativeActionId === workflowAction) : undefined;
        if (typeof match?.targetStatus === 'string') workflowTarget = match.targetStatus;
      } catch { /* A failed lookup leaves the result uncertain, but must not block the write. */ }
    }
    // A retry would send the write without checking `updated` again.
    const response = await sendWithRetry(config, hasExpectedUpdated ? { ...sendOpts, maxRetries: 0 } : sendOpts);
    for (const target of enumTargets ?? []) {
      if (target.workItemId) invalidateWorkItemOptions(target.projectId, target.workItemId);
    }

    let verification: WriteVerification | undefined;
    if (isMutating) {
      const skipped = (reason: string): WriteVerification => ({ status: 'skipped', mismatches: [], uncertain: [], reason });
      const body = requestBodyData?.data;
      if (!verifyWrites || verify === false) verification = skipped('Verification disabled.');
      else if (!isVerifiableRoute(definition)) verification = skipped('This route cannot be verified automatically.');
      else {
        // Reads each written resource back; the original query params (apiKey auth) are kept.
        const read = async (target: VerifyTarget): Promise<Record<string, unknown>> => {
          try {
            const response = await sendWithRetry({ ...config, method: 'GET', url: target.url ?? requestUrl, data: undefined, params: { ...config.params, workflowAction: undefined, changeTypeTo: undefined, ...readBackFields(definition) } }, sendOpts);
            const attributes = response.data?.data?.attributes;
            if (!attributes || typeof attributes !== 'object') throw new Error('Read-back response has no attributes');
            return attributes;
          } catch (error) {
            throw new Error(axios.isAxiosError(error) ? formatApiError(error) : error instanceof Error ? error.message : 'unknown error', { cause: error });
          }
        };
        let targets: VerifyTarget[] | undefined;
        let unavailable: string | undefined;
        if (!Array.isArray(body) && definition.method.toLowerCase() === 'post') {
          unavailable = 'Create request body is not a list of work items.';
        } else if (!Array.isArray(body)) {
          targets = [{ label: '', attributes: body?.attributes, hasRelationships: Boolean(body?.relationships), ...(typeof workflowAction === 'string' ? { workflowAction, expectedStatus: workflowTarget } : {}) }];
        } else if (definition.method.toLowerCase() === 'patch') {
          const fallbackProject = readArg(validatedArgs, 'projectId', nameMap);
          targets = body.map((item: any): VerifyTarget => {
            const id = typeof item?.id === 'string' ? splitWorkItemId(item.id, typeof fallbackProject === 'string' ? fallbackProject : undefined) : null;
            return {
              label: String(item?.id ?? ''), attributes: item?.attributes, hasRelationships: Boolean(item?.relationships),
              ...(id ? { url: `${apiBaseUrl}/projects/${encodeSegment(id.projectId)}/workitems/${encodeSegment(id.workItemId)}` } : { problem: 'Updated resource identity unavailable' }),
            };
          });
        } else if (!Array.isArray(response.data?.data) || response.data.data.length !== body.length || response.data.data.some((item: any) => typeof item?.id !== 'string' || !item.id)) {
          unavailable = 'Create response does not contain an ID for each created work item.';
        } else {
          targets = body.map((item: any, index: number): VerifyTarget => {
            const id: string = response.data.data[index].id;
            return { label: id, url: `${requestUrl}/${encodeSegment(id.split('/').at(-1) ?? '')}`, attributes: item?.attributes, hasRelationships: Boolean(item?.relationships) };
          });
        }
        verification = targets?.length ? await verifyTargets(targets, read, limits.verifyMaxItems ?? DEFAULT_VERIFY_MAX_ITEMS, () => new Promise(resolve => setTimeout(resolve, 1500))) : skipped(unavailable ?? 'No resources to verify.');
      }
    }

    if (download) {
      const fileName = String(readArg(validatedArgs, 'attachmentId', nameMap) ?? readArg(validatedArgs, 'filename', nameMap) ?? '');
      return downloadResult(response.data, String(response.headers['content-type'] ?? ''), requestUrl, fileName);
    }

    // Stryker disable all: response formatting has focused tests; baseline targets guarded dispatch.
    // ===== STEP 8: Format the Response =====
    let responseText = '';
    // Populated alongside `responseText` for JSON bodies, and only surfaced in the
    // result (STEP 9) when this tool declared an `outputSchema` -- the MCP spec
    // requires `structuredContent` to accompany a result whenever the tool's
    // definition carries one, so schema-validating clients can consume it directly
    // instead of having to parse it back out of the text block.
    let structuredContent: JsonObject | undefined;
    // Axios header values are loosely typed (string | number | AxiosHeaders | ...),
    // so coerce to string before normalizing.
    const contentType = String(response.headers['content-type'] ?? '').toLowerCase();

    // Handle JSON responses (most common for REST APIs)
    // axios parses a JSON body whatever its label, so an object is JSON even
    // without a JSON content type.
    if (typeof response.data === 'object' && response.data !== null && !Buffer.isBuffer(response.data)) {
      try {
        // Add a `value_markdown` sibling to every rich-text ({type:"text/html", value})
        // field so the model gets readable Markdown alongside the raw HTML, without
        // losing or altering anything in the original response.
        const markdownData = renderRichTextFieldsAsMarkdown(response.data);
        const renderedData = conciseResponse ? shapeConciseResponse(markdownData) : markdownData;
        responseText = JSON.stringify(renderedData);
        // Safe: this branch already checked `response.data` is a non-null object,
        // and renderRichTextFieldsAsMarkdown preserves the top-level shape.
        structuredContent = renderedData as JsonObject;
      } catch {
        responseText = "[Stringify Error]";
      }
    }
    // Handle string responses (text/plain, text/html, etc.)
    else if (typeof response.data === 'string') {
      responseText = response.data;
    }
    // Handle other response types
    else if (response.data !== undefined && response.data !== null) {
      responseText = String(response.data);
    }
    // Handle empty responses
    else {
      responseText = `(Status: ${response.status} - No body content)`;
    }

    // JSON-declared tools can receive an SSO/proxy page; HTML-declared exports are valid.
    const htmlPage = typeof response.data === 'string' && /^\s*(?:<!doctype\b|<html\b)/i.test(response.data);
    const successIsJson = definition.responseContentType
      ? definition.responseContentType.toLowerCase().includes('json')
      : Boolean(definition.outputSchema);
    if (successIsJson && contentType.includes('text/html') && htmlPage) {
      return {
        content: [{
          type: 'text',
          text: `A login/SSO page returned, check API_BASE_URL/token. Polarion answered with HTML (status ${response.status}) instead of the API.` +
            (isMutating ? ' The write may not have happened; check the item before retrying.' : '') + `\n${responseText.slice(0, 500)}`,
        }],
        isError: true,
      };
    }

    // ===== STEP 9: Return Formatted Response =====
    // A tool that declares an outputSchema must return structuredContent with a
    // non-error result, or SDK clients throw (Client.callTool). An empty/204 or
    // non-JSON answer to a successful call has none to offer, so it gets an empty
    // object, which the advertised (lenient) schema accepts. isError would
    // report a write that worked as failed and invite a duplicating retry.
    const createdIds = definition.method.toLowerCase() === 'post' && Array.isArray(response.data?.data) ? response.data.data.map((item: any) => item?.id).filter((id: unknown): id is string => typeof id === 'string' && id !== '') : undefined;
    const note = verification && verificationMessage(verification, createdIds);
    const resultBody = verification ? { ...(structuredContent ?? (responseText ? { response: responseText } : {})), verification, ...(note ? { message: note } : {}) } : undefined;
    const fullResponseText = `API Response (Status: ${response.status}):\n${resultBody ? JSON.stringify(resultBody) : responseText}`;
    const boundedResponseText = capToolResponseText(fullResponseText, maxResponseChars, definition);
    const hardMismatch = verification?.status === 'mismatch';
    return {
      content: [
        {
          type: "text",
          text: boundedResponseText
        }
      ],
      ...(hardMismatch ? { isError: true } : {}),
      // MCP_MAX_RESPONSE_CHARS caps text content only; structuredContent stays unchanged by design.
      ...(definition.outputSchema && !hardMismatch ? { structuredContent: { ...(structuredContent ?? {}), ...(verification ? { verification } : {}) } } : {}),
    };

  } catch (error: unknown) {
    // ===== Error Handling =====
    // Catch and format any errors that occur during execution
    let errorMessage: string;

    // Format Axios errors specially (network errors, API errors, etc.)
    if (axios.isAxiosError(error)) {
      errorMessage = formatApiError(error);
      if (error.response && (!error.response.data || (Buffer.isBuffer(error.response.data) && error.response.data.length === 0))) errorMessage += ` ${requestFacts}`;
    }
    // Handle standard JavaScript errors
    else if (error instanceof Error) {
      errorMessage = error.message;
    }
    // Handle unexpected error types (shouldn't happen, but be defensive)
    else {
      errorMessage = 'Unexpected error: ' + String(error);
    }

    // Log error to stderr (for debugging)
    console.error("[ERROR] Error during execution of tool '%s':", logSafe(toolName), logSafe(errorMessage));

    // Return error message to AI assistant
    return { content: [{ type: "text", text: errorMessage }], isError: true };
  }
}
