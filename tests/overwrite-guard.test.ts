import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { executeApiTool } from '../src/executor.js';
import type { McpToolDefinition } from '../src/types.js';

const stamp = '2026-01-01T00:00:00Z';
const definition = (document = false): McpToolDefinition => ({
  name: document ? 'patchDocument' : 'patchWorkItem', description: '', method: 'patch',
  pathTemplate: document ? '/projects/{projectId}/spaces/{spaceId}/documents/{documentName}' : '/projects/{projectId}/workitems/{workItemId}',
  executionParameters: (document ? ['projectId', 'spaceId', 'documentName'] : ['projectId', 'workItemId']).map(name => ({ name, in: 'path' })),
  requestBodyContentType: 'application/json', securityRequirements: [],
  inputSchema: { type: 'object', properties: Object.fromEntries(['projectId', 'workItemId', 'spaceId', 'documentName', 'requestBody'].map(name => [name, { type: name === 'requestBody' ? 'object' : 'string' }])) },
});

test('overwrite guard validates and fails closed for both single-resource routes', async () => {
  let status = 200, updated: unknown = stamp, writes = 0, reads = 0, lastUrl = '', body = '';
  const server = createServer((req, res) => { void (async () => {
    if (req.method === 'PATCH') { writes++; for await (const chunk of req) body += chunk; return res.writeHead(204).end(); }
    reads++; lastUrl = req.url ?? ''; res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify({ data: { attributes: { updated } } }));
  })(); });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = (extra: Record<string, unknown>, doc = false) => { const def = definition(doc); return executeApiTool(def.name, def, { projectId: 'P', workItemId: 'WI-1', spaceId: 'S', documentName: 'D', requestBody: { data: { attributes: { title: 'new' } } }, ...extra }, {}, { minIntervalMs: 0, postMutationDelayMs: 0, maxRetries: 0 }, undefined, base, false); };
  try {
    assert.notEqual((await call({ expected_updated: '2025-12-31T19:00:00-05:00' })).isError, true);
    assert.equal(writes, 1); assert.match(decodeURIComponent(lastUrl), /fields\[workitems\]=updated/); assert.doesNotMatch(body, /expected_updated/);
    for (const dry_run of [false, true]) { const result = await call({ expected_updated: '2025-01-01T00:00:00Z', dry_run }); assert.equal(result.isError, true); assert.match(JSON.stringify(result), /changed in Polarion since you read it/); }
    assert.equal(writes, 1);
    for (const value of ['', 42, 'bad date']) { const before = reads; assert.equal((await call({ expected_updated: value })).isError, true); assert.equal(reads, before); }
    for (const state of ['missing', 403, 404] as const) { status = typeof state === 'number' ? state : 200; updated = state === 'missing' ? undefined : stamp; assert.equal((await call({ expected_updated: stamp })).isError, true); }
    status = 200; updated = stamp; assert.notEqual((await call({ expected_updated: stamp }, true)).isError, true); assert.match(decodeURIComponent(lastUrl), /fields\[documents\]=updated/);
    const bulk = { ...definition(), name: 'patchWorkItems', pathTemplate: '/projects/{projectId}/workitems' }; assert.equal((await executeApiTool(bulk.name, bulk, { expected_updated: stamp }, {}, { minIntervalMs: 0 }, undefined, base)).isError, true);
  } finally { server.close(); await once(server, 'close'); }
});
