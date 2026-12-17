import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { navPattern } from './render-book-nav.mjs';

export function renderCatalogue(root) {
  const source = ts.createSourceFile('tools.ts', fs.readFileSync(path.join(root, 'src/tools.ts'), 'utf8'), ts.ScriptTarget.Latest, true);
  const rows = [];
  function visit(node) {
    if (ts.isArrayLiteralExpression(node) && node.elements.length === 2 && ts.isStringLiteral(node.elements[0]) && ts.isObjectLiteralExpression(node.elements[1])) {
      const properties = new Map(node.elements[1].properties.filter(ts.isPropertyAssignment).map(p => [p.name.getText(source), p.initializer]));
      const description = properties.get('description');
      const method = properties.get('method');
      const route = properties.get('pathTemplate');
      if (description && method && route && ts.isStringLiteral(method) && ts.isStringLiteral(route)) {
        const group = route.text.split('/').filter(part => part && !part.startsWith('{') && !['all', 'projects'].includes(part))[0] || 'other';
        const desc = description.text.replace(/\s+/g, ' ').trim().split(/(?<=[.!?])\s/)[0].replace(/\\/g, '\\\\').replace(/\|/g, '\\|');
        rows.push({ name: node.elements[0].text, desc, method: method.text === 'get' ? 'Read' : 'Write', group });
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  if (!rows.length) throw new Error('No tools found');
  const groups = [...new Set(rows.map(row => row.group))].sort();
  return `# Tool catalogue\n\nCode Mode exposes search and execute; execute can call these operations as \`polarion.<name>\`. Set \`MCP_MODE=full\` to expose them as tools.\n\n${groups.map(group => `## ${group}\n\n| Name | Description | Access |\n|---|---|---|\n${rows.filter(row => row.group === group).map(row => `| \`${row.name}\` | ${row.desc} | ${row.method} |`).join('\n')}`).join('\n\n')}\n`;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const file = path.join(process.cwd(), 'docs/tool-catalogue.md');
  let existing = '';
  try { existing = fs.readFileSync(file, 'utf8'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const nav = existing.match(navPattern)?.[0];
  fs.writeFileSync(file, renderCatalogue(process.cwd()) + (nav ? `\n${nav}\n` : ''));
}
