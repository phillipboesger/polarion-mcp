import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The user guide must stay short enough to read (about 50 PDF pages). These budgets
// fail the build when a chapter grows back into a reference page.
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const book = JSON.parse(fs.readFileSync(path.join(repo, 'docs/book.json'), 'utf8'));
const chapters = [...book.front, ...book.parts.flatMap(part => part.chapters), ...book.appendix.chapters];
const text = file => fs.readFileSync(path.join(repo, file), 'utf8').replace(/<!-- book-nav:start -->[\s\S]*?<!-- book-nav:end -->/g, '');
const words = file => text(file).split(/\s+/).filter(Boolean).length;

const TOTAL_WORDS = 10000;
const CHAPTER_WORDS = { 'docs/troubleshooting.md': 2600, 'docs/safe-writing.md': 1800, 'docs/guides/server-docker.md': 1000, 'docs/clients.md': 700 };
const DEFAULT_CHAPTER_WORDS = 600;

test('the book stays within its word budget', () => {
  const total = chapters.reduce((sum, chapter) => sum + words(chapter.file), 0);
  assert.ok(total <= TOTAL_WORDS, `book has ${total} words, budget ${TOTAL_WORDS}`);
});

test('every chapter stays within its word budget', () => {
  const over = chapters
    .map(({ file }) => ({ file, count: words(file), budget: CHAPTER_WORDS[file] ?? DEFAULT_CHAPTER_WORDS }))
    .filter(({ count, budget }) => count > budget)
    .map(({ file, count, budget }) => `${file}: ${count} > ${budget}`);
  assert.deepEqual(over, []);
});

test('the contents fit on one page', () => {
  const entries = book.front.length + book.parts.length + book.parts.flatMap(part => part.chapters).length + 1 + book.appendix.chapters.length;
  assert.ok(entries <= 28, `contents has ${entries} entries`);
});

const repeatedParagraphs = docs => {
  const seen = new Map();
  const repeated = [];
  for (const { file, body } of docs) {
    for (const block of body.split(/\n\s*\n/)) {
      const paragraph = block.split(/\s+/).join(' ').trim();
      if (paragraph.length < 120 || /^(```|\||<!--|#)/.test(paragraph)) continue;
      if (seen.has(paragraph) && seen.get(paragraph) !== file) repeated.push(`${seen.get(paragraph)} and ${file}: ${paragraph.slice(0, 60)}`);
      else seen.set(paragraph, file);
    }
  }
  return repeated;
};

test('no paragraph is repeated across book chapters', () => {
  assert.deepEqual(repeatedParagraphs(chapters.map(({ file }) => ({ file, body: text(file) }))), []);
});

test('the duplicate check finds a long repeated paragraph and ignores short ones and tables', () => {
  const long = 'A long paragraph that explains the same thing twice. '.repeat(3);
  const table = `| ${'cell '.repeat(30)}|`;
  assert.equal(repeatedParagraphs([{ file: 'a.md', body: `${long}\n\nshort` }, { file: 'b.md', body: `intro\n\n${long}` }]).length, 1);
  assert.equal(repeatedParagraphs([{ file: 'a.md', body: `short\n\n${table}` }, { file: 'b.md', body: `short\n\n${table}` }]).length, 0);
});
