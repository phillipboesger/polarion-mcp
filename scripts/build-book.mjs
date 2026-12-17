#!/usr/bin/env node
// Builds the full guide (docs/book.json) into one HTML file and one PDF.
// Usage: npm run docs:book [-- --html-only] [-- --out DIR]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Marked } from 'marked';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoBlob = 'https://github.com/phillipboesger/polarion-mcp/blob/main';
const repoTree = 'https://github.com/phillipboesger/polarion-mcp/tree/main';
const outName = 'polarion-mcp-guide';
const clientsDir = 'docs/guides/clients';

const external = href => /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(href);
const escapeHtml = text => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const safeDecode = text => { try { return decodeURIComponent(text); } catch { return text; } };
// GitHub-style slug, applied per chapter so heading ids stay unique after the chapter prefix.
export const slugify = text => text.replace(/`/g, '').toLowerCase().replace(/[^\p{L}\p{N}_\s-]/gu, '').trim().replace(/\s+/g, '-');
// docs/guides/local-npm.md -> docs-guides-local-npm; .github/CONTRIBUTING.md -> github-contributing.
export const chapterId = file => file.replace(/\.md$/i, '').replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase();
// Repeat until stable so a comment split around another one cannot leave a partial marker behind.
const stripComments = text => {
  let previous;
  do { previous = text; text = text.replace(/<!--[\s\S]*?-->/g, ''); } while (text !== previous);
  return text;
};

// Legacy client ids keep a short "moved" stub (see scripts/render-clients.mjs renderLegacyStub).
export const isLegacyStub = text => text.length < 400 && /^# .+ has moved\s*$/m.test(text) && /^This guide is now \[Connect [^\]]+\]\([^)]+\.md\)\.\s*$/m.test(text);
const firstHeading = text => /^#\s+(.+?)\s*#*\s*$/m.exec(text)?.[1] ?? '';

// Real client guides (no legacy stubs), ordered like the clients array in docs/clients.json.
export function realClientGuides(rootDir = root, dir = clientsDir) {
  const abs = path.join(rootDir, dir);
  if (!fs.existsSync(abs)) return [];
  const files = fs.readdirSync(abs).filter(name => name.endsWith('.md'))
    .map(name => `${dir}/${name}`)
    .filter(file => !isLegacyStub(fs.readFileSync(path.join(rootDir, file), 'utf8')))
    .sort();
  let order = [];
  try { order = JSON.parse(fs.readFileSync(path.join(rootDir, 'docs/clients.json'), 'utf8')).clients.map(client => `${dir}/${client.id}.md`); } catch { /* alphabetical fallback */ }
  const rank = file => (order.includes(file) ? order.indexOf(file) : order.length);
  return files.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

// Reads docs/book.json and checks that every listed file exists. Throws with a clear message.
export function loadBook(rootDir = root, bookPath = 'docs/book.json') {
  const abs = path.join(rootDir, bookPath);
  if (!fs.existsSync(abs)) throw new Error(`book file not found: ${bookPath}`);
  let raw;
  try { raw = JSON.parse(fs.readFileSync(abs, 'utf8')); } catch (error) { throw new Error(`${bookPath} is not valid JSON: ${error.message}`, { cause: error }); }
  if (typeof raw.title !== 'string' || !Array.isArray(raw.front) || !Array.isArray(raw.parts)) throw new Error(`${bookPath} needs title, front and parts`);
  const entry = (item, where) => {
    if (!item || typeof item.file !== 'string') throw new Error(`${bookPath}: ${where} needs a file`);
    if (!fs.existsSync(path.join(rootDir, item.file))) throw new Error(`book entry missing: ${item.file} (listed in ${bookPath})`);
    return { file: item.file, title: item.title ?? firstHeading(fs.readFileSync(path.join(rootDir, item.file), 'utf8')) ?? item.file, id: chapterId(item.file) };
  };
  const front = raw.front.map(item => entry(item, 'front'));
  const parts = raw.parts.map(part => ({ id: part.id, title: part.title, chapters: (part.chapters ?? []).map(item => entry(item, `part ${part.id}`)) }));
  const appendixChapters = (raw.appendix?.chapters ?? []).map(item => entry(item, 'appendix'));
  let guides = [];
  if (raw.appendix?.clientGuides) {
    if (!fs.existsSync(path.join(rootDir, raw.appendix.clientGuides))) throw new Error(`book entry missing: ${raw.appendix.clientGuides} (clientGuides in ${bookPath})`);
    guides = realClientGuides(rootDir, raw.appendix.clientGuides).map(file => entry({ file }, 'client guide'));
  }
  const appendix = { title: raw.appendix?.title ?? 'Appendix', chapters: [...appendixChapters, ...guides] };
  const all = [...front, ...parts.flatMap(part => part.chapters), ...appendix.chapters];
  const seen = new Set();
  for (const chapter of all) {
    if (seen.has(chapter.file)) throw new Error(`duplicate book entry: ${chapter.file}`);
    seen.add(chapter.file);
  }
  // "Start here" links on the title page send each reader straight to their chapter.
  const start = (raw.start ?? []).map(item => {
    if (typeof item?.label !== 'string' || !seen.has(item?.file)) throw new Error(`${bookPath}: start entry ${item?.file} must have a label and name a chapter of the book`);
    return { label: item.label, file: item.file };
  });
  return { title: raw.title, front, parts, appendix, start, exclude: raw.exclude ?? [] };
}

// Renders one Markdown file. Headings get "<chapter id>--<slug>" ids; links are rewritten to the book.
function renderChapter(ctx, chapter) {
  const source = stripComments(fs.readFileSync(path.join(ctx.root, chapter.file), 'utf8').replace(/<!-- book-nav:start -->[\s\S]*?<!-- book-nav:end -->/g, '')); 
  const headings = [];
  const seen = new Map();
  const md = new Marked();
  md.use({
    walkTokens(token) {
      if (token.type === 'heading') {
        const base = slugify(token.text) || 'section';
        const n = seen.get(base) ?? 0;
        seen.set(base, n + 1);
        token.bookId = `${chapter.id}--${n ? `${base}-${n}` : base}`;
        if (token.depth === 2) headings.push({ id: token.bookId, text: token.text });
      } else if (token.type === 'link' || token.type === 'image') {
        token.href = rewriteHref(ctx, chapter, token.href, token.type === 'image');
      }
    },
    renderer: {
      code(token) {
        if (token.lang?.trim() === 'mermaid') return `<pre class="mermaid">${escapeHtml(token.text)}</pre>\n`;
        return false;
      },
      // The chapter title comes from book.json, so Markdown headings move down one level.
      // The document's own top heading would repeat that title: keep only its anchor.
      heading(token) {
        if (token.depth === 1) return `<a id="${escapeHtml(token.bookId)}"></a>\n`;
        const level = Math.min(token.depth + 1, 6);
        return `<h${level} id="${escapeHtml(token.bookId)}">${this.parser.parseInline(token.tokens)}</h${level}>\n`;
      },
    },
  });
  const html = md.parse(source, { async: false });
  return { ...chapter, html, headings };
}

function rewriteHref(ctx, chapter, href, isImage) {
  if (!href || external(href)) return href;
  if (href.startsWith('#')) return isImage ? href : `#${chapter.id}--${slugify(safeDecode(href.slice(1)))}`;
  const hashAt = href.indexOf('#');
  const pagePart = safeDecode(hashAt >= 0 ? href.slice(0, hashAt) : href);
  const fragment = hashAt >= 0 ? slugify(safeDecode(href.slice(hashAt + 1))) : '';
  const dest = path.posix.normalize(path.posix.join(path.posix.dirname(chapter.file), pagePart));
  if (isImage) return pathToFileURL(path.join(ctx.root, dest)).href;
  const target = ctx.byFile.get(dest);
  if (target) return fragment ? `#${target.id}--${fragment}` : `#${target.id}`;
  const abs = path.join(ctx.root, dest);
  if (fs.existsSync(abs)) {
    const base = fs.statSync(abs).isDirectory() ? repoTree : repoBlob;
    const suffix = dest === '.' ? '' : `/${dest}`;
    return `${base}${suffix}${fragment ? `#${fragment}` : ''}`;
  }
  ctx.warnings.push(`unresolved link in ${chapter.file}: ${href}`);
  return href;
}

const CSS = `
@page { size: A4; }
html { font-family: "Helvetica Neue", Arial, sans-serif; font-size: 10.5pt; line-height: 1.5; color: #1d1d1f; }
body { margin: 0; }
h1 { font-size: 22pt; margin: 0 0 14pt; padding-bottom: 6pt; border-bottom: 1px solid #ccc; }
h2 { font-size: 15pt; margin: 20pt 0 8pt; }
h3 { font-size: 12pt; margin: 16pt 0 6pt; }
h1, h2, h3, h4 { break-after: avoid; }
p, li { orphans: 3; widows: 3; }
a { color: #0b5cad; text-decoration: none; }
code { font-family: Menlo, Consolas, monospace; font-size: 9pt; background: #f3f3f5; padding: 0 2px; border-radius: 3px; }
pre.mermaid { background: none; border: 0; padding: 0; margin: 10pt 0; text-align: center; break-inside: avoid; }
pre.mermaid svg { max-width: 100%; max-height: 8cm; }
pre { background: #f5f5f7; border: 1px solid #e2e2e6; border-radius: 4px; padding: 8pt; white-space: pre-wrap; word-break: break-word; overflow-wrap: anywhere; }
pre code { background: none; padding: 0; font-size: 8.5pt; }
table { width: 100%; border-collapse: collapse; font-size: 9pt; table-layout: fixed; margin: 8pt 0; }
th, td { border: 1px solid #d0d0d6; padding: 4pt 6pt; vertical-align: top; text-align: left; overflow-wrap: anywhere; }
th { background: #f0f0f4; }
img { max-width: 100%; }
blockquote { margin: 8pt 0; padding: 4pt 10pt; border-left: 3px solid #b8c8e0; color: #444; }
.title-page { height: 230mm; display: flex; flex-direction: column; justify-content: center; }
.title-page h1 { font-size: 30pt; border: 0; }
.title-page p { color: #555; }
.title-page h2 { border: 0; margin-top: 18mm; }
.title-page ul.start { font-size: 12pt; line-height: 1.8; }
.part, .chapter, .toc { break-before: page; }
.part { padding-top: 60mm; }
.part h1 { font-size: 28pt; border: 0; }
.toc ol { list-style: none; padding-left: 0; margin: 0; }
.toc ol ol { padding-left: 14pt; font-size: 9.5pt; }
.toc li { margin: 3pt 0; }
.toc ul { list-style: none; padding-left: 14pt; margin: 2pt 0 6pt; font-size: 8.5pt; color: #555; }
.toc a { color: inherit; }
`;

// Pure: returns the complete single-file HTML for a loaded book.
export function renderBookHtml(rootDir, book) {
  const warnings = [];
  const all = [...book.front, ...book.parts.flatMap(part => part.chapters), ...book.appendix.chapters];
  const ctx = { root: rootDir, byFile: new Map(all.map(chapter => [chapter.file, chapter])), warnings };
  const rendered = new Map(all.map(chapter => [chapter.file, renderChapter(ctx, chapter)]));
  const section = chapter => {
    const done = rendered.get(chapter.file);
    return `<section class="chapter" id="${done.id}"><h1>${escapeHtml(done.title)}</h1>\n${done.html}</section>\n`;
  };
  const tocChapter = chapter => `<li><a href="#${rendered.get(chapter.file).id}">${escapeHtml(chapter.title)}</a></li>`;
  const toc = [
    ...book.front.map(tocChapter),
    ...book.parts.map(part => `<li><a href="#part-${part.id}">${escapeHtml(part.title)}</a><ol>${part.chapters.map(tocChapter).join('')}</ol></li>`),
    `<li><a href="#part-appendix">${escapeHtml(book.appendix.title)}</a><ol>${book.appendix.chapters.map(tocChapter).join('')}</ol></li>`,
  ].join('');
  const startHere = book.start?.length
    ? `<h2>Start here</h2><ul class="start">${book.start.map(item => `<li><a href="#${rendered.get(item.file).id}">${escapeHtml(item.label)}</a></li>`).join('')}</ul>`
    : '';
  const body = [
    `<section class="title-page"><h1>${escapeHtml(book.title)}</h1><p>Connect your AI client to Polarion: setup, use, safety and administration.</p>${startHere}</section>\n`,
    `<nav class="toc" id="contents"><h1>Contents</h1><ol>${toc}</ol></nav>\n`,
    ...book.front.map(section),
    ...book.parts.map(part => `<section class="part" id="part-${part.id}"><h1>${escapeHtml(part.title)}</h1></section>\n${part.chapters.map(section).join('')}`),
    `<section class="part" id="part-appendix"><h1>${escapeHtml(book.appendix.title)}</h1></section>\n${book.appendix.chapters.map(section).join('')}`,
  ].join('');
  const html = `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(book.title)}</title><style>${CSS}</style></head>\n<body>\n${body}</body></html>\n`;
  return { html, warnings };
}

function parseArgs(argv) {
  const options = { htmlOnly: false, out: path.join(root, 'build/book') };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--html-only') options.htmlOnly = true;
    else if (argv[i] === '--out' && argv[i + 1]) options.out = path.resolve(argv[++i]);
    else throw new Error(`unknown option: ${argv[i]}`);
  }
  return options;
}

async function printPdf(htmlPath, pdfPath) {
  let chromium;
  try { ({ chromium } = await import('@playwright/test')); } catch { throw new Error('@playwright/test is not installed; run npm ci'); }
  let browser;
  try { browser = await chromium.launch(); } catch (error) { throw new Error(`Chromium is not available (${error.message.split('\n')[0]}); run: npx playwright install chromium`, { cause: error }); }
  try {
    const page = await browser.newPage();
    await page.goto(pathToFileURL(htmlPath).href, { waitUntil: 'load' });
    if (await page.locator('pre.mermaid').count()) {
      await page.addScriptTag({ path: path.join(root, 'node_modules/mermaid/dist/mermaid.min.js') });
      await page.evaluate(async () => {
        window.mermaid.initialize({ startOnLoad: false, theme: 'neutral', themeVariables: { fontSize: '18px' } });
        await window.mermaid.run();
      });
    }
    await page.pdf({
      path: pdfPath,
      format: 'A4',
      printBackground: true,
      displayHeaderFooter: true,
      headerTemplate: '<span></span>',
      footerTemplate: '<div style="font-size:8px;width:100%;text-align:center;color:#666;"><span class="pageNumber"></span> / <span class="totalPages"></span></div>',
      margin: { top: '22mm', bottom: '20mm', left: '18mm', right: '18mm' },
    });
  } finally {
    await browser.close();
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const book = loadBook(root, 'docs/book.json');
  const { html, warnings } = renderBookHtml(root, book);
  fs.mkdirSync(options.out, { recursive: true });
  const htmlPath = path.join(options.out, `${outName}.html`);
  fs.writeFileSync(htmlPath, html);
  for (const warning of warnings) console.warn(`docs:book: ${warning}`);
  console.log(`docs:book: wrote ${path.relative(root, htmlPath) || htmlPath}`);
  if (options.htmlOnly) return;
  const pdfPath = path.join(options.out, `${outName}.pdf`);
  await printPdf(htmlPath, pdfPath);
  console.log(`docs:book: wrote ${path.relative(root, pdfPath) || pdfPath} (${fs.statSync(pdfPath).size} bytes)`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(`docs:book: ${error.message}`);
    process.exitCode = 1;
  });
}
