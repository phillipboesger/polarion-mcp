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
 * The skills folder of the package this module belongs to, never of the working
 * directory. The search stops at the nearest `package.json`, so a package that
 * lacks the folder cannot pick up another project's skills from further up.
 */
export function bundledSkillsDir(moduleDir: string = path.dirname(fileURLToPath(import.meta.url))): string {
  let root = moduleDir;
  while (!existsSync(path.join(root, 'package.json')) && root !== path.dirname(root)) root = path.dirname(root);
  return path.join(root, 'plugin', 'skills');
}

/**
 * Loads every bundled skill into a {@link SkillCatalog}.
 *
 * @param warn - Receives one warning line per problem; stdout carries the
 *   stdio protocol, so callers log warnings to stderr.
 * @param dir - Skills folder to load; tests inject one. Defaults to the
 *   bundled {@link bundledSkillsDir}.
 * @returns The catalog, or `undefined` when the folder yields no skill, for
 *   example because it is missing, empty or every skill in it is broken (the
 *   server then starts without the skills extension, after one warning line).
 */
export async function loadBundledSkills(warn: (message: string) => void, dir: string = bundledSkillsDir()): Promise<SkillCatalog | undefined> {
  const problems: string[] = [];
  // SDK messages may contain line breaks; every warning stays on one line.
  const warnLine = (message: string) => warn(message.replace(/\s*[\r\n]+\s*/g, ' '));
  try {
    const catalog = await loadSkills(dir, { onWarning: (warning: SkillWarning) => problems.push(`${warning.path}: ${warning.message}`) });
    if (catalog.entries.length > 0) {
      for (const problem of problems) warnLine(`Skill warning (${problem})`);
      return catalog;
    }
  } catch (error) {
    problems.push(error instanceof Error ? error.message : String(error));
  }
  warnLine(`Bundled skills are not available (${problems.join('; ') || `no skills in ${dir}`}); starting without the skills extension.`);
  return undefined;
}
