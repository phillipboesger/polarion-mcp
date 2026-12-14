/**
 * Utility functions for the MCP Polarion REST server
 *
 * This module provides helper functions for:
 * - Schema sanitization (making OpenAPI schemas MCP-compatible)
 * - Parameter name conversion (handling special characters)
 * - Error formatting (creating user-friendly error messages)
 * - Schema validation (converting JSON Schema to Zod for runtime checks)
 *
 * These utilities are used throughout the application to handle edge cases
 * and ensure compatibility between different systems (OpenAPI, MCP, TypeScript).
 */

import { type AxiosError } from 'axios';
import { z } from 'zod';
import { jsonSchemaToZod } from 'json-schema-to-zod';
import type { NameMap } from './types.js';

/**
 * MCP property name validation pattern
 *
 * MCP protocol requires property names to:
 * - Start with a letter or number
 * - Contain only letters, numbers, underscores, dots, or hyphens
 * - Be 1-64 characters long
 *
 * Pattern: [a-zA-Z0-9_.-]{1,64}
 */
const INPUT_KEY_RE = /^[a-zA-Z0-9_.-]{1,64}$/;

/** Removes credentials from error text before it reaches logs. */
/**
 * @param value - Any value that may carry caller-controlled text.
 * @returns A single-line string safe to write to a log: line breaks are removed and other
 *   control characters (which could forge log entries) become spaces.
 */
export function logSafe(value: unknown): string {
  // CodeQL's js/log-injection only treats a line-break replace with an EMPTY replacement as a sanitizer.
  return String(value).replace(/\n|\r/g, '').replace(/\p{Cc}+/gu, ' ');
}

export function redact(value: string): string {
  return value
    .replace(/\b(Bearer|Basic)\s+[^\s"'&,;]+/ig, '$1 [REDACTED]')
    .replace(/([?&](?:api_key|token)=)[^&\s#]*/ig, '$1[REDACTED]')
    .replace(/\b(?:pat|token|secret|api_key)[=: ]+[^\s,;&]+/ig, '[REDACTED]');
}

/**
 * Parses `TRUST_PROXY`: a hop count, or what Express accepts as a string.
 *
 * @param value - The raw environment value.
 * @returns The `trust proxy` setting, or undefined to leave it off.
 * @throws Error for "true", which would trust any X-Forwarded-For a client sends.
 */
export function parseTrustProxy(value: string | undefined): string | number | undefined {
  const trimmed = value?.trim();
  if (!trimmed || trimmed === 'false') return undefined;
  if (trimmed === 'true') {
    throw new Error('TRUST_PROXY=true trusts any X-Forwarded-For a client sends; use "loopback", a hop count or the proxy address');
  }
  return /^\d+$/.test(trimmed) ? Number(trimmed) : trimmed;
}

/**
 * Encodes one URL path segment. `encodeURIComponent` leaves "." and ".." as
 * they are and the HTTP client then collapses them, so `deletePlan` with a
 * plan id of ".." would send `DELETE /projects/p/` (a different endpoint).
 *
 * @param value - A path parameter or id.
 * @returns The encoded segment.
 * @throws Error for "." and "..".
 */
export function encodeSegment(value: string): string {
  if (value === '.' || value === '..') {
    throw new Error(`"${value}" is not a valid path segment`);
  }
  return encodeURIComponent(value);
}

/**
 * Sanitizes a property key to match MCP requirements
 *
 * This function:
 * 1. Replaces invalid characters with underscores
 * 2. Truncates to 64 characters maximum
 *
 * Examples:
 * - "page[size]" -> "page_size_"
 * - "content-type" -> "content-type" (already valid)
 * - "a.very.long.property.name.that.exceeds.64.characters..." -> "a.very.long.property.name.that.exceeds.64.characters.that.exc"
 *
 * @param k - The original key to sanitize
 * @returns The sanitized key
 */
export const sanitizeKey = (k: string) => k.replace(/[^\w.-]/g, "_").slice(0, 64);

/**
 * Sanitizes input schema to ensure all property keys match MCP requirements
 * Builds a mapping from sanitized keys to original keys
 *
 * This function recursively processes a JSON Schema and:
 * 1. Identifies properties with invalid names
 * 2. Sanitizes them using sanitizeKey()
 * 3. Records the mapping in nameMap for later use
 * 4. Recursively processes nested schemas
 *
 * Why is this needed?
 * - OpenAPI specs may use bracket notation: "page[size]", "fields[workitems]"
 * - MCP protocol requires simpler names: "page_size_", "fields_workitems_"
 * - We need to map between these representations
 *
 * The nameMap is later used to convert sanitized names back to original names
 * when making actual API calls.
 *
 * @param schema - The JSON Schema to sanitize
 * @param nameMap - Object to store sanitized -> original key mappings
 * @returns The sanitized schema
 */
export function sanitizeInputSchema(schema: any, nameMap: NameMap = {}): any {
  if (!schema || typeof schema !== "object") return schema;

  // Clone the schema to avoid mutating the original
  const copy: any = Array.isArray(schema)
    ? schema.map((s) => sanitizeInputSchema(s, nameMap))
    : { ...schema };

  // Sanitize object property keys
  if (copy.type === "object" && copy.properties && typeof copy.properties === "object") {
    const nextProps: Record<string, any> = {};
    for (const [key, val] of Object.entries(copy.properties)) {
      const safeKey = INPUT_KEY_RE.test(key) ? key : sanitizeKey(key);
      // Record the mapping if the key was changed
      if (safeKey !== key) nameMap[safeKey] = key;
      // Recursively sanitize nested schemas
      nextProps[safeKey] = sanitizeInputSchema(val, nameMap);
    }
    copy.properties = nextProps;
  }

  // Recurse into common schema containers
  for (const k of ["items", "additionalProperties"]) {
    if (copy[k]) copy[k] = sanitizeInputSchema(copy[k], nameMap);
  }
  for (const k of ["anyOf", "oneOf", "allOf"]) {
    if (Array.isArray(copy[k])) copy[k] = copy[k].map((s: any) => sanitizeInputSchema(s, nameMap));
  }

  // Advertise Markdown only for direct JSON:API rich-text attributes. The
  // executor converts it before validating against the original schema.
  const request = copy.properties?.requestBody;
  const data = request?.properties?.data;
  const attributes = (data?.items ?? data)?.properties?.attributes?.properties;
  if (attributes) {
    for (const field of Object.values(attributes) as any[]) {
      const types = field?.properties?.type?.enum;
      if (Array.isArray(types) && types.includes('text/html') && !types.includes('text/markdown')) {
        field.properties.type.enum = [...types, 'text/markdown'];
      }
    }
  }
  return copy;
}

/**
 * Converts an HTTP parameter name to a safe input key
 *
 * Checks if the parameter name already matches MCP requirements.
 * If not, sanitizes it.
 *
 * @param name - The parameter name from the OpenAPI spec
 * @returns The safe version of the name
 */
export const paramToSafeInputKey = (name: string) => (INPUT_KEY_RE.test(name) ? name : sanitizeKey(name));

/**
 * Reads an argument value by checking both safe and original parameter names
 *
 * This function handles the complexity of parameter name mapping:
 * 1. First checks the sanitized name (what MCP clients use)
 * 2. Then checks if there's a mapping to an original name
 * 3. Finally falls back to the original HTTP parameter name
 *
 * Why three checks?
 * - AI assistants provide arguments using sanitized names
 * - The nameMap translates sanitized -> original
 * - Some parameters might not have been sanitized (already valid)
 *
 * Example:
 * - httpParamName: "page[size]"
 * - safe: "page_size_"
 * - nameMap: { "page_size_": "page[size]" }
 * - args: { "page_size_": 10 }
 * - Returns: 10
 *
 * @param args - Arguments provided by the AI assistant
 * @param httpParamName - Original parameter name from OpenAPI spec
 * @param nameMap - Mapping from sanitized to original names
 * @returns The argument value, or undefined if not found
 */
export function readArg(args: Record<string, unknown>, httpParamName: string, nameMap: NameMap): unknown {
  const safe = paramToSafeInputKey(httpParamName);
  return args[safe] ?? args[nameMap[safe]] ?? args[httpParamName];
}

/**
 * Formats API errors for better readability
 *
 * Axios errors can be complex and contain lots of technical details.
 * This function extracts the most important information and formats it
 * in a user-friendly way.
 *
 * Error Types:
 * 1. Response errors: Server returned an error status (4xx, 5xx)
 * 2. Network errors: No response received (connection timeout, DNS failure)
 * 3. Request setup errors: Error occurred before sending request
 *
 * @param error - Axios error object
 * @returns Formatted, human-readable error message
 */
/**
 * Extracts a human-readable detail from a JSON:API error body
 * (`{errors: [{status, title, detail}, ...]}`), Polarion's actual error
 * shape. Returns `undefined` if `responseData` doesn't look like one, so
 * callers can fall back to the generic JSON dump.
 *
 * @param responseData - The raw `error.response.data` from axios.
 * @returns A joined `detail`/`title` string, each with the request part it
 *   points at (`source.pointer`/`parameter`) so a bulk write shows which
 *   item failed; or `undefined`.
 */
export function extractJsonApiErrorDetail(responseData: unknown): string | undefined {
  responseData = decodeBufferBody(responseData);
  if (!responseData || typeof responseData !== 'object') return undefined;
  const errors = (responseData as { errors?: unknown }).errors;
  if (!Array.isArray(errors) || errors.length === 0) return undefined;

  const parts = errors
    .map((e) => {
      if (!e || typeof e !== 'object') return '';
      const entry = e as { detail?: unknown; title?: unknown; code?: unknown; source?: { pointer?: unknown; parameter?: unknown } };
      const text = [entry.title, entry.detail, entry.code === undefined ? undefined : `code: ${String(entry.code)}`].filter(value => value !== undefined && value !== '').map(String).join(': ');
      const at = entry.source?.pointer ?? entry.source?.parameter;
      return text && at ? `${text} (at ${String(at)})` : text;
    })
    .filter((s) => s.length > 0);

  return parts.length > 0 ? parts.join('; ') : undefined;
}

/**
 * @param data - A response body; bytes when the request asked for raw bytes.
 * @returns The body as parsed JSON or text if it was bytes, else unchanged.
 */
function decodeBufferBody(data: unknown): unknown {
  if (!Buffer.isBuffer(data) && !(data instanceof ArrayBuffer)) return data;
  const text = Buffer.from(data as Buffer).toString('utf8');
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/**
 * @param header - An Authorization header.
 * @returns Its Bearer credential, or undefined. The scheme is matched
 *   case-insensitively (RFC 7235) and spaces or tabs may separate it.
 */
export function bearerCredential(header: string | undefined): string | undefined {
  const prefix = /^Bearer[ \t]+/i.exec(header ?? '');
  const value = prefix ? header!.slice(prefix[0].length).trim() : '';
  return value || undefined;
}

/**
 * Says which layer refused the call. A 403 on `/user` is a scope limit of the
 * endpoint, not a failed login, so the hint points at the project route instead.
 */
function permissionHint(status: number, url: string | undefined): string | undefined {
  const path = url ? new URL(url, 'http://polarion.invalid').pathname.replace(/^\/polarion\/rest\/v1/, '') : '';
  if (status === 401) return 'Hint: Polarion rejected the token (invalid, expired or revoked). Create a new PAT; a permission setting will not fix this.';
  if (status === 403 && /^\/user\/?$/.test(path)) return 'Hint: Polarion denied GET /user for this account. That endpoint needs global REST read access, which project-only accounts often lack. Use getProject with a known projectId instead.';
  if (status === 403) return 'Hint: the token was accepted but Polarion denied this request. Check the REST method permission and the item or project access for this account.';
  if (status === 404 && /^\/projects\/[^/]+/.test(path)) return 'Hint: the project or item was not found, or this account cannot see it. Project IDs are case-sensitive.';
  return undefined;
}

export function formatApiError(error: AxiosError): string {
  let message = 'API request failed.';

  if (error.response) {
    // Server responded with an error status
    message = `Polarion refused the request (HTTP ${error.response.status}). `;
    const responseData = decodeBufferBody(error.response.data);
    // Long enough for every error of a bulk write; a raw body is cut shorter.
    const MAX_DETAIL_LEN = 2000;
    const MAX_LEN = 200;

    const jsonApiDetail = extractJsonApiErrorDetail(responseData);
    if (jsonApiDetail) {
      // Polarion's actual error shape ({errors:[{status,title,detail}]}) --
      // surface the real detail instead of a truncated raw JSON dump.
      message += `${jsonApiDetail.substring(0, MAX_DETAIL_LEN)}${jsonApiDetail.length > MAX_DETAIL_LEN ? '...' : ''}`;
    }
    else if (typeof responseData === 'string' && responseData.length > 0) {
      // Truncate long error messages
      message += `Response: ${responseData.substring(0, MAX_LEN)}${responseData.length > MAX_LEN ? '...' : ''}`;
    }
    else if (responseData) {
      try {
        const jsonString = JSON.stringify(responseData);
        message += `Response: ${jsonString.substring(0, MAX_LEN)}${jsonString.length > MAX_LEN ? '...' : ''}`;
      } catch {
        message += 'Response: [Could not serialize data]';
      }
    }
    else {
      message += 'No response body received.';
    }
    const hint = permissionHint(error.response.status, error.config?.url);
    if (hint) message += ` ${hint}`;
  } else if (/maxContentLength/.test(error.message)) {
    // A download over the size cap: axios aborts it without a response.
    message = `File too large to return inline. Download it from Polarion directly${error.config?.url ? `: ${error.config.url}` : '.'}`;
  } else if (error.request) {
    // Request was made but no response received
    message = 'API Network Error: No response received from server.';
    if (error.code) message += ` (Code: ${error.code})`;
  } else {
    // Error occurred setting up the request
    message += `API Request Setup Error: ${error.message}`;
  }

  const authorization = error.config?.headers?.authorization;
  const credential = typeof authorization === 'string' ? authorization.replace(/^(Bearer|Basic)\s+/i, '') : '';
  return (credential ? message.split(credential).join('[REDACTED]') : message).replace(/\b(Bearer|Basic)\s+[^\s"'&,;]+/ig, '$1 [REDACTED]');
}

/**
 * Recursively marks every nested object schema (everything below the tool's
 * own top-level argument object) as allowing additional properties, so
 * `json-schema-to-zod` emits `.catchall(z.any())` instead of a plain
 * `z.object({...})` for them.
 *
 * Why this exists: none of the generated tool schemas in `tools.ts` ever
 * declare `additionalProperties: false` -- Polarion's OpenAPI spec collapses
 * per-project dynamic data (most importantly Work Item custom fields, which
 * differ per project/type and can't be known at spec-generation time) into
 * plain objects with only the OOTB fields listed. Zod's default "strip"
 * behavior for `z.object()` silently deletes any key not in that list during
 * `.parse()`, so a custom field set on `attributes` (and similar dynamic
 * data on Plans/Documents/etc.) never survives argument validation to reach
 * Polarion -- even though the REST API itself accepts it fine.
 *
 * The tool's own top-level params (e.g. `projectId`, `workItemId`) are left
 * alone (depth 0 is skipped): Zod's default is "strip", not "reject", so an
 * unknown top-level key is silently dropped either way, not rejected --
 * leaving depth 0 alone just avoids also silently forwarding a misspelled
 * top-level argument as if catchall(z.any()) had validated it.
 */
function makeNestedObjectsPermissive(schema: any, depth = 0): any {
  if (schema === null || typeof schema !== 'object') return schema;
  if (Array.isArray(schema)) return schema.map((s) => makeNestedObjectsPermissive(s, depth));

  const copy: any = { ...schema };
  const types = Array.isArray(copy.type) ? copy.type : [copy.type];
  const isObjectNode = types.includes('object') || (copy.type === undefined && copy.properties);
  if (depth > 0 && isObjectNode && copy.additionalProperties === undefined) {
    copy.additionalProperties = true;
  }
  if (copy.properties && typeof copy.properties === 'object') {
    const nextProps: Record<string, any> = {};
    for (const [key, value] of Object.entries(copy.properties)) {
      nextProps[key] = makeNestedObjectsPermissive(value, depth + 1);
    }
    copy.properties = nextProps;
  }
  if (copy.items) copy.items = makeNestedObjectsPermissive(copy.items, depth + 1);
  // anyOf/oneOf/allOf branches describe alternatives for *this* node, not a
  // level below it -- recurse at the same depth so a (currently nonexistent)
  // root-level combinator wouldn't make the top-level tool args permissive.
  for (const key of ['anyOf', 'oneOf', 'allOf']) {
    if (Array.isArray(copy[key])) copy[key] = copy[key].map((s: any) => makeNestedObjectsPermissive(s, depth));
  }
  return copy;
}

/**
 * Converts a JSON Schema to a Zod schema for runtime validation
 *
 * This function is critical for ensuring type safety at runtime:
 *
 * Flow:
 * 1. Take a JSON Schema (from OpenAPI spec)
 * 2. Convert it to Zod schema code (string)
 * 3. Evaluate the code to create actual Zod schema
 * 4. Use that schema to validate incoming arguments
 *
 * Why Zod?
 * - JSON Schema is a specification, not executable code
 * - Zod provides runtime validation with TypeScript integration
 * - Validates that AI-provided arguments match expected types
 * - Provides clear error messages for validation failures
 *
 * Security Note:
 * - Uses eval() which is normally dangerous
 * - Safe here because we control the input (our own OpenAPI spec)
 * - Never use with user-provided code
 *
 * @param jsonSchema - JSON Schema object from OpenAPI specification
 * @param toolName - Name of the tool (for error reporting)
 * @returns Zod schema for runtime validation
 */
/**
 * Rewrites `oneOf` as `anyOf`: json-schema-to-zod emits TypeScript syntax for
 * `oneOf` that eval() cannot run (the relationship tools' bodies fell back to
 * accept-anything). Each branch of the Polarion relationship bodies has a
 * single property (`data` as object or array) and no `required`, so `{}`
 * would match every branch; that one property is made required.
 *
 * @param schema - A JSON Schema (sub)tree.
 * @returns A copy with `oneOf` replaced.
 */
function oneOfAsAnyOf(schema: any): any {
  if (Array.isArray(schema)) return schema.map(oneOfAsAnyOf);
  if (!schema || typeof schema !== 'object') return schema;
  const copy: any = {};
  for (const [key, value] of Object.entries(schema)) copy[key] = oneOfAsAnyOf(value);
  if (Array.isArray(copy.oneOf)) {
    copy.anyOf = copy.oneOf.map((branch: any) => {
      const props = branch?.properties ? Object.keys(branch.properties) : [];
      return props.length === 1 && !branch.required ? { ...branch, required: props } : branch;
    });
    delete copy.oneOf;
  }
  return copy;
}

/**
 * Lets every property of a JSON:API `attributes` object be `null`. Polarion
 * clears a field when a PATCH sends `null` for it (checked against 2606:
 * dueDate and description are emptied), but the OpenAPI schema types them as
 * plain string/object, so the validation would refuse the only way to clear a
 * field. Nothing else is widened: path/query arguments stay non-null.
 *
 * @param schema - A JSON Schema (sub)tree.
 * @returns A copy where each `attributes` property also accepts null.
 */
function nullableAttributes(schema: any): any {
  if (Array.isArray(schema)) return schema.map(nullableAttributes);
  if (!schema || typeof schema !== 'object') return schema;
  const copy: any = {};
  for (const [key, value] of Object.entries(schema)) copy[key] = nullableAttributes(value);
  if (copy.properties?.attributes?.properties) {
    const widened: Record<string, any> = {};
    for (const [name, prop] of Object.entries<any>(copy.properties.attributes.properties)) {
      widened[name] = { anyOf: [prop, { type: 'null' }] };
    }
    copy.properties = { ...copy.properties, attributes: { ...copy.properties.attributes, properties: widened } };
  }
  return copy;
}

const zodSchemaCache = new WeakMap<object, z.ZodTypeAny>();

/**
 * Compiles a tool's input schema to Zod, cached per schema object.
 *
 * @param jsonSchema - The tool's input schema.
 * @returns The Zod schema.
 * @throws Error if the schema cannot be compiled.
 */
export function compileZodSchema(jsonSchema: object): z.ZodTypeAny {
  const cached = zodSchemaCache.get(jsonSchema);
  if (cached) return cached;
  // Nested objects (everything under e.g. requestBody) are made permissive
  // first so dynamic data like Work Item customFields survives validation.
  // eval is safe here: the code is generated from our own static tools.ts
  // schemas, never from request input.
  const zodSchema = eval(jsonSchemaToZod(oneOfAsAnyOf(nullableAttributes(makeNestedObjectsPermissive(jsonSchema)))));
  if (typeof zodSchema?.parse !== 'function') {
    throw new Error('Eval did not produce a valid Zod schema.');
  }
  zodSchemaCache.set(jsonSchema, zodSchema);
  return zodSchema as z.ZodTypeAny;
}

/** Normalize the supported compatibility forms for a dry-run control flag. */
export function normalizeDryRun(value: unknown): boolean | undefined {
  if (value === undefined) return undefined;
  if (value === true || value === 'true' || value === 1) return true;
  if (value === false || value === 'false' || value === 0) return false;
  throw new Error('dry_run must be true or false');
}

export function getZodSchemaFromJsonSchema(jsonSchema: any, toolName: string): z.ZodTypeAny {
  if (typeof jsonSchema !== 'object' || jsonSchema === null) {
    // Invalid schema, return a permissive schema
    return z.object({}).passthrough();
  }
  try {
    return compileZodSchema(jsonSchema);
  } catch (err: any) {
    // A test compiles every generated tool, so this only guards hand-written definitions.
    console.error("Failed to generate/evaluate Zod schema for '%s':", logSafe(toolName), err);
    return z.object({}).passthrough();
  }
}

/** Returns a common MIME type from a filename, with a safe fallback. */
export function mimeTypeForFile(fileName: string): string {
  const extension = fileName.toLowerCase().split('.').pop();
  const types: Record<string, string> = { txt: 'text/plain', csv: 'text/csv', html: 'text/html', json: 'application/json', xml: 'application/xml', pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', zip: 'application/zip' };
  return fileName.includes('.') && extension ? types[extension] ?? 'application/octet-stream' : 'application/octet-stream';
}

/** Default attachment size cap (25 MiB), shared by the upload tool and the multipart executor. */
export const DEFAULT_UPLOAD_MAX_BYTES = 25 * 1024 * 1024;

/** Parses `MCP_UPLOAD_MAX_BYTES`: a positive integer, or the default when unset. */
export function parseUploadMaxBytes(value: string | undefined): number {
  if (!value?.trim()) return DEFAULT_UPLOAD_MAX_BYTES;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) throw new Error('MCP_UPLOAD_MAX_BYTES must be a positive integer');
  return parsed;
}

/** Human-readable size limit for error messages, e.g. "25 MiB" or "1000 bytes". */
export function describeByteLimit(bytes: number): string {
  return bytes % (1024 * 1024) === 0 ? `${bytes / (1024 * 1024)} MiB` : `${bytes} bytes`;
}
