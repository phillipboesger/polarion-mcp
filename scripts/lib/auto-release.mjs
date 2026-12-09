/**
 * Pure helpers for the automatic dependency release (scripts/auto-release.mjs).
 * A release is warranted when a *production* dependency changed since the last
 * tag: dev-only bumps never reach users, so they never trigger one.
 */

/** Map of "node_modules/<path>" -> version for every non-dev package of a lockfile. */
export function productionPackages(lock) {
  const result = new Map();
  for (const [key, entry] of Object.entries(lock.packages ?? {})) {
    if (!key.startsWith('node_modules/') || entry.dev || !entry.version) continue;
    result.set(key, entry.version);
  }
  return result;
}

/** Production dependency changes between two lockfiles, sorted by name. */
export function productionChanges(oldLock, newLock) {
  const before = productionPackages(oldLock);
  const after = productionPackages(newLock);
  const changes = [];
  for (const [key, version] of after) {
    const name = key.slice(key.lastIndexOf('node_modules/') + 'node_modules/'.length);
    const old = before.get(key);
    if (old === undefined) changes.push({ name, from: null, to: version });
    else if (old !== version) changes.push({ name, from: old, to: version });
  }
  for (const [key, version] of before) {
    if (!after.has(key)) {
      const name = key.slice(key.lastIndexOf('node_modules/') + 'node_modules/'.length);
      changes.push({ name, from: version, to: null });
    }
  }
  return changes.sort((a, b) => a.name.localeCompare(b.name) || String(a.to).localeCompare(String(b.to)));
}

export function nextPatch(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!match) throw new Error(`not a plain x.y.z version: ${version}`);
  return `${match[1]}.${match[2]}.${Number(match[3]) + 1}`;
}

/** True when CHANGELOG.md has an "## Unreleased" section with content: a manual release is pending. */
export function hasUnreleasedNotes(changelog) {
  const match = /^## Unreleased[ \t]*\r?\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(changelog);
  return Boolean(match && match[1].trim());
}

const label = (change) => {
  if (change.from === null) return `${change.name} ${change.to} (new)`;
  if (change.to === null) return `${change.name} (removed)`;
  return `${change.name} ${change.from} -> ${change.to}`;
};

/** Changelog section for an automatic dependency release. */
export function changelogEntry(version, changes) {
  const shown = changes.slice(0, 15).map((change) => `- ${label(change)}`);
  const more = changes.length > shown.length ? [`- and ${changes.length - shown.length} more`] : [];
  return [`## ${version}`, '', 'Dependency updates (automatic release):', '', ...shown, ...more, '', ''].join('\n');
}

export function addChangelogEntry(changelog, entry) {
  return changelog.replace(/^# Changelog\r?\n\r?\n/, (head) => `${head}${entry}`);
}
