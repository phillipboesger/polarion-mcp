#!/usr/bin/env node
/**
 * Prepares an automatic dependency release: when a production dependency changed
 * since the last tag, bump the patch version, pin the new version in the docs and
 * add a changelog entry. The workflow (.github/workflows/auto-release.yml) commits
 * the result to a branch and opens a PR that auto-merges once every required check
 * passes.
 *
 *   node scripts/auto-release.mjs            prepare the working tree
 *   node scripts/auto-release.mjs --check    only report: prints release=true|false and why
 *   --since <ref>                            compare against this ref instead of the last tag
 *
 * Prints key=value lines (GITHUB_OUTPUT format): release, reason, version.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import {
  addChangelogEntry,
  changelogEntry,
  hasUnreleasedNotes,
  nextPatch,
  productionChanges,
} from './lib/auto-release.mjs';

const args = process.argv.slice(2);
const checkOnly = args.includes('--check');
const sinceIndex = args.indexOf('--since');
const run = (cmd, argv) => execFileSync(cmd, argv, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();
const out = (key, value) => console.log(`${key}=${value}`);
const skip = (reason) => {
  out('release', 'false');
  out('reason', reason);
  process.exit(0);
};

const since = sinceIndex >= 0 ? args[sinceIndex + 1] : run('git', ['describe', '--tags', '--abbrev=0', '--match', 'v*']);
const oldLock = JSON.parse(run('git', ['show', `${since}:package-lock.json`]));
const newLock = JSON.parse(readFileSync('package-lock.json', 'utf8'));
const changes = productionChanges(oldLock, newLock);
if (changes.length === 0) skip(`no production dependency changed since ${since}`);

const changelog = readFileSync('CHANGELOG.md', 'utf8');
if (hasUnreleasedNotes(changelog)) skip('CHANGELOG has unreleased notes: release manually so they ship deliberately');

const current = JSON.parse(readFileSync('package.json', 'utf8')).version;
const taggedVersion = since.replace(/^v/, '');
if (current !== taggedVersion) skip(`package.json is at ${current} but the last tag is ${since}: a release is already prepared`);
const version = nextPatch(current);

out('release', 'true');
out('version', version);
out('reason', `${changes.length} production dependency change(s) since ${since}`);
if (checkOnly) process.exit(0);

run('npm', ['version', version, '--no-git-tag-version']);
run('npm', ['run', 'docs:clients']);

// Docs pin the released version (image tags, npx examples): move every pin.
const pinned = new RegExp(current.replaceAll('.', '\\.'), 'g');
for (const file of run('git', ['ls-files', 'docs', 'README.md']).split('\n')) {
  if (!/\.(md|json|ya?ml)$/.test(file)) continue;
  const text = readFileSync(file, 'utf8');
  if (text.includes(current)) writeFileSync(file, text.replace(pinned, version));
}

writeFileSync('CHANGELOG.md', addChangelogEntry(changelog, changelogEntry(version, changes)));
