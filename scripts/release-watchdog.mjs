#!/usr/bin/env node
/**
 * Watches the publishing workflows of the newest release tag. A failed workflow is
 * rerun (failed jobs only); when a rerun fails again an issue is opened, and the
 * issue is closed once every workflow is green. Run by .github/workflows/release-watchdog.yml.
 *
 *   node scripts/release-watchdog.mjs [--dry-run]
 *
 * Needs GH_TOKEN and GITHUB_REPOSITORY (gh CLI). The token needs actions:write and issues:write.
 */
import { execFileSync } from 'node:child_process';
import { decide, isRecent } from './lib/release-watchdog.mjs';

const dryRun = process.argv.includes('--dry-run');
const repo = process.env.GITHUB_REPOSITORY;
if (!repo) throw new Error('GITHUB_REPOSITORY is not set');
const run = (cmd, argv) => execFileSync(cmd, argv, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();
const gh = (...argv) => run('gh', argv);

const tag = run('git', ['tag', '--list', 'v*', '--sort=-v:refname']).split('\n')[0];
if (!tag) {
  console.log('no release tag yet');
  process.exit(0);
}
const tagDate = new Date(run('git', ['log', '-1', '--format=%cI', tag])).getTime();
if (!isRecent(tagDate, Date.now())) {
  console.log(`${tag} is older than 7 days, nothing to watch`);
  process.exit(0);
}

const sha = run('git', ['rev-list', '-n', '1', tag]);
const runs = JSON.parse(
  gh('api', `repos/${repo}/actions/runs?head_sha=${sha}&event=push&per_page=100`, '--jq', '[.workflow_runs[]|{id,name,status,conclusion,run_attempt,run_number,head_branch}]'),
).filter((r) => r.head_branch === tag);

const verdict = decide(runs);
console.log(`${tag}: ${JSON.stringify(verdict)}`);

const title = `Release ${tag}: publishing failed`;
const open = JSON.parse(gh('issue', 'list', '--repo', repo, '--label', 'release-failure', '--state', 'open', '--json', 'number,title'));
const existing = open.find((i) => i.title === title);

for (const id of verdict.rerun) {
  console.log(`rerun failed jobs of run ${id}`);
  if (!dryRun) gh('run', 'rerun', String(id), '--repo', repo, '--failed');
}

if (verdict.alert && !existing) {
  const body = [
    `The publishing workflows for ${tag} failed again after a retry: ${verdict.failed.join(', ')}.`,
    '',
    'The watchdog keeps rerunning the failed jobs every 30 minutes (up to 8 attempts) and closes this issue when every workflow is green.',
    'Known cause: an outage of the Sigstore transparency log (https://status.sigstore.dev), which blocks attestation and signing. If it is not an outage, read the failed job logs.',
    '',
    `Runs: https://github.com/${repo}/actions?query=branch%3A${tag}`,
  ].join('\n');
  console.log(`open issue: ${title}`);
  if (!dryRun) {
    try { gh('label', 'create', 'release-failure', '--repo', repo, '--color', 'B60205', '--description', 'Release publishing failed'); } catch { /* label exists */ }
    gh('issue', 'create', '--repo', repo, '--title', title, '--label', 'release-failure', '--body', body);
  }
}

if (verdict.healthy && existing) {
  console.log(`close issue #${existing.number}`);
  if (!dryRun) gh('issue', 'close', String(existing.number), '--repo', repo, '--comment', `All publishing workflows for ${tag} are green now.`);
}
