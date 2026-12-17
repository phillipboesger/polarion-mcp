import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadBook, renderBookHtml, chapterId, isLegacyStub } from '../scripts/build-book.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const script = path.join(repo, 'scripts/build-book.mjs');

const tempRoot = () => fs.mkdtempSync(path.join(os.tmpdir(), 'book-test-'));

test('book order: titles appear in the order declared in docs/book.json', () => {
  const book = loadBook(repo);
  const { html } = renderBookHtml(repo, book);
  const body = html.slice(html.indexOf('<section class="title-page">'));
  const headings = [...body.matchAll(/<h1>([^<]*)<\/h1>/g)].map(m => m[1]);
  const expected = [
    'Polarion MCP Server: the guide',
    'Contents',
    ...book.front.map(chapter => chapter.title),
    ...book.parts.flatMap(part => [part.title, ...part.chapters.map(chapter => chapter.title)]),
    book.appendix.title,
    ...book.appendix.chapters.map(chapter => chapter.title),
  ];
  // The title page heading is the first h1; the rest follow the book order exactly.
  assert.deepEqual(headings.slice(0, expected.length), expected);
  assert.ok(book.parts.map(part => part.title).length === 5, 'five parts');
});

test('every in-document href has a matching id', () => {
  const { html } = renderBookHtml(repo, loadBook(repo));
  const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map(m => m[1]));
  const targets = [...html.matchAll(/href="#([^"]+)"/g)].map(m => m[1]);
  assert.ok(targets.length > 40, `expected many in-document links, found ${targets.length}`);
  const missing = [...new Set(targets.filter(id => !ids.has(id)))];
  assert.deepEqual(missing, []);
});

test('a chapter shows its title once and keeps the anchor of the document heading', () => {
  const root = tempRoot();
  try {
    fs.mkdirSync(path.join(root, 'docs'));
    fs.writeFileSync(path.join(root, 'docs/guide.md'), '# Guide heading\n\nIntro.\n\n## Setup\n\nSee [top](#guide-heading).\n');
    fs.writeFileSync(path.join(root, 'book.json'), JSON.stringify({
      title: 'Test', front: [], parts: [{ id: 'one', title: 'Part I', chapters: [{ file: 'docs/guide.md', title: 'Guide' }] }], appendix: { title: 'Appendix', chapters: [] },
    }));
    const { html } = renderBookHtml(root, loadBook(root, 'book.json'));
    const start = html.indexOf('<section class="chapter"');
    const chapter = html.slice(start, html.indexOf('</section>', start));
    assert.equal((chapter.match(/<h[1-6][ >]/g) ?? []).length, 2, 'chapter title plus Setup only');
    assert.doesNotMatch(chapter, /Guide heading/);
    assert.match(chapter, /<a id="docs-guide--guide-heading"><\/a>/);
    assert.match(chapter, /<h3 id="docs-guide--setup">Setup<\/h3>/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('rendered book contains no HTML comments', () => {
  const { html } = renderBookHtml(repo, loadBook(repo));
  assert.equal(html.includes('<!--'), false);
});

test('links to repository files outside the book become absolute GitHub links', () => {
  const root = tempRoot();
  try {
    fs.mkdirSync(path.join(root, 'docs'));
    fs.mkdirSync(path.join(root, 'src'));
    fs.writeFileSync(path.join(root, 'README.md'), '# Intro\n\nSee [license](LICENSE), [tools](src/tools.ts) and [guide](docs/guide.md#setup).\n');
    fs.writeFileSync(path.join(root, 'docs/guide.md'), '# Guide\n\n## Setup\n\nBack to [intro](../README.md) and [the readme](../LICENSE).\n');
    fs.writeFileSync(path.join(root, 'LICENSE'), 'MIT\n');
    fs.writeFileSync(path.join(root, 'src/tools.ts'), 'export {};\n');
    fs.writeFileSync(path.join(root, 'book.json'), JSON.stringify({
      title: 'Test',
      front: [{ file: 'README.md' }],
      parts: [{ id: 'one', title: 'Part I', chapters: [{ file: 'docs/guide.md' }] }],
      appendix: { title: 'Appendix', chapters: [] },
    }));
    const book = loadBook(root, 'book.json');
    const { html } = renderBookHtml(root, book);
    const base = 'https://github.com/phillipboesger/polarion-mcp/blob/main';
    assert.match(html, new RegExp(`href="${base}/LICENSE"`));
    assert.match(html, new RegExp(`href="${base}/src/tools.ts"`));
    assert.match(html, /href="#docs-guide--setup"/);
    assert.match(html, /href="#readme"/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a book entry whose file is missing fails with a clear message', () => {
  const root = tempRoot();
  try {
    fs.writeFileSync(path.join(root, 'book.json'), JSON.stringify({
      title: 'Test', front: [{ file: 'docs/nope.md' }], parts: [], appendix: { title: 'Appendix', chapters: [] },
    }));
    assert.throws(() => loadBook(root, 'book.json'), /book entry missing: docs\/nope\.md/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('chapter ids come from the file path and legacy stubs are recognised', () => {
  assert.equal(chapterId('docs/guides/local-npm.md'), 'docs-guides-local-npm');
  assert.equal(chapterId('.github/CONTRIBUTING.md'), 'github-contributing');
  assert.equal(isLegacyStub('# Cursor has moved\n\nThis guide is now [Connect Cursor](cursor.md).\n'), true);
  assert.equal(isLegacyStub('# Connect Cursor\n\nSteps.\n'), false);
});

test('--html-only writes the single HTML file without Playwright', () => {
  const out = tempRoot();
  try {
    const result = spawnSync(process.execPath, [script, '--html-only', '--out', out], { encoding: 'utf8' });
    assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
    const html = fs.readFileSync(path.join(out, 'polarion-mcp-guide.html'), 'utf8');
    assert.match(html, /<title>Polarion MCP Server: the guide<\/title>/);
    assert.equal(fs.existsSync(path.join(out, 'polarion-mcp-guide.pdf')), false);
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test('book navigation text is omitted from rendered HTML', () => {
  const { html } = renderBookHtml(repo, loadBook(repo));
  assert.doesNotMatch(html, /Previous:|Next:|book-nav:/);
});

test('Mermaid blocks render as escaped diagram sources', () => {
  const root = tempRoot();
  try {
    fs.writeFileSync(path.join(root, 'guide.md'), '# Guide\n\n```mermaid\nflowchart LR\n A["a < b & c"] --> B\n```\n');
    fs.writeFileSync(path.join(root, 'book.json'), JSON.stringify({ title: 'Test', front: [{ file: 'guide.md' }], parts: [], appendix: { chapters: [] } }));
    const { html } = renderBookHtml(root, loadBook(root, 'book.json'));
    assert.match(html, /<pre class="mermaid">flowchart LR\n A\[&quot;a &lt; b &amp; c&quot;\] --&gt; B<\/pre>/);
    assert.doesNotMatch(html, /<code class="language-mermaid">/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('start links on the title page point to chapters, and a start entry outside the book fails', () => {
  const { html } = renderBookHtml(repo, loadBook(repo));
  const titlePage = html.slice(html.indexOf('class="title-page"'), html.indexOf('id="contents"'));
  assert.match(titlePage, /Start here/);
  assert.ok((titlePage.match(/<li><a href="#/g) ?? []).length >= 3, 'at least three start links');
  const root = tempRoot();
  try {
    fs.mkdirSync(path.join(root, 'docs'));
    fs.writeFileSync(path.join(root, 'docs/a.md'), '# A\n');
    fs.writeFileSync(path.join(root, 'book.json'), JSON.stringify({
      title: 'T', start: [{ label: 'Go', file: 'docs/missing.md' }], front: [{ file: 'docs/a.md' }], parts: [], appendix: { title: 'X', chapters: [] },
    }));
    assert.throws(() => loadBook(root, 'book.json'), /start entry docs\/missing\.md/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
