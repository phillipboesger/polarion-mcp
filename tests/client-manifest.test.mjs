import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import Ajv2020 from 'ajv/dist/2020.js';
import { countDomains, domains, renderSiteClientsBlock, renderSite } from '../scripts/render-site.mjs';
import { toolDefinitionMap } from '../build-tests/src/tools.js';
import { toolsetsForDefinition } from '../build-tests/src/toolsets.js';

const data = JSON.parse(fs.readFileSync('docs/clients.json', 'utf8'));
const schema = JSON.parse(fs.readFileSync('docs/clients.schema.json', 'utf8'));

test('integration map covers every non-docker client and every client has an icon', () => {
  const clientIds = new Set(data.clients.map(client => client.id));
  const mapped = data.map.flatMap(node => node.clients);
  const counts = new Map(mapped.map(id => [id, 0]));
  for (const id of mapped) counts.set(id, (counts.get(id) ?? 0) + 1);
  assert.equal(data.map.length, 8);
  assert.equal(data.map.filter(node => node.site !== false).length, 7);
  assert.equal(new Set(data.map.map(node => node.id)).size, 8);
  assert.equal(new Set(data.map.map(node => node.angle)).size, 8);
  for (const id of mapped) assert.ok(clientIds.has(id), `unknown map client ${id}`);
  for (const client of data.clients) {
    assert.ok(client.icon, `${client.id} is missing an icon`);
    if (client.id !== 'docker') assert.equal(counts.get(client.id), 1, `${client.id} must appear exactly once in the map`);
  }
  assert.equal(counts.get('docker') ?? 0, 0);
});

test('client manifest validates every client for local and server with a reason when unsupported', () => {
  const validate = new Ajv2020({ allErrors: true }).compile(schema);
  assert.ok(validate(data), JSON.stringify(validate.errors));
  const ids = new Set(data.clients.map(client => client.id));
  assert.equal(ids.size, data.clients.length);
  const setupIds = new Set(data.setups.map(setup => setup.id));
  assert.equal(setupIds.size, data.setups.length);
  assert.deepEqual(new Set(data.groups.flatMap(group => group.cards.flatMap(card => card.clients))), ids);
  assert.deepEqual(data.serverModes.map(mode => mode.id), ['local', 'server']);
  const used = new Set();
  for (const client of data.clients) {
    const modes = [client.local, client.server];
    assert.ok(modes.some(mode => !mode.reason), `${client.id} supports neither local nor server`);
    assert.ok(client[client.defaultMode].setup, `${client.id} default must be supported`);
    if (!client.local.reason) assert.equal(client.defaultMode, 'local', `${client.id} defaults to local when both work`);
    for (const connection of modes) {
      if (connection.reason) { assert.ok(connection.reason.trim()); continue; }
      assert.ok(setupIds.has(connection.setup), `${client.id} missing setup`);
      used.add(connection.setup);
      const setup = data.setups.find(setup => setup.id === connection.setup);
      const snippet = connection.snippet ?? setup.snippet;
      assert.ok(snippet.trim(), `${client.id} has an empty snippet`);
      if ((connection.language ?? setup.language) === 'json') assert.doesNotThrow(() => JSON.parse(snippet), client.id);
      if (connection.serverSetup) { assert.ok(setupIds.has(connection.serverSetup)); used.add(connection.serverSetup); }
    }
  }
  assert.deepEqual(used, setupIds, 'no abandoned setup definitions');
});

test('hosted connectors are server-only and generic clients cover both setups', () => {
  for (const id of ['claude-web-desktop', 'chatgpt-apps', 'claude-api', 'openai-api', 'copilot-studio']) {
    const client = data.clients.find(client => client.id === id);
    assert.equal(client.defaultMode, 'server');
    assert.ok(client.local.reason);
    assert.ok(client.server.serverSetup);
  }
  assert.equal(data.clients.find(client => client.id === 'claude-web-desktop').label, 'claude.ai');
  const other = data.clients.find(client => client.id === 'generic-stdio');
  for (const mode of ['local', 'server']) assert.ok(other[mode].setup);
  for (const id of ['claude-api', 'openai-api']) {
    const client = data.clients.find(client => client.id === id);
    const server = data.setups.find(setup => setup.id === client.server.serverSetup);
    assert.match(server.snippet, /MCP_ALLOWED_HOSTS=YOUR-SERVER/);
    assert.match(client.server.needs.join(' '), /HTTPS/);
  }
  const chatgpt = data.clients.find(client => client.id === 'chatgpt-apps');
  const server = data.setups.find(setup => setup.id === chatgpt.server.serverSetup);
  assert.match(server.snippet, /MCP_ALLOWED_REDIRECT_PRESETS=chatgpt/);
  assert.doesNotMatch(server.snippet, /MCP_ALLOWED_REDIRECT_PRESETS=claude/);
  const jetbrains = data.clients.find(client => client.id === 'jetbrains-ai');
  assert.ok(jetbrains.server.reason);
  assert.equal(jetbrains.defaultMode, 'local');
});

test('schema rejects the removed three-way connection model', () => {
  const validate = new Ajv2020({ allErrors: true }).compile(schema);
  const legacy = structuredClone(data);
  legacy.clients[0].connections = { npm: legacy.clients[0].local };
  assert.equal(validate(legacy), false);
  const noDefault = structuredClone(data);
  noDefault.clients[0].defaultMode = 'remote';
  assert.equal(validate(noDefault), false);
  const noReason = structuredClone(data);
  noReason.clients.find(client => client.local.reason).local = {};
  assert.equal(validate(noReason), false);
});

test('every client has a guide with the required sections and the site links to it once', () => {
  const html = renderSite();
  for (const client of data.clients) {
    const guide = fs.readFileSync(`docs/guides/clients/${client.id}.md`, 'utf8');
    for (const section of ['Prerequisites', 'Steps', 'Check', 'If it fails']) assert.match(guide, new RegExp(`^## ${section}$`, 'm'), `${client.id} lacks ${section}`);
    assert.equal(html.split(`docs/guides/clients/${client.id}.md`).length - 1, 1, `${client.id} must be linked exactly once`);
  }
  const block = /<!-- clients:start -->([\s\S]*?)<!-- clients:end -->/.exec(html)[1];
  assert.doesNotMatch(block, /<ol|<pre|setup-steps/);
});

test('domain counts cover every generated tool once and match runtime toolset classification', () => {
  const source = fs.readFileSync('src/tools.ts', 'utf8');
  const result = countDomains(source);
  assert.equal(result.total, toolDefinitionMap.size);
  const merged = { collections: 'plans', users: 'projects', jobs: 'admin' };
  const expected = Object.fromEntries(domains.map(domain => [domain.id, 0]));
  for (const definition of toolDefinitionMap.values()) {
    const key = toolsetsForDefinition(definition)[0];
    expected[merged[key] || key]++;
    const segments = definition.pathTemplate.toLowerCase().split('/').filter(Boolean);
    const classified = domains.find(domain => domain.segments.some(segment => segments.includes(segment)));
    assert.equal(classified.id, merged[key] || key, definition.name);
  }
  assert.deepEqual(result.counts, expected);
  assert.equal(Object.values(result.counts).reduce((sum, n) => sum + n, 0), result.total);
  assert.throws(() => countDomains('no tool definitions'), /derive/);
  assert.throws(() => countDomains('["unknown", {\npathTemplate: "/unknown"'), /Unclassified/);
});

test('schema rejects unsafe source URLs and the site escapes manifest content', () => {
  const validate = new Ajv2020({ allErrors: true }).compile(schema);
  for (const source of ['javascript:alert(1)', 'http://example.com', 'data:text/html,test', 'not a URL']) {
    const manifest = structuredClone(data);
    manifest.clients[0].sources[0] = source;
    assert.equal(validate(manifest), false, source);
  }
  const manifest = structuredClone(data);
  manifest.clients[0].name = '<img src=x onerror=alert(1)>';
  assert.doesNotMatch(renderSiteClientsBlock(manifest), /<img src=x/);
});

test('HTML references resolve and the landing page keeps essential content inline', () => {
  const html = fs.readFileSync('docs/index.html', 'utf8');
  for (const match of html.matchAll(/(?:href|src)="([^"#][^"]*)"/g)) {
    const url = match[1];
    if (/^(https:|data:)/.test(url)) continue;
    assert.doesNotMatch(url, /^https?:/);
    const target = `docs/${url.split(/[?#]/)[0]}`;
    const exists = fs.existsSync(target) || (target.endsWith('.html') && fs.existsSync(target.replace(/\.html$/, '.md')));
    assert.ok(exists, `missing website reference ${url}`);
  }
  assert.doesNotMatch(html, /(?:\bverified\b|unverified|client-status)/i);
  assert.doesNotMatch(fs.readFileSync('README.md', 'utf8'), /unverified/i);
  assert.doesNotMatch(html, /—/);
  assert.doesNotMatch(html, /github\.com[^"\s]+\/discussions/);
});

const connections = data.clients.flatMap(client => ['local', 'server'].filter(mode => !client[mode].reason).map(mode => ({ client, mode, connection: client[mode] })));
const clientById = id => data.clients.find(client => client.id === id);

test('K1: prompts that ask for getCurrentUser expect the user, not projects', () => {
  for (const { client, mode, connection } of connections) {
    if (!(connection.verify.prompt || "").includes('getCurrentUser')) continue;
    assert.match(connection.verify.expect, /user/i, `${client.id}/${mode}`);
    assert.doesNotMatch(connection.verify.expect, /project/i, `${client.id}/${mode}`);
  }
});

test('K10: every supported mode has steps, a prerequisite server, a check and failure fixes including 401', () => {
  for (const { client, mode, connection } of connections) {
    assert.ok(connection.steps.length >= 2, `${client.id}/${mode} steps`);
    assert.ok((connection.verify.prompt || connection.verify.action) && connection.verify.expect, `${client.id}/${mode} verify`);
    assert.ok(connection.fails.length >= 2, `${client.id}/${mode} needs at least two failure fixes`);
    assert.ok(connection.fails.some(fail => /401/.test(fail.symptom)), `${client.id}/${mode} needs a 401 fix`);
    if (mode === 'server' && !(connection.verify.prompt || "").startsWith('curl') && !['n8n', 'rest-wrapper', 'docker'].includes(client.id)) {
      assert.ok(connection.serverSetup, `${client.id}/${mode} must show the server it needs`);
    }
  }
});

test('K2: every server example uses a known redirect preset and the image tag of this release', () => {
  const presets = new Set(['claude', 'chatgpt', 'vscode', 'cursor', 'copilot-studio', 'gemini', 'm365', 'mistral', 'loopback']);
  const { version } = JSON.parse(fs.readFileSync('package.json', 'utf8'));
  for (const setup of data.setups) {
    for (const [, value] of setup.snippet.matchAll(/MCP_ALLOWED_REDIRECT_PRESETS=([\w,-]+)/g)) {
      for (const preset of value.split(',')) assert.ok(presets.has(preset), `${setup.id}: unknown preset ${preset}`);
    }
    for (const [, tag] of setup.snippet.matchAll(/ghcr\.io\/phillipboesger\/polarion-mcp:([\w.-]+)/g)) assert.equal(tag, version, `${setup.id} image tag`);
  }
});

test('K3: Microsoft 365 Copilot sits under Microsoft, is server only and uses the m365 preset', () => {
  const client = clientById('m365-copilot');
  const microsoft = data.groups[0].cards.find(card => card.id === 'microsoft');
  assert.ok(microsoft.clients.includes('m365-copilot'));
  assert.ok(client.local.reason);
  assert.match(data.setups.find(setup => setup.id === client.server.serverSetup).snippet, /MCP_ALLOWED_REDIRECT_PRESETS=m365/);
  assert.deepEqual(client.redirectUris.map(entry => entry.uri), ['https://teams.microsoft.com/api/platform/v1.0/oAuthRedirect']);
});

test('K4/K5: self-hosted models and Mistral Le Chat have their own entries', () => {
  const selfHosted = clientById('self-hosted');
  assert.match(selfHosted.note, /only supply the model/);
  assert.match(selfHosted.note, /tool calling/);
  assert.ok(selfHosted.server.alternative.snippet.includes('streamable-http'));
  assert.ok(data.groups[0].cards.find(card => card.id === 'mistral').clients.includes('mistral-le-chat'));
  assert.doesNotMatch(data.setups.find(setup => setup.id === clientById('mistral-le-chat').server.serverSetup).snippet, /PRESETS=mistral/, 'no undocumented callback may be presented as a preset');
});

test('K6: GitHub Copilot covers five IDEs with one shared snippet and keeps the old guide', () => {
  const copilot = clientById('github-copilot');
  assert.deepEqual(copilot.variants.map(variant => variant.id), ['vscode', 'visual-studio', 'jetbrains', 'eclipse', 'xcode']);
  for (const variant of copilot.variants) assert.ok(variant.minVersion && variant.openSteps.length, variant.id);
  assert.deepEqual(copilot.legacyIds, ['vscode-copilot']);
  assert.match(fs.readFileSync('docs/guides/clients/vscode-copilot.md', 'utf8'), /github-copilot\.md/);
  assert.match(copilot.note, /MCP servers in Copilot/);
  assert.equal(clientById('vscode-copilot'), undefined);
});

test('K7: Antigravity uses serverUrl for remote servers and keeps the Gemini CLI link', () => {
  const agy = clientById('antigravity');
  const remote = data.setups.find(setup => setup.id === agy.server.setup).snippet;
  assert.doesNotThrow(() => JSON.parse(remote));
  assert.ok(JSON.parse(remote).mcpServers.polarion.serverUrl);
  assert.doesNotMatch(remote, /httpUrl|"url"/);
  assert.deepEqual(agy.legacyIds, ['gemini-cli']);
  assert.match(fs.readFileSync('docs/guides/clients/gemini-cli.md', 'utf8'), /antigravity\.md/);
});

test('K12: FAQ entries are short, have ids and cover the required topics', () => {
  const entries = [...data.faq, ...data.faqMore];
  assert.equal(new Set(entries.map(entry => entry.id)).size, entries.length);
  for (const entry of entries) assert.ok(entry.q.length + entry.a.length <= 500, `${entry.id} is ${entry.q.length + entry.a.length} characters`);
  const required = ['rest-disabled-404', 'request-rejected-400', 'tool-limit', 'org-mcp-policy', 'corporate-proxy', 'pat-disabled-or-expired', 'self-hosted-no-tool-calls', 'pat-401', 'forbidden-403', 'unreachable-503', 'rate-limit-429', 'oauth-loop'];
  for (const id of required) assert.ok(entries.some(entry => entry.id === id), `missing FAQ ${id}`);
});

test('K13: manifest and generated guides contain no em dashes or stock AI words', () => {
  const stock = /\b(delve|tapestry|testament|seamless(ly)?|leverag(e|es|ing)|unlock(s|ing)?|pivotal|elevate|game-chang\w+)\b/i;
  const files = ['docs/clients.json', 'docs/clients.md', 'docs/guides/local-npm.md', 'docs/guides/server-docker.md', ...fs.readdirSync('docs/guides/clients').map(file => `docs/guides/clients/${file}`)];
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    assert.ok(!text.includes('—'), `${file} contains an em dash`);
    assert.doesNotMatch(text, stock, file);
  }
});

test('K2: the compose file in the Server guide is the example file and every overlay uses a known preset', () => {
  const guide = fs.readFileSync('docs/guides/server-docker.md', 'utf8');
  const base = fs.readFileSync('docs/examples/compose.yaml', 'utf8').trimEnd();
  assert.ok(guide.includes(`\`\`\`yaml\n${base}\n\`\`\``), 'guide compose block differs from docs/examples/compose.yaml');
  assert.ok(guide.includes(fs.readFileSync('docs/examples/Caddyfile', 'utf8').trimEnd()));
  const { version } = JSON.parse(fs.readFileSync('package.json', 'utf8'));
  assert.ok(base.includes(`polarion-mcp:${version}`));
  assert.doesNotMatch(base, /REDIRECT/, 'the base has no redirect setting; overlays add it');
  const presets = new Set(['claude', 'chatgpt', 'vscode', 'cursor', 'copilot-studio', 'gemini', 'm365', 'mistral', 'loopback']);
  const overlays = fs.readdirSync('docs/examples/overlays');
  assert.deepEqual(overlays.sort(), ['chatgpt.yaml', 'claude.yaml', 'm365.yaml', 'mistral.yaml', 'proxy.yaml']);
  for (const file of overlays) {
    const text = fs.readFileSync(`docs/examples/overlays/${file}`, 'utf8');
    assert.match(text, /^services:\n {2}mcp:\n {4}environment:\n/m, file);
    for (const [, preset] of text.matchAll(/MCP_ALLOWED_REDIRECT_PRESETS: ([\w,-]+)/g)) assert.ok(presets.has(preset), `${file}: ${preset}`);
    assert.ok(guide.includes(`\`${file}\``), `${file} is not in the guide table`);
  }
  assert.match(fs.readFileSync('docs/troubleshooting.md', 'utf8'), /ALLOWED_HOSTS recipe/);
});

test('T8.5: a verified block must be complete and the schema rejects partial ones', () => {
  const validate = new Ajv2020({ allErrors: true }).compile(schema);
  const copy = structuredClone(data);
  copy.clients[0].verified = { local: { date: '2026-10-30', mcpVersion: '1.4.5', polarion: '2606', client: 'Claude Desktop', clientVersion: '1.0', by: 'Phillip', evidence: 'screenshot' } };
  assert.ok(validate(copy), JSON.stringify(validate.errors));
  delete copy.clients[0].verified.local.evidence;
  assert.equal(validate(copy), false);
});

test('verification labels: docs by default, developer only with a verified block', async () => {
  const { renderClientsBlock, renderClientGuide } = await import('../scripts/render-clients.mjs');
  const copy = structuredClone(data);
  const target = copy.clients.find(entry => entry.id === 'claude-code');
  delete target.verified;
  assert.match(renderClientsBlock(copy), new RegExp(`${target.name} \\| Yes \\(vendor docs\\)`));
  assert.match(renderClientGuide(copy, target), /Local: based on vendor docs, not tested by us/);
  target.verified = { local: { date: '2026-10-30', mcpVersion: '1.4.5', polarion: '2606', client: 'Claude Code', clientVersion: '2.0', by: 'Phillip', evidence: 'log' } };
  assert.match(renderClientsBlock(copy), new RegExp(`${target.name} \\| Yes \\(tested\\)`));
  assert.match(renderClientGuide(copy, target), /Local: tested by us/);
});

test('README overview lists every client exactly once', async () => {
  const { renderReadmeClientsBlock, guideUrl } = await import('../scripts/render-clients.mjs');
  const manifest = JSON.parse(fs.readFileSync(new URL('../docs/clients.json', import.meta.url), 'utf8'));
  const stray = { ...manifest.clients[0], id: 'stray', label: 'Stray', provider: 'unknown-vendor' };
  const block = renderReadmeClientsBlock({ clients: [...manifest.clients, stray] });
  for (const client of [...manifest.clients, stray]) assert.equal(block.split(`](${guideUrl(client.id)})`).length - 1, 1, client.id);
});

test('client matrix stays concise and guides link to supported recipes', () => {
  const index = fs.readFileSync('docs/clients.md', 'utf8');
  assert.doesNotMatch(index, /^#+ (More questions|Server prerequisites|Tool list)/m);
  assert.ok(index.trim().split(/\s+/).length <= 700);
  for (const file of fs.readdirSync('docs/guides/clients')) {
    assert.doesNotMatch(fs.readFileSync(`docs/guides/clients/${file}`, 'utf8'), /Server example \(Docker team server\)/, file);
  }
  for (const client of data.clients) {
    const guide = fs.readFileSync(`docs/guides/clients/${client.id}.md`, 'utf8');
    if (!client.local.reason) assert.ok(guide.includes('../local-npm.md'), client.id);
    if (!client.server.reason) assert.ok(guide.includes('../connect-to-server.md'), client.id);
  }
});
