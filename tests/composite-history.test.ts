import test from 'node:test';
import assert from 'node:assert/strict';
import type { CallToolResult } from '@modelcontextprotocol/server';
import type { VirtualToolContext } from '../src/virtual-tools.js';
import { getObjectHistory } from '../src/composite-history.js';

const response = (data: unknown): CallToolResult => ({ content: [], structuredContent: { data } });
const fail = (status: number): CallToolResult => ({ isError: true, content: [{ type: 'text', text: `HTTP ${status}` }] });
const parse = (result: CallToolResult) => JSON.parse(((result.content as Array<{ text: string }>)[0]!).text);
const context = (call: VirtualToolContext['callPolarionTool'], signal = new AbortController().signal): VirtualToolContext => ({ callPolarionTool: call, signal, apiBaseUrl: '', logger: console, reportProgress: async () => {} });
const scope = { type: 'workitem', projectId: 'P', workItemId: 'WI-1' };

test('history walks changes newest first and stops at creation', async () => {
  const dates = ['2026-01-01T10:00:00.000Z', '2026-01-01T11:00:00.000Z', '2026-01-01T12:00:00.000Z'];
  const ctx = context(async (name, args) => {
    if (name === 'getWorkItem') {
      const revision = args.revision === undefined ? 3 : Number(args.revision);
      if (revision < 1) return fail(404);
      return response({ id: 'P/WI-1', attributes: { updated: dates[revision - 1], title: ['first', 'second', 'third'][revision - 1] } });
    }
    if (name === 'getRevisions') return response(dates.map((created, i) => ({ id: `default/${i + 1}`, attributes: { created } })));
    if (name === 'getRevision') return response({ attributes: { message: 'edit' } });
    throw new Error(name);
  });
  const value = parse(await getObjectHistory.handler(scope, ctx));
  assert.deepEqual(value.entries.map((entry: any) => entry.revision), ['3', '2', '1']);
  assert.deepEqual(value.entries[0].changes, [{ field: 'title', from: 'second', to: 'third' }]);
  assert.equal(value.stopped_reason, 'created');
});

test('invalid inputs and missing items are rejected', async () => {
  const ctx = context(async () => fail(404));
  for (const limit of [0, -1, 1.5, 31, 'x']) assert.equal((await getObjectHistory.handler({ ...scope, limit }, ctx)).isError, true);
  for (const before_revision of ['x', '0', '1']) assert.equal((await getObjectHistory.handler({ ...scope, before_revision }, ctx)).isError, true);
  assert.equal((await getObjectHistory.handler(scope, ctx)).isError, true);
});

test('revision listing permission is reported', async () => {
  const ctx = context(async name => name === 'getWorkItem' ? response({ attributes: { updated: '2026-01-01T12:00:00Z' } }) : fail(403));
  const value = parse(await getObjectHistory.handler(scope, ctx));
  assert.equal(value.stopped_reason, 'revisions_forbidden');
  assert.match(value.message, /permission/i);
});

test('missing timestamps and cancellation fail clearly', async () => {
  const missing = await getObjectHistory.handler(scope, context(async () => response({ attributes: {} })));
  assert.equal(missing.isError, true);
  assert.match((missing.content[0] as { text: string }).text, /updated/);
  const controller = new AbortController();
  const ctx = context(async () => { controller.abort(); return response({ attributes: { updated: '2026-01-01T12:00:00Z' } }); }, controller.signal);
  await assert.rejects(() => Promise.resolve(getObjectHistory.handler(scope, ctx)), { name: 'AbortError' });
});

test('reports a truncated day without returning unverified history', async () => {
  let calls = 0;
  const ctx = context(async name => {
    if (name === 'getWorkItem') return response({ attributes: { updated: '2026-01-01T12:00:00Z' } });
    if (name === 'getProject') return fail(403);
    calls++;
    return { ...response(Array.from({ length: 100 }, (_, i) => ({ id: `default/${calls * 100 + i}`, attributes: { created: '2026-01-01T11:00:00Z' } }))), structuredContent: { data: Array.from({ length: 100 }, (_, i) => ({ id: `default/${calls * 100 + i}`, attributes: { created: '2026-01-01T11:00:00Z' } })), links: { next: 'next' } } };
  });
  const value = parse(await getObjectHistory.handler(scope, ctx));
  assert.equal(value.stopped_reason, 'truncated');
  assert.equal(calls, 10);
});

test('locates an exact timestamp on an adjacent server day', async () => {
  const date = '2026-01-01T12:00:00.000Z'; const queries: string[] = [];
  const ctx = context(async (name, args) => {
    if (name === 'getWorkItem') return args.revision === '0' ? fail(404) : response({ attributes: { updated: date, title: 'created' } });
    if (name === 'getRevisions') { queries.push(String(args.query)); return response(queries.length === 2 ? [{ id: 'default/1', attributes: { created: date } }] : []); }
    return response({ attributes: { message: 'created' } });
  });
  const value = parse(await getObjectHistory.handler(scope, ctx));
  assert.equal(value.stopped_reason, 'created');
  assert.match(queries[1]!, /20251231/);
});

test('HTTP walk diffs fields, links and comment-only revisions', async () => {
  const { createServer } = await import('node:http');
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
  const { createPolarionServer } = await import('../src/server.js');
  const dates = Array.from({ length: 7 }, (_, i) => `2026-01-01T${String(10 + i).padStart(2, '0')}:00:00.000Z`);
  const requests: string[] = [];
  let scenario = 'normal';
  const upstream = createServer((req, res) => {
    const url = new URL(req.url!, 'http://localhost'); requests.push(url.pathname + url.search);
    res.setHeader('content-type', 'application/json');
    if (url.pathname === '/projects/P') { res.writeHead(403).end(); return; }
    if (url.pathname.endsWith('/revisions')) {
      if (scenario === 'forbidden') { res.writeHead(403).end(JSON.stringify({ errors: [{ status: '403' }] })); return; }
      if (scenario === 'truncated') {
        const page = Number(url.searchParams.get('page[number]') ?? 1);
        res.end(JSON.stringify({ data: Array.from({ length: 100 }, (_, i) => ({ id: `default/${page * 100 + i}`, attributes: { created: dates[0] } })), links: { next: 'next' } })); return;
      }
      if (scenario === 'widen' && url.searchParams.get('query')?.includes('20260101')) { res.end(JSON.stringify({ data: [] })); return; }
      if (scenario === 'tie') { res.end(JSON.stringify({ data: [3, 2].map(n => ({ id: `default/${n}`, attributes: { created: dates[1] } })) })); return; }
      if (scenario === 'nonmonotonic') { res.end(JSON.stringify({ data: [{ id: 'default/2', attributes: { created: dates[1] } }] })); return; }
      assert.equal(url.searchParams.get('sort'), '~created');
      assert.equal(url.searchParams.get('fields[revisions]'), '@all');
      res.end(JSON.stringify({ data: dates.map((created, i) => ({ id: `default/${i + 1}`, type: 'revisions', attributes: { created } })) })); return;
    }
    if (url.pathname.includes('/revisions/default/')) {
      res.end(JSON.stringify({ data: { id: url.pathname.split('/').slice(-2).join('/'), type: 'revisions', attributes: { message: 'edit' }, relationships: { author: { data: { id: 'alice', type: 'users' } } } } })); return;
    }
    const rev = Number(url.searchParams.get('revision') ?? 7);
    if (scenario === 'missing') { res.writeHead(404).end(JSON.stringify({ errors: [{ status: '404', detail: 'missing' }] })); return; }
    if (scenario === 'missing_updated') { res.end(JSON.stringify({ data: { type: 'workitems', id: 'P/WI-1', attributes: {} } })); return; }
    if (scenario === 'tie' || scenario === 'nonmonotonic') {
      const updated = rev === 1 ? dates[scenario === 'tie' ? 0 : 2] : dates[1];
      res.end(JSON.stringify({ data: { type: 'workitems', id: 'P/WI-1', attributes: { updated } } })); return;
    }
    if (rev < 1) { res.writeHead(404).end(JSON.stringify({ errors: [{ status: '404', detail: 'missing' }] })); return; }
    const attrs = { updated: dates[rev - 1], title: rev >= 2 ? 'new title' : 'old title', status: rev >= 3 ? 'open' : 'draft', description: { type: 'text/html', value: rev >= 4 ? '<p>new <b>text</b></p>' : '<p>old text</p>' } };
    const included = rev >= 5 && rev < 6 ? [{ type: 'linkedworkitems', id: 'P/WI-1/relates_to/P/WI-2', attributes: { role: 'relates_to', suspect: true, revision: '4' }, relationships: { workItem: { data: { type: 'workitems', id: 'P/WI-2' } } } }] : [];
    res.end(JSON.stringify({ data: { type: 'workitems', id: 'P/WI-1', attributes: attrs }, included }));
  });
  await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', resolve));
  const address = upstream.address(); if (!address || typeof address === 'string') throw new Error('address');
  const saved = process.env.BEARER_TOKEN; const savedMode = process.env.MCP_MODE; process.env.BEARER_TOKEN = 'fixture-token'; process.env.MCP_MODE = 'full';
  const server = createPolarionServer({ apiBaseUrl: `http://127.0.0.1:${address.port}` });
  const [a, b] = InMemoryTransport.createLinkedPair(); const client = new Client({ name: 'history-test', version: '1' });
  try {
    await server.connect(b); await client.connect(a);
    const result = await client.callTool({ name: 'get_object_history', arguments: scope });
    assert.notEqual(result.isError, true, JSON.stringify(result));
    const value = JSON.parse(((result.content as Array<{ text: string }>)[0]!).text);
    assert.deepEqual(value.entries.map((entry: any) => entry.revision), ['7', '6', '5', '4', '3', '2', '1']);
    assert.equal(value.entries[0].no_field_change, true);
    assert.deepEqual(value.entries[1].links.removed, [{ role: 'relates_to', target: 'P/WI-2', suspect: true, pinned_revision: '4' }]);
    assert.deepEqual(value.entries[2].links.added, value.entries[1].links.removed);
    assert.match(value.entries[3].changes.find((c: any) => c.field === 'description').to, /new.*text/);
    assert.equal(value.entries[4].changes.find((c: any) => c.field === 'status').to, 'open');
    assert.equal(value.entries[5].changes.find((c: any) => c.field === 'title').from, 'old title');
    assert.equal(value.entries[0].author, 'alice'); assert.equal(value.stopped_reason, 'created');
    assert.ok(requests.some(url => url.includes('fields%5Bworkitems%5D=%40all') && url.includes('include=linkedWorkItems')));
    const paged = await client.callTool({ name: 'get_object_history', arguments: { ...scope, limit: 1, before_revision: '7' } });
    const page = JSON.parse(((paged.content as Array<{ text: string }>)[0]!).text);
    assert.equal(page.entries[0].revision, '6'); assert.equal(page.next_before_revision, '6'); assert.equal(page.stopped_reason, 'limit');
    for (const limit of [0, -1, 1.5, 31, 'x']) {
      const invalid = await client.callTool({ name: 'get_object_history', arguments: { ...scope, limit } });
      assert.equal(invalid.isError, true);
    }
    assert.equal((await client.callTool({ name: 'get_object_history', arguments: { ...scope, before_revision: 'x' } })).isError, true);
    for (const [mode, expected] of [['forbidden', 'revisions_forbidden'], ['tie', 'limit'], ['nonmonotonic', 'non_monotonic'], ['truncated', 'truncated'], ['widen', 'limit']] as const) {
      scenario = mode;
      const checked = await client.callTool({ name: 'get_object_history', arguments: { ...scope, limit: 1 } });
      assert.notEqual(checked.isError, true, JSON.stringify(checked));
      const body = JSON.parse(((checked.content as Array<{ text: string }>)[0]!).text);
      assert.equal(body.stopped_reason, expected, mode);
      if (mode === 'tie') assert.equal(body.entries[0].revision, '2');
    }
    for (const mode of ['missing', 'missing_updated']) {
      scenario = mode;
      assert.equal((await client.callTool({ name: 'get_object_history', arguments: scope })).isError, true, mode);
    }

  } finally {
    await client.close(); await server.close(); await new Promise<void>(resolve => upstream.close(() => resolve()));
    if (saved === undefined) delete process.env.BEARER_TOKEN; else process.env.BEARER_TOKEN = saved;
    if (savedMode === undefined) delete process.env.MCP_MODE; else process.env.MCP_MODE = savedMode;
  }
});

test('ties select the revision that changed the item', async () => {
  const date = '2026-01-01T12:00:00Z';
  const ctx = context(async (name, args) => {
    if (name === 'getRevisions') return response([{ id: 'default/3', attributes: { created: date } }, { id: 'default/2', attributes: { created: date } }]);
    if (name === 'getRevision') return response({ attributes: { message: 'edit' } });
    const rev = Number(args.revision ?? 3);
    return response({ attributes: { updated: rev >= 2 ? date : '2026-01-01T11:00:00Z', title: String(rev >= 2 ? 2 : 1) } });
  });
  const value = parse(await getObjectHistory.handler({ ...scope, limit: 1 }, ctx));
  assert.equal(value.entries[0].revision, '2');
});

test('non-monotonic timestamps stop the walk', async () => {
  const date = '2026-01-01T12:00:00Z';
  const ctx = context(async (name, args) => {
    if (name === 'getRevisions') return response([{ id: 'default/2', attributes: { created: date } }]);
    if (name === 'getRevision') return response({ attributes: { message: 'edit' } });
    return response({ attributes: { updated: args.revision === '1' ? '2026-01-01T13:00:00Z' : date } });
  });
  assert.equal(parse(await getObjectHistory.handler(scope, ctx)).stopped_reason, 'non_monotonic');
});


test('creation-only items produce one creation entry', async () => {
  const date = '2026-01-01T12:00:00Z';
  const ctx = context(async (name, args) => {
    if (name === 'getRevisions') return response([{ id: 'default/1', attributes: { created: date } }]);
    if (name === 'getRevision') return response({ attributes: { message: 'created' } });
    return args.revision === '0' ? fail(404) : response({ attributes: { updated: date, title: 'created' } });
  });
  const value = parse(await getObjectHistory.handler(scope, ctx));
  assert.equal(value.entries.length, 1);
  assert.equal(value.entries[0].revision, '1');
  assert.equal(value.stopped_reason, 'created');
});


test('all object types use their own read operation, identifiers and fieldset', async () => {
  const cases = [
    ['workitem', 'getWorkItem', 'workitems', { workItemId: 'WI-1' }],
    ['document', 'getDocument', 'documents', { spaceId: 'S', documentName: 'D' }],
    ['page', 'getPage', 'pages', { spaceId: 'S', pageName: 'Page' }],
    ['testrun', 'getTestRun', 'testruns', { testRunId: 'TR-1' }],
    ['plan', 'getPlan', 'plans', { planId: 'plan' }],
    ['collection', 'getCollection', 'collections', { collectionId: '42' }],
  ] as const;
  const dates = ['2026-01-01T10:00:00Z', '2026-01-01T11:00:00Z', '2026-01-01T12:00:00Z'];
  for (const [type, tool, resource, ids] of cases) {
    const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
    const ctx = context(async (name, args) => {
      calls.push({ name, args });
      if (name === 'getRevisions') return response(dates.map((created, index) => ({ id: `default/${index + 1}`, attributes: { created } })));
      if (name === 'getRevision') return response({ attributes: { message: 'edit' } });
      if (name === 'getTestRecords') return response([]);
      assert.equal(name, tool);
      const revision = Number(args.revision ?? 3);
      if (revision === 0) return fail(404);
      return response({ attributes: { updated: dates[revision - 1], title: ['first', 'second', 'third'][revision - 1] } });
    });
    const args = { type, projectId: 'P', ...ids };
    const value = parse(await getObjectHistory.handler(args, ctx));
    assert.equal(value.stopped_reason, 'created', type);
    assert.deepEqual(value.entries.map((entry: any) => entry.type), [type, type, type]);
    assert.deepEqual(value.entries.slice(0, 2).map((entry: any) => entry.changes[0]), [{ field: 'title', from: 'second', to: 'third' }, { field: 'title', from: 'first', to: 'second' }]);
    const firstCall = calls[0]!;
    assert.equal(firstCall.name, tool);
    assert.deepEqual(firstCall.args.fields, { [resource]: '@all' });
    for (const [key, id] of Object.entries(ids)) assert.equal(firstCall.args[key], id);
    assert.equal(firstCall.args.include, type === 'workitem' ? 'linkedWorkItems' : undefined);
    for (const key of Object.keys(ids)) { const missing: Record<string, unknown> = { ...args }; delete missing[key]; assert.equal((await getObjectHistory.handler(missing, ctx)).isError, true, `${type} missing ${key}`); }
    const extra = type === 'workitem' ? { planId: 'wrong' } : { workItemId: 'wrong' };
    assert.equal((await getObjectHistory.handler({ ...args, ...extra }, ctx)).isError, true, `${type} wrong ID`);
    if (type !== 'workitem') assert.equal((await getObjectHistory.handler({ ...args, include_links: false }, ctx)).isError, true, type);
  }
  assert.equal((await getObjectHistory.handler({ type: 'collection', projectId: 'P', collectionId: 'abc' }, context(async () => response({})))).isError, true);
  assert.equal((await getObjectHistory.handler({ type: 'testrun', projectId: 'P', testRunId: 'P/TR-1' }, context(async () => response({})))).isError, true);
});


test('test run history diffs records by test case and iteration', async () => {
  const date = '2026-01-01T12:00:00Z';
  const record = (id: string, result: string, iteration = 0) => ({ id: `different-revision/${id}`, attributes: { result, iteration, updated: 'ignored' }, relationships: { testCase: { data: { id: `P/${id}` } } } });
  const ctx = context(async (name, args) => {
    if (name === 'getRevisions') return response([{ id: 'default/2', attributes: { created: date } }]);
    if (name === 'getRevision') return response({ attributes: { message: 'edit' } });
    if (name === 'getTestRun') return response({ attributes: { updated: args.revision === '1' ? '2026-01-01T11:00:00Z' : date } });
    if (name === 'getTestRecords') return response(args.revision === '1' ? [record('A', 'failed'), record('B', 'passed')] : [record('A', 'passed'), record('C', 'passed', 1)]);
    throw new Error(name);
  });
  const value = parse(await getObjectHistory.handler({ type: 'testrun', projectId: 'P', testRunId: 'T', limit: 1 }, ctx));
  const diff = value.entries[0].records;
  assert.deepEqual(diff.added, [{ testCaseProjectId: 'P', testCaseId: 'C', iteration: 1 }]);
  assert.deepEqual(diff.removed, [{ testCaseProjectId: 'P', testCaseId: 'B', iteration: 0 }]);
  assert.deepEqual(diff.changed, [{ record: { testCaseProjectId: 'P', testCaseId: 'A', iteration: 0 }, field: 'result', from: 'failed', to: 'passed' }]);
});

test('test run record creation, truncation and errors are reported', async () => {
  const date = '2026-01-01T12:00:00Z'; let mode = 'creation'; let pages = 0;
  const ctx = context(async (name, args) => {
    if (name === 'getRevisions') return response([{ id: 'default/1', attributes: { created: date } }]);
    if (name === 'getRevision') return response({ attributes: { message: 'created' } });
    if (name === 'getTestRun') return args.revision === '0' ? fail(404) : response({ attributes: { updated: date } });
    if (name === 'getTestRecords') {
      if (mode === 'error') return fail(500);
      pages++;
      return { content: [], structuredContent: { data: [{ attributes: { iteration: 0 }, relationships: { testCase: { data: { id: 'P/A' } } } }], ...(mode === 'truncated' ? { links: { next: 'next' } } : {}) } };
    }
    throw new Error(name);
  });
  const args = { type: 'testrun', projectId: 'P', testRunId: 'T' };
  const first = parse(await getObjectHistory.handler(args, ctx));
  assert.equal(first.entries[0].records.added.length, 1);
  mode = 'truncated'; pages = 0;
  assert.equal(parse(await getObjectHistory.handler(args, ctx)).entries[0].records.truncated, true);
  assert.equal(pages, 5);
  mode = 'error'; assert.equal((await getObjectHistory.handler(args, ctx)).isError, true);
});

test('bisect fallback works for forbidden, truncated and unmatched revision lists', async () => {
  for (const mode of ['forbidden', 'truncated', 'unmatched']) {
    const dates = ['2026-01-01T10:00:00Z', '2026-01-01T11:00:00Z'];
    const ctx = context(async (name, args) => {
      if (name === 'getRevisions') {
        if (mode === 'forbidden') return fail(403);
        if (mode === 'unmatched') return response([]);
        return { content: [], structuredContent: { data: [], links: { next: 'next' } } };
      }
      if (name === 'getProject') return Number(args.revision) >= 1 && Number(args.revision) <= 6 ? response({}) : fail(404);
      if (name === 'getRevision') return fail(403);
      if (name === 'getWorkItem') {
        const n = Number(args.revision ?? 6);
        if (n < 3 || n > 6) return fail(404);
        return response({ attributes: { updated: dates[n >= 5 ? 1 : 0], title: n >= 5 ? 'new' : 'old' } });
      }
      throw new Error(name);
    });
    const value = parse(await getObjectHistory.handler({ ...scope, limit: 2 }, ctx));
    assert.equal(value.lookup, 'bisect', mode);
    assert.deepEqual(value.entries.map((entry: any) => entry.revision), ['5', '3']);
    assert.equal(value.entries[0].revision_details, 'unavailable');
    assert.equal(value.stopped_reason, 'created');
  }
});

test('history reports call_budget with a resume cursor for completed entries', async () => {
  const older = '2026-01-01T12:00:00Z', newer = '2026-01-02T12:00:00Z';
  const ctx = context(async (name, args) => {
    if (name === 'getWorkItem') return response({ attributes: { updated: Number(args.revision ?? 500) >= 500 ? newer : older } });
    if (name === 'getRevisions') return response(String(args.query).includes('20260102') ? [{ id: 'default/500', attributes: { created: newer } }] : Array.from({ length: 300 }, (_, i) => ({ id: `default/${i + 2}`, attributes: { created: older } })));
    if (name === 'getRevision') return response({ attributes: { message: 'edit' } });
    throw new Error(name);
  });
  const value = parse(await getObjectHistory.handler(scope, ctx));
  assert.equal(value.stopped_reason, 'call_budget');
  assert.equal(value.next_before_revision, '500');
  assert.equal(value.entries.length, 1);
});

test('revision details forbidden does not fail the revision-list path', async () => {
  const date = '2026-01-01T12:00:00Z';
  const ctx = context(async (name, args) => {
    if (name === 'getRevisions') return response([{ id: 'default/1', attributes: { created: date } }]);
    if (name === 'getRevision') return fail(403);
    if (name === 'getWorkItem') return args.revision === '0' ? fail(404) : response({ attributes: { updated: date, title: 'created' } });
    throw new Error(name);
  });
  const value = parse(await getObjectHistory.handler(scope, ctx));
  assert.equal(value.lookup, 'revision_list');
  assert.equal(value.entries[0].revision_details, 'unavailable');
  assert.equal(value.stopped_reason, 'created');
});

test('bisect finds a narrow project revision window without exceeding the bound', async () => {
  const { findHead } = await import('../src/history-bisect.js');
  const seen: number[] = [];
  assert.equal(await findHead(async n => { seen.push(n); return n >= 10000 && n <= 11000; }), 11000);
  assert.ok(seen.every(n => n <= 2 ** 40));
  assert.equal(await findHead(async n => { assert.ok(n <= 2 ** 40); return true; }), 2 ** 40);
});

test('bisect propagates project errors and handles creation at revision one', async () => {
  const date = '2026-01-01T12:00:00Z'; let projectStatus = 500; const reads: string[] = [];
  const ctx = context(async (name, args) => {
    if (name === 'getRevisions') return fail(403);
    if (name === 'getProject') return projectStatus ? fail(projectStatus) : Number(args.revision) <= 3 ? response({}) : fail(404);
    if (name === 'getRevision') return fail(403);
    if (name === 'getWorkItem') { reads.push(String(args.revision)); return response({ attributes: { updated: date, title: 'created' } }); }
    throw new Error(name);
  });
  for (const code of [401, 500]) { projectStatus = code; const result = await getObjectHistory.handler(scope, ctx); assert.equal(result.isError, true); assert.match((result.content[0] as { text: string }).text, new RegExp(String(code))); }
  projectStatus = 0; const result = parse(await getObjectHistory.handler(scope, ctx));
  assert.equal(result.entries[0].revision, '1'); assert.equal(result.stopped_reason, 'created'); assert.ok(!reads.includes('0'));
});
