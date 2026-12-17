#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoBlob = 'https://github.com/phillipboesger/polarion-mcp/blob/main';
export const guideUrl = id => `${repoBlob}/docs/guides/clients/${id}.md`;
export const modes = ['local', 'server'];
const modeLabel = { local: 'Local', server: 'Server' };
const modeGuide = { local: 'local-npm.md', server: 'server-docker.md' };
const fence = (language, code) => `\`\`\`${language === 'text' ? '' : language}\n${code}\n\`\`\``;
const supported = connection => !connection.reason;
export const requirement = connection => supported(connection) ? (connection.needs ?? []).join('; ') : connection.reason;
// "Verified by developer" needs a dated `verified` block; everything else rests on the vendor documentation.
const verifiedByDeveloper = (client, mode) => Boolean(client.verified?.[mode]);
const cell = (client, mode) => supported(client[mode]) ? `Yes (${verifiedByDeveloper(client, mode) ? 'tested' : 'vendor docs'})` : 'No';

export function renderClientsBlock(manifest) {
  return [
    '| Client | Local | Server | Guide |',
    '|---|---|---|---|',
    ...manifest.clients.map(client => `| ${client.name} | ${cell(client, 'local')} | ${cell(client, 'server')} | [Open guide](${guideUrl(client.id)}) |`),
  ].join('\n');
}

// The README shows one short row per vendor; the full local/server matrix lives in docs/clients.md.
const readmeRows = [
  ['Claude', ['claude']],
  ['ChatGPT / OpenAI', ['openai']],
  ['Microsoft', ['microsoft']],
  ['Google', ['google']],
  ['Mistral', ['mistral']],
  ['Editors and IDEs', ['tools']],
  ['Self-hosted, automation, custom', ['custom', 'other']],
];

export function renderReadmeClientsBlock(manifest) {
  const known = new Set(readmeRows.flatMap(([, providers]) => providers));
  const link = client => `[${client.label ?? client.name}](${guideUrl(client.id)})`;
  const rows = readmeRows.flatMap(([title, providers], index) => {
    // Unknown providers land in the last row so no client silently disappears.
    const last = index === readmeRows.length - 1;
    const clients = manifest.clients.filter(client => providers.includes(client.provider) || (last && !known.has(client.provider)));
    if (!clients.length) return [];
    const cellFor = local => clients.filter(client => supported(client.local) === local).map(link).join(' · ') || 'none';
    return [`| **${title}** | ${cellFor(true)} | ${cellFor(false)} |`];
  });
  return ['| You use | Runs on your computer | Needs a server |', '|---|---|---|', ...rows].join('\n');
}

function renderConnection(manifest, client, mode, part) {
  const connection = client[mode];
  const setup = manifest.setups.find(item => item.id === connection.setup);
  if (part === 'prerequisites') {
    const lines = [`- [${manifest.serverModes.find(item => item.id === mode).label} guide](../${modeGuide[mode]}): start here if you have not set it up yet.`, ...(connection.needs ?? []).map(need => `- ${need}`)];
    const serverSetup = connection.serverSetup && manifest.setups.find(item => item.id === connection.serverSetup);
    const server = serverSetup ? `\n\nServer example (${serverSetup.title}):\n\n${fence(serverSetup.language, serverSetup.snippet)}\n\n${serverSetup.note}` : '';
    return `${lines.join('\n')}${server}`;
  }
  if (part === 'steps') {
    const snippet = connection.snippet ?? setup.snippet;
    const language = connection.language ?? setup.language;
    const note = [connection.note || setup.note, connection.teamNote].filter(Boolean).join('\n\n');
    const alt = connection.alternative;
    const alternative = alt ? `\n\n#### Alternative: ${alt.title}\n\n${[alt.description, ...(alt.needs ?? []).map(need => `Needs: ${need}.`)].filter(Boolean).join(' ')}\n\n${alt.steps.map((step, i) => `${i + 1}. ${step}`).join('\n')}\n\n${fence(alt.language ?? 'text', alt.snippet)}${alt.note ? `\n\n${alt.note}` : ''}` : '';
    return `${connection.steps.map((step, i) => `${i + 1}. ${step}`).join('\n')}${snippet ? `\n\n${fence(language, snippet)}` : ''}${note ? `\n\n${note}` : ''}${alternative}`;
  }
  if (part === 'check') return `${connection.verify.action ? `Do: \`${connection.verify.action}\`` : `Ask your assistant: \`${connection.verify.prompt}\``}\n\nExpected: ${connection.verify.expect}`;
  return `| Symptom | Fix |\n|---|---|\n${connection.fails.map(fail => `| ${fail.symptom} | ${fail.fix} |`).join('\n')}`;
}

// Label a vendor link by its URL (host + path) since page titles are not in the manifest.
const linkLabel = source => { const url = new URL(source); return `${url.hostname.replace(/^www\./, '')}${url.pathname.replace(/\/$/, '')}`; };

export function renderClientGuide(manifest, client) {
  const active = modes.filter(mode => supported(client[mode]));
  const section = (title, part) => `## ${title}\n\n${active.map(mode => `### ${modeLabel[mode]}\n\n${renderConnection(manifest, client, mode, part)}`).join('\n\n')}`;
  const unsupported = modes.filter(mode => !supported(client[mode])).map(mode => `- **${modeLabel[mode]} is not supported:** ${client[mode].reason}`);
  const vendorLinks = client.sources.filter(source => !source.includes('github.com/phillipboesger') && !/\/blob\/[0-9a-f]{40}\//.test(source)).slice(0, 3);
  const vendorLine = vendorLinks.length ? `\n\n${client.thirdPartySources ? 'Third-party guides' : 'Documentation'}: ${vendorLinks.map(source => `[${linkLabel(source)}](${source})`).join(', ')}` : '';
  const sources = client.sources.map(source => `- [${source.includes('github.com/phillipboesger') ? 'Server implementation' : linkLabel(source)}](${source})`);
  const unverified = client.unverified?.length ? `\n\nNot confirmed in the vendor documentation:\n\n${client.unverified.map(item => `- ${item}`).join('\n')}` : '';
  const verifiedLines = modes.filter(mode => client.verified?.[mode]).map(mode => { const v = client.verified[mode]; return `- ${modeLabel[mode]}: verified on ${v.date} with ${v.client} ${v.clientVersion}, polarion-mcp ${v.mcpVersion}, Polarion ${v.polarion} (${v.evidence}).`; });
  const statusLines = modes.filter(mode => supported(client[mode])).map(mode => `- ${modeLabel[mode]}: ${verifiedByDeveloper(client, mode) ? 'tested by us' : 'based on vendor docs, not tested by us'}`);
  const status = `\n\nVerification status:\n\n${statusLines.join('\n')}`;
  const verified = verifiedLines.length ? `\n\nVerified end to end:\n\n${verifiedLines.join('\n')}` : '';
  const notes = [client.note, client.referenceNote].filter(Boolean).join(' ');
  const variants = client.variants ? `\n\n## IDE variants\n\nThe snippets below are the same in every IDE. Only the way to open the configuration and the minimum version differ.\n\n${client.variants.map(variant => `### ${variant.label}\n\nNeeds: ${variant.minVersion}.\n\n${variant.openSteps.map((step, i) => `${i + 1}. ${step}`).join('\n')}`).join('\n\n')}` : '';
  return `# Connect ${client.name}\n\n${client.summary} Default: **${modeLabel[client.defaultMode]}**.${vendorLine}${status}${notes ? `\n\n${notes}` : ''}${unsupported.length ? `\n\n${unsupported.join('\n')}` : ''}${variants}\n\n${section('Prerequisites', 'prerequisites')}\n\n${section('Steps', 'steps')}\n\n${section('Check', 'check')}\n\n${section('If it fails', 'fails')}\n\n## Sources\n\n${client.thirdPartySources ? 'Checked against third-party guides' : 'Checked against the vendor documentation'} on ${client.checked}.\n\n${sources.join('\n')}${verified}${unverified}\n\nBack to the [client index](../../clients.md).\n`;
}

export function renderClientIndex(manifest) {
  return `# Connect your client\n\nThe landing page lists every client and links here. Pick the guide for your client.\n\n## Two setups\n\n- **Local:** your client starts \`npx -y polarion-mcp\` on your computer. Needs Node.js 22+ and a Polarion token. See [Local setup](guides/local-npm.md).\n- **Server:** you host the server with Docker and the client connects by URL. Cloud clients (claude.ai, ChatGPT) also need public HTTPS and OAuth. See [Server setup](guides/server-docker.md).\n\nConnecting to a team's server URL is the client side of the Server setup: it needs a running server, yours or your team's.\n\n## Clients\n\n${renderClientsBlock(manifest)}\n\nGuides record the vendor sources checked on ${manifest.checked}. In the table, **tested** means the maintainer ran the setup end to end and recorded it in a dated \`verified\` block in the guide. **vendor docs** means the setup follows the vendor documentation but was not run by the maintainer. The source of truth is [clients.json](clients.json); run \`npm run docs:clients\` and \`npm run docs:site\` after editing it.\n\n## Server prerequisites\n\nCloud connectors need a server reachable by their provider. Deploy Streamable HTTP with TLS, \`MCP_PUBLIC_URL\`, a stable \`MCP_TOKEN_SECRET\`, trusted proxy settings, and exact OAuth redirect allowlists. Claude can use \`MCP_ALLOWED_REDIRECT_PRESETS=claude\`, ChatGPT \`chatgpt\` and Microsoft 365 Copilot \`m365\`. Use DCR unless CIMD is explicitly enabled on the server. Follow [deployment](deployment.md) for TLS and OAuth, and see [security](security.md) and [configuration](configuration.md).\n\n## Tool list and read-only mode\n\nThe server lists two tools, \`search\` and \`execute\` (Code Mode), so client tool-count limits do not apply. Choose what fits the setup:\n\n- **Local stdio clients (Claude Desktop, Claude Code, Codex, VS Code, Cursor, Windsurf, Antigravity):** nothing to set. Add \`MCP_READ_ONLY=true\` to remove write access. A client that cannot approve \`execute\` (for example \`codex exec\`) needs \`MCP_MODE=full\` or \`MCP_READ_ONLY=true\`.\n- **HTTP clients (claude.ai, ChatGPT, Copilot Studio):** the server administrator can set \`MCP_READ_ONLY\` for every connection.\n- **Only some operations:** \`MCP_TOOLS\` limits the server to the operations you list, for example \`all-reads,patchWorkItem\`. See [Restrict what the AI can do](safe-writing.md#profiles-tool-allowlists-and-policy).\n- **REST wrapper clients:** \`/api/tools\` lists the wrapper's configured operations. The wrapper does not use Code Mode; use the MCP endpoint for it.\n\nSee [Code Mode](code-mode.md) and [configuration](configuration.md) for the modes and settings.\n\n## More questions\n\n${(manifest.faqMore || []).map(item => `### ${item.q}\n\n${item.a}`).join('\n\n')}\n`;
}

export const renderReadmeFaq = manifest => `${manifest.faq.map(item => `<details><summary>${item.q}</summary>\n\n${item.a}\n\n</details>`).join('\n')}\n\nMore answers: [docs/clients.md](docs/clients.md#more-questions).`;

// docs/troubleshooting.md answers these in its error table, so its Q&A list leaves them out.
export const ERROR_TABLE_FAQ = new Set(['pat-401', 'forbidden-403', 'unreachable-503', 'rate-limit-429', 'request-rejected-400', 'rest-disabled-404']);
export const renderFaqList = manifest => (manifest.faqMore || []).filter(item => !ERROR_TABLE_FAQ.has(item.id)).map(item => `**${item.q}**\n${item.a}`).join('\n\n');

// Old client ids keep a stub so existing links to the previous guide still resolve.
export const renderLegacyStub = client => `# ${client.name} has moved\n\nThis guide is now [Connect ${client.name}](${client.id}.md).\n`;

// Every generated file as [repo-relative path, content]. The checker compares these to disk.
export function renderGuides(manifest) {
  return [
    ['docs/clients.md', renderClientIndex(manifest)],
    ...manifest.clients.map(client => [`docs/guides/clients/${client.id}.md`, renderClientGuide(manifest, client)]),
    ...manifest.clients.flatMap(client => (client.legacyIds ?? []).map(id => [`docs/guides/clients/${id}.md`, renderLegacyStub(client)])),
  ];
}

const eol = text => (text.includes('\r\n') ? '\r\n' : '\n');

export function updateReadme(rootDir = root) {
  const readmePath = path.join(rootDir, 'README.md');
  const readme = fs.readFileSync(readmePath, 'utf8');
  const manifest = JSON.parse(fs.readFileSync(path.join(rootDir, 'docs/clients.json'), 'utf8'));
  const marker = /<!-- clients:start -->[\s\S]*?<!-- clients:end -->/;
  if (!marker.test(readme)) throw new Error('README.md must contain one clients marker block');
  const faqMarker = /<!-- faq:start -->[\s\S]*?<!-- faq:end -->/;
  if (!faqMarker.test(readme)) throw new Error('README.md must contain one faq marker block');
  const troublePath = path.join(rootDir, 'docs/troubleshooting.md');
  const trouble = fs.readFileSync(troublePath, 'utf8');
  const troubleMarker = /<!-- faq:start -->[\s\S]*?<!-- faq:end -->/;
  if (!troubleMarker.test(trouble)) throw new Error('docs/troubleshooting.md must contain one faq marker block');
  fs.writeFileSync(troublePath, trouble.replace(troubleMarker, () => `<!-- faq:start -->${eol(trouble)}${renderFaqList(manifest).replace(/\n/g, eol(trouble))}${eol(trouble)}<!-- faq:end -->`));
  fs.writeFileSync(readmePath, readme.replace(marker, `<!-- clients:start -->\n${renderReadmeClientsBlock(manifest)}\n<!-- clients:end -->`).replace(faqMarker, () => `<!-- faq:start -->\n${renderReadmeFaq(manifest)}\n<!-- faq:end -->`));
  for (const [file, content] of renderGuides(manifest)) {
    fs.mkdirSync(path.dirname(path.join(rootDir, file)), { recursive: true });
    const existing = fs.existsSync(path.join(rootDir, file)) ? fs.readFileSync(path.join(rootDir, file), 'utf8') : '';
    const nav = existing.match(/<!-- book-nav:start -->[\s\S]*?<!-- book-nav:end -->/);
    fs.writeFileSync(path.join(rootDir, file), nav ? `${content.trimEnd()}\n\n${nav[0]}\n` : content);
  }
  console.log('Updated README client overview and generated client guides');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { updateReadme(); }
  catch (error) { console.error(`render-clients: ${error.message}`); process.exitCode = 1; }
}
