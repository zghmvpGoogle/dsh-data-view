// tools/src/index.ts imports the dsh host packages, so the tests cannot load it; a syntax error in its tool
// descriptions (an unescaped quote) would only show in setup-host. Node parses the file before resolving imports,
// so loading it here fails on the missing host package and never on its syntax.
import assert from 'node:assert/strict'
import { test } from 'node:test'

test('tools/src/index.ts parses', async () => {
  const error = await import('../../tools/src/index.ts').then(() => null, e => e)
  if (error) assert.notEqual(error.name, 'SyntaxError', error.message)
})
