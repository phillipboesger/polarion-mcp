import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addChangelogEntry,
  changelogEntry,
  hasUnreleasedNotes,
  nextPatch,
  productionChanges,
} from '../scripts/lib/auto-release.mjs';

const lock = (packages) => ({ packages: { '': { name: 'x' }, ...packages } });

test('production changes list bumps, additions and removals, ignoring dev packages', () => {
  const oldLock = lock({
    'node_modules/axios': { version: '1.21.1' },
    'node_modules/gone': { version: '1.0.0' },
    'node_modules/typescript': { version: '5.0.0', dev: true },
    'node_modules/same': { version: '2.0.0' },
  });
  const newLock = lock({
    'node_modules/axios': { version: '1.22.0' },
    'node_modules/fresh': { version: '0.1.0' },
    'node_modules/typescript': { version: '5.1.0', dev: true },
    'node_modules/same': { version: '2.0.0' },
  });
  assert.deepEqual(productionChanges(oldLock, newLock), [
    { name: 'axios', from: '1.21.1', to: '1.22.0' },
    { name: 'fresh', from: null, to: '0.1.0' },
    { name: 'gone', from: '1.0.0', to: null },
  ]);
});

test('dev-only changes do not warrant a release', () => {
  const oldLock = lock({ 'node_modules/eslint': { version: '9.0.0', dev: true } });
  const newLock = lock({ 'node_modules/eslint': { version: '9.1.0', dev: true } });
  assert.deepEqual(productionChanges(oldLock, newLock), []);
});

test('nested copies are named by their package, not their path', () => {
  const newLock = lock({ 'node_modules/a/node_modules/b': { version: '2.0.0' } });
  assert.deepEqual(productionChanges(lock({}), newLock), [{ name: 'b', from: null, to: '2.0.0' }]);
});

test('nextPatch bumps the patch number and rejects anything else', () => {
  assert.equal(nextPatch('1.9.3'), '1.9.4');
  assert.equal(nextPatch('1.9.9'), '1.9.10');
  assert.throws(() => nextPatch('1.9.3-beta.1'));
});

test('unreleased notes are detected only when the section has content', () => {
  assert.equal(hasUnreleasedNotes('# Changelog\n\n## 1.9.3\n\n- a\n'), false);
  assert.equal(hasUnreleasedNotes('# Changelog\n\n## Unreleased\n\n## 1.9.3\n\n- a\n'), false);
  assert.equal(hasUnreleasedNotes('# Changelog\n\n## Unreleased\n\n- new thing\n\n## 1.9.3\n'), true);
  assert.equal(hasUnreleasedNotes('# Changelog\r\n\r\n## Unreleased\r\n\r\n- new thing\r\n'), true);
});

test('changelog entry goes first, caps long lists and keeps older sections', () => {
  const changes = Array.from({ length: 17 }, (_, i) => ({ name: `p${i}`, from: '1.0.0', to: '1.0.1' }));
  const entry = changelogEntry('1.9.4', changes);
  assert.match(entry, /^## 1\.9\.4\n\nDependency updates/);
  assert.match(entry, /- and 2 more\n/);
  const result = addChangelogEntry('# Changelog\n\n## 1.9.3\n\n- a\n', entry);
  assert.ok(result.startsWith('# Changelog\n\n## 1.9.4\n'));
  assert.ok(result.includes('## 1.9.3\n\n- a\n'));
});
