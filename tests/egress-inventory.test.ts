import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'

test('outbound HTTP primitives remain in the reviewed inventory', () => {
  const allowed = new Set(['httpClient.ts', 'oauth.ts', 'composite-upload.ts', 'cimd.ts'])
  for (const file of readdirSync('src').filter(name => name.endsWith('.ts'))) {
    const source = readFileSync(`src/${file}`, 'utf8')
    const axiosImports = new Set(['httpClient.ts', 'oauth.ts', 'executor.ts', 'guards.ts', 'utils.ts', 'project-scope.ts'])
    if (/from ['"]axios['"]/.test(source)) assert.ok(axiosImports.has(file), `unreviewed axios import in ${file}`)
    if (/\b(?:axios\.(?:get|post|put|patch|delete|request)|(?:https?|fetch)\.request|fetch\s*\(|axios\s*\()/.test(source)) assert.ok(allowed.has(file), `unreviewed HTTP call in ${file}`)
  }
})
