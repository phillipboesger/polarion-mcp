import test from 'node:test';
import assert from 'node:assert/strict';
import { convertMarkdownRequestBody } from '../src/markdown-input.js';

const body = (value: unknown) => ({ data: { attributes: { description: { type: 'text/markdown', value } } } });
const html = (value: string) => (convertMarkdownRequestBody(body(value)).body as any).data.attributes.description.value as string;

test('escapes HTML and unsafe links, and disables images', () => {
  const result = html('<script>alert(1)</script> ![x](x "onerror=alert(1)") [x](javascript:alert(1))');
  assert.doesNotMatch(result, /<script|<img|href="javascript:/i);
  assert.match(result, /&lt;script&gt;/);
});

test('renders tables, code, nested lists and safe Polarion links', () => {
  const result = html('| a | b |\n| - | - |\n| 1 | 2 |\n\n```js\nx < 1\n```\n\n- one\n  - two\n\n[work](polarion:PROJ/WI-1)');
  for (const marker of ['<table>', '<code', '<ul>', 'polarion-rte-link', 'data-scope="PROJ"', 'data-item-id="WI-1"']) assert.ok(result.includes(marker), marker);
  assert.equal(html('[keep me](polarion:WI-1)'), '<p>keep me</p>\n');
  const nested = html('[see <http://x.example>](polarion:PROJ/WI-1)');
  assert.doesNotMatch(nested, /<a |<\/a>/);
  assert.match(nested, /data-item-id="WI-1"/);
  const many = { data: Array.from({ length: 6 }, () => ({ attributes: { description: { type: 'text/markdown', value: 'a'.repeat(100000) } } })) };
  assert.throws(() => convertMarkdownRequestBody(many), /in one request/);
  assert.doesNotMatch(html('[x](polarion:PROJ/WI-1%22%20onmouseover=bad)'), /polarion-rte-link/);
  assert.doesNotMatch(html('[<x>](https://example.com "" <x>")'), /<x>/);
});

test('enforces input type and length including boundaries', () => {
  for (const value of [null, 1, {}, 'a'.repeat(100001)]) assert.throws(() => convertMarkdownRequestBody(body(value)), /Markdown/);
  assert.equal(html(''), '');
  assert.ok(html('a'.repeat(100000)).length > 100000);
});

test('converts only top-level attributes on each resource and multipart resource', () => {
  const original = { data: [{ attributes: { custom: { type: 'text/markdown', value: '**x**' }, nested: { x: { type: 'text/markdown', value: 'x' } }, plain: { type: 'text/plain', value: ' x ' }, html: { type: 'text/html', value: '<p>x</p>' } } }, { attributes: { text: { type: 'text/markdown', value: 'comment' } } }], meta: { type: 'text/markdown', value: 'x' } };
  const converted = convertMarkdownRequestBody(original).body as any;
  assert.equal(converted.data[0].attributes.custom.value, '<p><strong>x</strong></p>\n');
  assert.equal(converted.data[1].attributes.text.type, 'text/html');
  assert.deepEqual(converted.data[0].attributes.nested, original.data[0].attributes.nested);
  assert.deepEqual(converted.data[0].attributes.plain, original.data[0].attributes.plain);
  assert.deepEqual(converted.data[0].attributes.html, original.data[0].attributes.html);
  assert.deepEqual(converted.meta, original.meta);
  assert.equal((convertMarkdownRequestBody({ resource: original }).body as any).resource.data[1].attributes.text.type, 'text/html');
  const stringPart = convertMarkdownRequestBody({ resource: JSON.stringify(original) }).body as any;
  assert.equal(JSON.parse(stringPart.resource).data[1].attributes.text.type, 'text/html');
  assert.throws(() => convertMarkdownRequestBody({ resource: JSON.stringify(body(null)) }), /Markdown/);
});

test('direct calls, dry runs and Code Mode convert before writing and verify read-back', async () => {
  const { createServer } = await import('node:http');
  const { createPolarionServer } = await import('../src/server.js');
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
  const { hashAuditValue } = await import('../src/extensions.js');
  let stored: any = { type: 'text/html', value: '<p>old</p>' };
  let writes = 0;
  const upstream = createServer((req, res) => {
    let data = '';
    req.on('data', chunk => { data += chunk; });
    req.on('end', () => {
      if (req.method === 'PATCH') { stored = JSON.parse(data).data.attributes.description; writes++; res.writeHead(204).end(); return; }
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ data: { type: 'workitems', id: 'P/WI-1', attributes: { description: stored } } }));
    });
  });
  await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', resolve));
  const address = upstream.address();
  assert.ok(address && typeof address !== 'string');
  const saved = { mode: process.env.MCP_MODE, token: process.env.BEARER_TOKEN };
  process.env.BEARER_TOKEN = 'test-token';
  const args = { projectId: 'P', workItemId: 'WI-1', requestBody: { data: { type: 'workitems', id: 'P/WI-1', attributes: { description: { type: 'text/markdown', value: '**new**' } } } } };
  try {
    for (const mode of ['full', 'code']) {
      process.env.MCP_MODE = mode;
      const events: any[] = [];
      const server = createPolarionServer({ apiBaseUrl: `http://127.0.0.1:${address.port}`, extensions: { auditSink: { record: event => { events.push(event); } } } });
      const client = new Client({ name: 'markdown-test', version: '1' });
      const [a, b] = InMemoryTransport.createLinkedPair();
      await server.connect(b); await client.connect(a);
      try {
        if (mode === 'full') {
          const tool = (await client.listTools()).tools.find(item => item.name === 'patchWorkItem');
          assert.match(JSON.stringify(tool?.inputSchema), /text\/markdown/);
        } else {
          const search = await client.callTool({ name: 'search', arguments: { detail: ['patchWorkItem'] } });
          assert.match(JSON.stringify(search), /text\/markdown/);
        }
        const call = async (dry = false) => mode === 'full'
          ? client.callTool({ name: 'patchWorkItem', arguments: { ...args, dry_run: dry } })
          : client.callTool({ name: 'execute', arguments: { code: `return await polarion.patchWorkItem(${JSON.stringify({ ...args, dry_run: dry })})` } });
        const prior = writes;
        const preview = await call(true);
        assert.equal(preview.isError, undefined, JSON.stringify(preview));
        assert.match(JSON.stringify(preview), /converted from Markdown/i);
        assert.match(JSON.stringify(preview), /<strong>new<\/strong>/);
        assert.equal(writes, prior);
        const result = await call();
        assert.equal(result.isError, undefined, JSON.stringify(result));
        assert.match(JSON.stringify(result), /verified/);
        assert.equal(stored.type, 'text/html');
        assert.equal(stored.value, '<p><strong>new</strong></p>\n');
        assert.equal(writes, prior + 1);
        const expectedArgs = { ...args, dry_run: false };
        assert.ok(events.some(event => event.tool === 'patchWorkItem' && event.argsHash === hashAuditValue(expectedArgs)));
        const invalid = { ...args, requestBody: { data: { type: 'workitems', attributes: { description: { type: 'text/markdown', value: null } } } } };
        const rejected = mode === 'full' ? await client.callTool({ name: 'patchWorkItem', arguments: invalid }) : await client.callTool({ name: 'execute', arguments: { code: `return await polarion.patchWorkItem(${JSON.stringify(invalid)})` } });
        assert.equal(rejected.isError, true);
        assert.equal(writes, prior + 1);
      } finally { await client.close(); await server.close(); }
    }
  } finally {
    if (saved.mode === undefined) delete process.env.MCP_MODE; else process.env.MCP_MODE = saved.mode;
    if (saved.token === undefined) delete process.env.BEARER_TOKEN; else process.env.BEARER_TOKEN = saved.token;
    await new Promise<void>(resolve => upstream.close(() => resolve()));
  }
});
