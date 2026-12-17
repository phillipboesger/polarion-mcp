import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, mkdirSync, copyFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { execFileSync } from 'node:child_process';

const files = ['plugin/.claude-plugin/plugin.json', 'plugin/plugin.json', 'plugin/mcp.json', 'plugin/.cursor-plugin/plugin.json', 'plugin/cursor-mcp.json', '.claude-plugin/marketplace.json', '.cursor-plugin/marketplace.json', 'gemini-extension.json'];
const read = path => JSON.parse(readFileSync(path, 'utf8'));
function check(root, version) {
  for (const file of files) {
    const data = read(join(root, file));
    if ('version' in data) assert.equal(data.version, version, file);
    for (const server of Object.values(data.mcpServers ?? {})) {
      if (server.command === 'npx') assert.deepEqual(server.args, ['-y', `polarion-mcp@${version}`], file);
    }
  }
  assert.equal(read(join(root, files[0])).userConfig.bearer_token.sensitive, true);
  // Copilot CLI rejects a plugin whose author is a plain string.
  assert.equal(typeof read(join(root, 'plugin/plugin.json')).author.name, 'string');
}
test('platform versions and pins follow package version', () => check('.', read('package.json').version));
test('sync repairs stale versions and pins', () => {
  const root = mkdtempSync(join(tmpdir(), 'platform-sync-'));
  try {
    for (const file of [...files, 'package.json', 'server.json', 'mcpb/manifest.json', 'python/polarion_alm_mcp/__init__.py', 'python/README.md', 'scripts/sync-server-json.mjs']) {
      mkdirSync(dirname(join(root, file)), { recursive: true }); copyFileSync(file, join(root, file));
    }
    const pkg = read(join(root, 'package.json')); pkg.version = '9.8.7'; writeFileSync(join(root, 'package.json'), JSON.stringify(pkg));
    assert.throws(() => check(root, pkg.version));
    execFileSync(process.execPath, ['scripts/sync-server-json.mjs'], { cwd: root });
    check(root, pkg.version);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
