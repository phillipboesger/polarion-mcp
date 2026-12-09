#!/usr/bin/env node
/**
 * npm ignores package-lock.json in a published package but honours
 * npm-shrinkwrap.json, so `npm install polarion-mcp` and `npx` get exactly the
 * dependency tree that CI tested and audited. The repo keeps package-lock.json
 * as the only source: prepack copies it, postpack (`--remove`) deletes the copy.
 */
import { copyFileSync, rmSync } from 'node:fs';

if (process.argv.includes('--remove')) rmSync('npm-shrinkwrap.json', { force: true });
else copyFileSync('package-lock.json', 'npm-shrinkwrap.json');
