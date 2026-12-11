import assert from 'node:assert/strict';
import test from 'node:test';
import { nextPatch, productionChanges, releaseChangelog } from '../scripts/lib/auto-release.mjs';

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

const bump = [{ name: 'axios', from: '1.0.0', to: '1.0.1' }];

test('release section goes first and keeps older sections', () => {
  const result = releaseChangelog('# Changelog\n\n## 1.9.3\n\n- a\n', '1.9.4', bump);
  assert.ok(result.startsWith('# Changelog\n\n## 1.9.4\n\nDependency updates'));
  assert.ok(result.includes('- axios 1.0.0 -> 1.0.1\n\n## 1.9.3\n\n- a\n'));
});

test('waiting Unreleased notes ship with the automatic release', () => {
  for (const eol of ['\n', '\r\n']) {
    const source = ['# Changelog', '', '## Unreleased', '', '- costs $1 and $&', '', '## 1.9.3', '', '- a', ''].join(eol);
    const result = releaseChangelog(source, '1.9.4', bump);
    assert.ok(!result.includes('Unreleased'));
    assert.ok(result.includes('## 1.9.4\n\n- costs $1 and $&\n\nDependency updates'));
    assert.ok(result.includes(`## 1.9.3${eol}`));
  }
});

test('long dependency lists are capped', () => {
  const changes = Array.from({ length: 17 }, (_, i) => ({ name: `p${i}`, from: '1.0.0', to: '1.0.1' }));
  assert.match(releaseChangelog('# Changelog\n\n', '1.9.4', changes), /- and 2 more\n/);
});
