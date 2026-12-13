import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'

test('outbound HTTP primitives remain in the reviewed inventory', () => {
  const allowed = new Set(['httpClient.ts', 'oauth.ts', 'composite-upload.ts', 'cimd.ts'])
  for (const file of readdirSync('src').filter(name => name.endsWith('.ts'))) {
    const source = readFileSync(`src/${file}`, 'utf8')
    if (/\b(?:axios\.(?:get|post|put|patch|delete|request)|(?:https?|fetch)\.request|fetch\s*\()/.test(source)) assert.ok(allowed.has(file), `unreviewed HTTP call in ${file}`)
  }
})
