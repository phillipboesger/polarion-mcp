import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadBook } from './build-book.mjs';

export const navPattern = /<!-- book-nav:start -->[\s\S]*?<!-- book-nav:end -->/g;
export const stripNav = text => text.replace(navPattern, '').replace(/\s+$/, '') + '\n';
export function chapterGroups(root) {
  const book = loadBook(root);
  return [{ title: 'Front matter', chapters: book.front }, ...book.parts, book.appendix];
}
export function navBlocks(root) {
  const chapters = chapterGroups(root).flatMap(group => group.chapters);
  const title = chapter => /^# (.+)$/m.exec(fs.readFileSync(path.join(root, chapter.file), 'utf8'))?.[1].trim() ?? chapter.title;
  return new Map(chapters.map((chapter, i) => {
    const link = (label, other) => `${label}: [${title(other)}](${path.posix.relative(path.posix.dirname(chapter.file), other.file)})`;
    const items = [];
    if (i) items.push(link('Previous', chapters[i - 1]));
    if (i + 1 < chapters.length) items.push(link('Next', chapters[i + 1]));
    return [chapter.file, `<!-- book-nav:start -->\n${items.join(' | ')}\n<!-- book-nav:end -->`];
  }));
}
export function withNav(text, block) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const clean = text.replace(navPattern, '').replace(/\s+$/, '');
  return `${clean}${eol}${eol}${block.replace(/\n/g, eol)}${eol}`;
}
export function indexBlock(root) {
  const groups = chapterGroups(root);
  return `<!-- book-index:start -->\n${groups.map(group => `### ${group.title}\n\n${group.chapters.map(chapter => `- [${/^# (.+)$/m.exec(fs.readFileSync(path.join(root, chapter.file), 'utf8'))?.[1].trim() ?? chapter.title}](${path.posix.relative('docs', chapter.file)})`).join('\n')}`).join('\n\n')}\n<!-- book-index:end -->`;
}
export function renderNav(root) {
  for (const [file, block] of navBlocks(root)) {
    const abs = path.join(root, file);
    fs.writeFileSync(abs, withNav(fs.readFileSync(abs, 'utf8'), block));
  }
  const file = path.join(root, 'docs/README.md');
  const text = fs.readFileSync(file, 'utf8');
  const pattern = /<!-- book-index:start -->[\s\S]*?<!-- book-index:end -->/;
  if (!pattern.test(text)) throw new Error('docs/README.md needs book-index markers');
  fs.writeFileSync(file, text.replace(pattern, () => indexBlock(root)));
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) renderNav(process.cwd());
