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
    return { label: item.label, file: item.file, tag: item.tag, note: item.note };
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

const assets = { css: 'scripts/book.css', sans: 'docs/fonts/geist-var.woff2', mono: 'docs/fonts/geist-mono-var.woff2' };
const fontFace = (family, file) => `@font-face { font-family: '${family}'; font-weight: 100 900; src: url(data:font/woff2;base64,${fs.readFileSync(path.join(root, file)).toString('base64')}) format('woff2'); }\n`;
const cssString = text => `"${text.replace(/["\\]/g, '\\$&').replace(/[<\n]/g, ' ')}"`;

// The logo's three connected nodes, cropped by the cover edge.
const MOTIF = '<svg class="motif" viewBox="0 0 400 400" aria-hidden="true"><g stroke="#62d6ff" stroke-width="27" opacity=".92"><path d="M200 111 109 286M200 111 294 266M109 286 294 266"/></g><g fill="#62d6ff"><circle cx="109" cy="286" r="48"/><circle cx="294" cy="266" r="48"/></g><circle cx="200" cy="111" r="56" fill="#ffc266"/></svg>';

// Print-only touches on the rendered Markdown: figures with captions, prompt bubbles, expected results, support pills.
export function decorate(html) {
  return html
    .replace(/(<pre class="mermaid">[\s\S]*?<\/pre>)\s*(?:<p>(Figure \d+:)([\s\S]*?)<\/p>)?/g, (_, diagram, label, text) => `<figure>${diagram}${label ? `<figcaption><b>${label}</b>${text}</figcaption>` : ''}</figure>\n`)
    .replace(/<ul>\s*((?:<li>“[^<]*”<\/li>\s*)+)<\/ul>/g, '<ul class="prompts">$1</ul>')
    .replace(/<h3 id="([^"]*--next)">Next<\/h3>\s*<p>/g, '<p class="next" id="$1">')
    .replace(/<p>(?=Expected:)/g, '<p class="expected">')
    .replace(/(?<!<li>\s*)<p><strong>([^<]*(?:<code>[^<]*<\/code>[^<]*)*[?.])<\/strong>\s/g, '<p class="qa"><strong>$1</strong> ')
    .replace(/<li><strong>([^<]*)<\/strong>: /g, '<li><strong>$1</strong><span class="sep">: </span>')
    .replace(/<td>Yes \((tested|vendor docs)\)<\/td>/g, (_, kind) => `<td><span class="pill${kind === 'tested' ? ' tested' : ''}">${kind}</span></td>`)
    .replace(/<td>No<\/td>/g, '<td class="no">No</td>')
    .replace(/<pre><code([^>]*)>([\s\S]*?)<\/code><\/pre>/g, (block, attrs, code) => (code.trim().split('\n').length <= 28 ? `<pre class="short"><code${attrs}>${code}</code></pre>` : block));
}

// Pure: returns the complete single-file HTML for a loaded book.
export function renderBookHtml(rootDir, book) {
  const warnings = [];
  const all = [...book.front, ...book.parts.flatMap(part => part.chapters), ...book.appendix.chapters];
  const ctx = { root: rootDir, byFile: new Map(all.map(chapter => [chapter.file, chapter])), warnings };
  const rendered = new Map(all.map(chapter => [chapter.file, renderChapter(ctx, chapter)]));
  // "Part I: Set up" -> number "Part I", name "Set up".
  const splitTitle = title => { const at = title.indexOf(': '); return at < 0 ? ['', title] : [title.slice(0, at), title.slice(at + 2)]; };
  const section = (chapter, group, anchor = '') => {
    const done = rendered.get(chapter.file);
    const [number, name] = splitTitle(group);
    const eyebrow = name === done.title ? number : [number, name].filter(Boolean).join(' / ');
    return `<section class="chapter" id="${done.id}" style="page: ${done.id}">${anchor ? `<a id="${anchor}"></a>` : ''}${eyebrow ? `<p class="eyebrow">${escapeHtml(eyebrow)}</p>` : ''}<h1>${escapeHtml(done.title)}</h1>\n${decorate(done.html)}</section>\n`;
  };
  const groups = [
    { title: 'First steps', chapters: book.front, anchor: 'part-front' },
    ...book.parts.map(part => ({ ...part, anchor: `part-${part.id}` })),
    { ...book.appendix, anchor: 'part-appendix' },
  ].filter(group => group.chapters.length);
  const toc = groups.map(group => {
    const [number, name] = splitTitle(group.title);
    const entries = group.chapters.map(chapter => { const { id, title } = rendered.get(chapter.file); return `<li><a href="#${id}">${escapeHtml(title)}<span class="page" data-for="${id}"></span></a></li>`; }).join('');
    return `<li><span class="group">${number ? `<small>${escapeHtml(number)}</small>` : ''}${escapeHtml(name)}</span><ol>${entries}</ol></li>`;
  }).join('');
  const startHere = book.start?.length
    ? `<div class="links"><h2>Start here</h2><ul class="start">${book.start.map(item => `<li><a href="#${rendered.get(item.file).id}">${item.tag ? `<span class="tag">${escapeHtml(item.tag)}</span>` : ''}${escapeHtml(item.label)}${item.note ? `<span class="note">${escapeHtml(item.note)}</span>` : ''}</a></li>`).join('')}</ul></div>`
    : '';
  const packageFile = path.join(rootDir, 'package.json');
  const version = fs.existsSync(packageFile) ? JSON.parse(fs.readFileSync(packageFile, 'utf8')).version : '';
  const [coverTitle, coverKind] = book.title.split(/:\s+/);
  const body = [
    `<section class="title-page">${MOTIF}<div class="version">${version ? `Version ${escapeHtml(version)}` : ''}</div><h1>${escapeHtml(coverTitle)}${coverKind ? `<span>${escapeHtml(coverKind)}</span>` : ''}</h1><p class="sub">Connect your AI client to Polarion: setup, use, safety and administration.</p>${startHere}</section>\n`,
    `<nav class="toc" id="contents"><h1>Contents</h1><ol>${toc}</ol></nav>\n`,
    ...groups.flatMap(group => group.chapters.map((chapter, i) => section(chapter, group.title, i ? '' : group.anchor))),
  ].join('');
  const footers = all.map(chapter => `@page ${chapter.id} { @bottom-left { content: ${cssString(rendered.get(chapter.file).title)}; font: 400 8pt Geist, sans-serif; color: #5b6b7b; } }`).join('\n');
  const css = `${fontFace('Geist', assets.sans)}${fontFace('Geist Mono', assets.mono)}${fs.readFileSync(path.join(root, assets.css), 'utf8')}\n${footers}\n`;
  const html = `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(book.title)}</title><style>${css}</style></head>\n<body>\n${body}</body></html>\n`;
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

// Maps link targets to page numbers by reading the page tree and the named destinations Chromium writes.
export function chapterPages(pdf) {
  const text = pdf.toString('latin1');
  const objects = new Map([...text.matchAll(/(?:^|\n)(\d+) 0 obj\s([\s\S]*?)\nendobj/g)].map(match => [match[1], match[2]]));
  const order = new Map();
  const walk = ref => {
    const kids = /\/Kids \[([^\]]*)\]/.exec(objects.get(ref) ?? '');
    if (!kids) { order.set(ref, order.size + 1); return; }
    for (const [, kid] of kids[1].matchAll(/(\d+) 0 R/g)) walk(kid);
  };
  const top = /\/Type \/Catalog[\s\S]*?\/Pages (\d+) 0 R/.exec(text)?.[1];
  if (!top) throw new Error('the printed PDF has no page tree; contents page numbers cannot be set');
  walk(top);
  return Object.fromEntries([...text.matchAll(/\/([\w-]+) \[(\d+) 0 R \/XYZ/g)].map(match => [match[1], order.get(match[2])]));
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
      // Mermaid draws every .mermaid element with its default theme as soon as it loads; hide them until it is configured.
      await page.evaluate(() => { for (const pre of document.querySelectorAll('pre.mermaid')) pre.className = 'diagram'; });
      await page.addScriptTag({ path: path.join(root, 'node_modules/mermaid/dist/mermaid.min.js') });
      await page.evaluate(async () => {
        await Promise.all(['400 16px Geist', '600 16px Geist', '400 16px "Geist Mono"'].map(font => document.fonts.load(font)));
        window.mermaid.initialize({
          startOnLoad: false, theme: 'base',
          themeVariables: { fontFamily: 'Geist, sans-serif', fontSize: '17px', primaryColor: '#ffffff', primaryBorderColor: '#35b4e2', primaryTextColor: '#12385f', lineColor: '#12385f', edgeLabelBackground: '#f1f7fb' },
          flowchart: { wrappingWidth: 210, nodeSpacing: 34, rankSpacing: 44 },
        });
        await window.mermaid.run({ querySelector: 'pre.diagram' });
      });
    }
    const print = () => page.pdf({ printBackground: true, preferCSSPageSize: true, tagged: true, outline: true });
    // First pass finds the page of each chapter, the second prints the contents with those numbers.
    const pages = chapterPages(await print());
    await page.evaluate(numbers => {
      for (const slot of document.querySelectorAll('.page[data-for]')) slot.textContent = numbers[slot.dataset.for] ?? '';
    }, pages);
    fs.writeFileSync(pdfPath, await print());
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
