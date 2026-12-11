export const RELEASE_WORKFLOWS = ['Release', 'Publish Docker image', 'Python package', 'MCP Registry'];
const FAILED = new Set(['failure', 'timed_out', 'cancelled', 'startup_failure']);

/**
 * Decides what to do with the newest run of each release workflow for one tag.
 * runs: [{ id, name, status, conclusion, run_attempt, run_number }]
 * Returns { rerun: [ids], alert: boolean, pending: boolean, failed: [names], healthy: boolean }.
 *  - a failed run is rerun (failed jobs only) until maxAttempts is reached;
 *  - alert as soon as a rerun has failed again (attempt >= alertAfter) or retries are used up;
 *  - MCP Registry is held back until Release succeeded, because it needs the npm package;
 *  - healthy means every release workflow has a successful newest run.
 */
export function decide(runs, { maxAttempts = 8, alertAfter = 2 } = {}) {
  const newest = new Map();
  for (const run of runs) {
    if (!RELEASE_WORKFLOWS.includes(run.name)) continue;
    const seen = newest.get(run.name);
    if (!seen || run.run_number > seen.run_number) newest.set(run.name, run);
  }
  const releaseOk = newest.get('Release')?.conclusion === 'success';
  const rerun = [];
  const failed = [];
  let pending = false;
  let alert = false;
  let healthy = true;
  for (const name of RELEASE_WORKFLOWS) {
    const run = newest.get(name);
    if (!run) {
      healthy = false;
      pending = true;
      continue;
    }
    if (run.status !== 'completed') {
      healthy = false;
      pending = true;
      continue;
    }
    if (run.conclusion === 'success') continue;
    healthy = false;
    if (!FAILED.has(run.conclusion)) continue;
    failed.push(name);
    if (run.run_attempt >= alertAfter || run.run_attempt >= maxAttempts) alert = true;
    if (name === 'MCP Registry' && !releaseOk) continue;
    if (run.run_attempt < maxAttempts) rerun.push(run.id);
  }
  return { rerun, alert, pending, failed, healthy };
}

/** A tag older than maxAgeDays is history, not a release in progress. */
export function isRecent(tagDate, now, maxAgeDays = 7) {
  return now - tagDate <= maxAgeDays * 86400000;
}
