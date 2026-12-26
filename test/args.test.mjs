import test from 'node:test'
import assert from 'node:assert/strict'

import { parseArgs, parseTokens, tokenize, flagValue, flagBool, intOption, UsageError } from '../dist/lib/args.js'

test('tokenize handles spaces, quotes and escapes', () => {
  assert.deepEqual(tokenize('search tab indentation'), ['search', 'tab', 'indentation'])
  assert.deepEqual(tokenize('import "C:\\Program Files\\my file.json"'), ['import', 'C:\\Program Files\\my file.json'])
  assert.deepEqual(tokenize("search 'two words' --limit 3"), ['search', 'two words', '--limit', '3'])
  assert.deepEqual(tokenize(''), [])
  assert.deepEqual(tokenize('   '), [])
  assert.throws(() => tokenize('search "unterminated'), UsageError)
})

test('parseArgs separates positionals, boolean flags, value flags and --flag=value', () => {
  const { positionals, flags } = parseArgs('delete-bulk --scope global --before 2026-01-31 --apply', {
    boolean: ['apply'],
    value: ['scope', 'before'],
  })
  assert.deepEqual(positionals, ['delete-bulk'])
  assert.equal(flags.scope, 'global')
  assert.equal(flags.before, '2026-01-31')
  assert.equal(flags.apply, true)
  assert.equal(flagBool(flags, 'apply'), true)
  assert.equal(flagBool(flags, 'nope'), false)
  assert.equal(flagValue(flags, 'scope'), 'global')

  const eq = parseArgs('export --format=jsonl --output=out.jsonl', { value: ['format', 'output'] })
  assert.equal(eq.flags.format, 'jsonl')
  assert.equal(eq.flags.output, 'out.jsonl')
})

test('parseTokens works on pre-tokenized input (quotes already stripped)', () => {
  const tokens = tokenize('import "C:\\a b\\c.json" --dry-run')
  const { positionals, flags } = parseTokens(tokens.slice(1), { boolean: ['dry-run'], value: ['scope'] })
  assert.deepEqual(positionals, ['C:\\a b\\c.json'])
  assert.equal(flags['dry-run'], true)
})

test('unknown flags and missing values are usage errors', () => {
  assert.throws(() => parseArgs('list --bogus', { value: ['scope'] }), /unknown option --bogus/)
  assert.throws(() => parseArgs('list --scope', { value: ['scope'] }), /--scope requires a value/)
  assert.throws(() => parseArgs('list --scope=', { value: ['scope'] }), /--scope requires a value/)
  assert.throws(() => parseArgs('list --dry-run=maybe', { boolean: ['dry-run'] }), /does not take a value/)
})

test('intOption validates positive integers and applies fallback', () => {
  const { flags } = parseArgs('--limit 12', { value: ['limit'] })
  assert.equal(intOption(flags, 'limit', { max: 20, fallback: 5 }), 12)
  assert.equal(intOption({}, 'limit', { max: 20, fallback: 5 }), 5)
  assert.throws(() => intOption({ limit: '0' }, 'limit', { max: 20 }), /between 1 and 20/)
  assert.throws(() => intOption({ limit: 'abc' }, 'limit', { max: 20 }), /must be a positive integer/)
  assert.throws(() => intOption({ limit: '21' }, 'limit', { max: 20 }), /between 1 and 20/)
})
