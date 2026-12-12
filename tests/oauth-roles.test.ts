import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { roleForScopes } from '../src/oauth.js';

test('OAuth access roles fail closed without a write scope', () => {
  assert.equal(roleForScopes(['polarion:read']), 'read');
  assert.equal(roleForScopes([]), 'read');
  assert.equal(roleForScopes(['unknown']), 'read');
  assert.equal(roleForScopes(['polarion']), 'write');
  assert.equal(roleForScopes(['polarion:write']), 'write');
  assert.equal(roleForScopes(['polarion:read', 'polarion:write']), 'write');
});
