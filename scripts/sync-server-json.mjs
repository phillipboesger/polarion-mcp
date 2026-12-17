#!/usr/bin/env node
/**
 * Writes package.json's version into server.json (the MCP registry entry and
 * its OCI image tag). Runs from the npm `version` hook, so `npm version x.y.z`
 * keeps both in step.
 */
import { readFileSync, writeFileSync } from 'node:fs';

const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
const server = JSON.parse(readFileSync('server.json', 'utf8'));
server.version = version;
for (const pkg of server.packages ?? []) {
  if (pkg.registryType === 'oci') {
    pkg.identifier = `${pkg.identifier.replace(/:[^/:]+$/, '')}:${version}`;
    delete pkg.version;
  } else pkg.version = version;
}
writeFileSync('server.json', `${JSON.stringify(server, null, 2)}\n`);

const manifestPath = 'mcpb/manifest.json';
const manifest = readFileSync(manifestPath, 'utf8');
const manifestVersion = /^(\s*"version"\s*:\s*)"[^"]*"/m;
if (!manifestVersion.test(manifest)) throw new Error('MCPB manifest version field not found');
writeFileSync(manifestPath, manifest.replace(manifestVersion, (_, prefix) => `${prefix}${JSON.stringify(version)}`));

const launcher = 'python/polarion_alm_mcp/__init__.py';
writeFileSync(launcher, readFileSync(launcher, 'utf8').replace(/__version__ = "[^"]+"/, `__version__ = "${version}"`));
const pythonReadme = 'python/README.md';
writeFileSync(pythonReadme, readFileSync(pythonReadme, 'utf8').replace(/polarion-alm-mcp==[0-9.]+/g, `polarion-alm-mcp==${version}`));

for (const path of [
  'plugin/.claude-plugin/plugin.json', 'plugin/plugin.json', 'plugin/mcp.json',
  'plugin/.cursor-plugin/plugin.json', 'plugin/cursor-mcp.json',
  '.claude-plugin/marketplace.json', '.cursor-plugin/marketplace.json', 'gemini-extension.json',
]) {
  const data = JSON.parse(readFileSync(path, 'utf8'));
  if ('version' in data) data.version = version;
  for (const server of Object.values(data.mcpServers ?? {})) {
    if (server.args) server.args = server.args.map(arg => /^polarion-mcp@/.test(arg) ? `polarion-mcp@${version}` : arg);
  }
  writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`);
}
