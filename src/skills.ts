/**
 * Bundled plugin skills (`plugin/skills/<name>/SKILL.md`) served through the
 * MCP Skills extension (SEP-2640).
 *
 * The catalog is loaded once per process at startup and passed into server
 * creation as an option, so the HTTP entry points can create one server per
 * request without re-reading the folder. A missing or unreadable folder must
 * never keep the server from starting: it logs one warning and the server
 * runs without the skills extension.
 */

import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadSkills } from '@modelcontextprotocol/server/ext/skills/node';
import type { SkillCatalog, SkillWarning } from '@modelcontextprotocol/server/ext/skills';

/**
 * Resolves the bundled skills folder relative to this compiled module — never
 * relative to the working directory. The folder ships next to `build/`, while
 * test builds live in sibling folders, so walk up until `plugin/skills` turns
 * up (bounded; also finds it inside an installed `node_modules` package).
 */
export function bundledSkillsDir(): string {
  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  let dir = moduleDir;
  for (let up = 0; up < 6 && dir !== path.dirname(dir); up++, dir = path.dirname(dir)) {
    if (existsSync(path.join(dir, 'plugin', 'skills'))) return path.join(dir, 'plugin', 'skills');
  }
  return path.join(moduleDir, '..', 'plugin', 'skills');
}

/**
 * Loads every bundled skill into a {@link SkillCatalog}.
 *
 * @param warn - Receives one warning line per problem; stdout carries the
 *   stdio protocol, so callers log warnings to stderr.
 * @param dir - Skills folder to load; tests inject one. Defaults to the
 *   bundled {@link bundledSkillsDir}.
 * @returns The catalog, or `undefined` when the folder is missing or
 *   unreadable (the server then starts without the skills extension).
 */
export async function loadBundledSkills(warn: (message: string) => void, dir: string = bundledSkillsDir()): Promise<SkillCatalog | undefined> {
  try {
    return await loadSkills(dir, { onWarning: (warning: SkillWarning) => warn(`Skill warning (${warning.path}): ${warning.message}`) });
  } catch (error) {
    warn(`Bundled skills are not available (${error instanceof Error ? error.message : String(error)}); starting without the skills extension.`);
    return undefined;
  }
}
