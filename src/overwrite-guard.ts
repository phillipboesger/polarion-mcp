import type { AxiosRequestConfig } from 'axios';
import { sendWithRetry, type SendWithRetryOpts } from './httpClient.js';

export function supportsExpectedUpdated(definition: { method: string; pathTemplate: string }): boolean {
  return definition.method.toLowerCase() === 'patch' && (definition.pathTemplate === '/projects/{projectId}/workitems/{workItemId}' || definition.pathTemplate === '/projects/{projectId}/spaces/{spaceId}/documents/{documentName}');
}

export function withExpectedUpdatedProperty(definition: { method: string; pathTemplate: string; inputSchema: any }): any {
  if (!supportsExpectedUpdated(definition)) return definition.inputSchema;
  return { ...definition.inputSchema, properties: { ...definition.inputSchema.properties, expected_updated: { type: 'string', description: 'ISO date-time updated value from your last read. Refuse the write if it changed.' } } };
}

export function validExpectedUpdated(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/i.test(value) && Number.isFinite(Date.parse(value));
}

export async function checkExpectedUpdated(config: AxiosRequestConfig, opts: SendWithRetryOpts, expected: string, document: boolean, id: string): Promise<string | undefined> {
  let current: unknown;
  try {
    const response = await sendWithRetry({ ...config, method: 'GET', data: undefined, params: { [document ? 'fields[documents]' : 'fields[workitems]']: 'updated' } }, opts);
    current = response.data?.data?.attributes?.updated;
  } catch {
    return `Write refused: could not read the current updated value for ${id}. Re-read and re-apply.`;
  }
  if (!validExpectedUpdated(current)) return `Write refused: could not read the current updated value for ${id}. Re-read and re-apply.`;
  if (Date.parse(current) !== Date.parse(expected)) return `Write refused: ${id} changed in Polarion since you read it (now ${current}). Re-read and re-apply.`;
  return undefined;
}
