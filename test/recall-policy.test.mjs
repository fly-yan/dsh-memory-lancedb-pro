import test from 'node:test'
import assert from 'node:assert/strict'

import { AutoRecallPolicy, normalizeQueryKey } from '../dist/lib/recall-policy.js'

const items = (...ids) => ids.map((id) => ({ id, text: `memory ${id}` }))

test('consecutive same-query turns suppress already injected memories and backfill with fresh candidates', () => {
  const policy = new AutoRecallPolicy()

  // Turn 1: a and b are injected (limit 2).
  const first = policy.select('session-1', 'tab indentation preference', items('a', 'b', 'c'), 2, 1)
  assert.deepEqual(first.items.map((item) => item.id), ['a', 'b'])
  assert.equal(first.repeated, false)
  assert.equal(first.suppressedCount, 0)
  policy.record('session-1', 'tab indentation preference', first.items, 1)

  // Turn 2: same query -> a and b are suppressed, c backfills the slot.
  const second = policy.select('session-1', 'tab indentation preference', items('a', 'b', 'c'), 2, 2)
  assert.deepEqual(second.items.map((item) => item.id), ['c'])
  assert.equal(second.suppressedCount, 2)
  assert.equal(second.repeated, true)
  policy.record('session-1', 'tab indentation preference', second.items, 2)

  // Turn 3: same query -> all three were already injected in this streak.
  const third = policy.select('session-1', 'tab indentation preference', items('a', 'b', 'c'), 2, 3)
  assert.deepEqual(third.items, [])
  assert.equal(third.suppressedCount, 3)
  assert.equal(third.repeated, true)
})

test('a new query is never suppressed by an earlier streak', () => {
  const policy = new AutoRecallPolicy()
  policy.record('session-1', 'tab indentation preference', items('a', 'b'), 1)

  const next = policy.select('session-1', 'which database did we pick for billing', items('a', 'b'), 2, 2)
  assert.deepEqual(next.items.map((item) => item.id), ['a', 'b'])
  assert.equal(next.repeated, false)
  assert.equal(next.suppressedCount, 0)

  // Recording under the new query starts a fresh streak.
  policy.record('session-1', 'which database did we pick for billing', next.items, 2)
  const repeat = policy.select('session-1', 'which database did we pick for billing', items('a', 'b', 'c'), 2, 3)
  assert.deepEqual(repeat.items.map((item) => item.id), ['c'])
})

test('a same query after a gap of more than one turn is treated as fresh', () => {
  const policy = new AutoRecallPolicy()
  policy.record('session-1', 'same question', items('a'), 1)
  const later = policy.select('session-1', 'same question', items('a'), 3, 4)
  assert.deepEqual(later.items.map((item) => item.id), ['a'])
  assert.equal(later.repeated, false)
})

test('query normalization collapses case and whitespace', () => {
  assert.equal(normalizeQueryKey('  Tab   Indentation  '), 'tab indentation')
  const policy = new AutoRecallPolicy()
  policy.record('session-1', 'Tab  Indentation', items('a'), 1)
  const next = policy.select('session-1', 'tab indentation', items('a', 'b'), 2, 2)
  assert.deepEqual(next.items.map((item) => item.id), ['b'])
  assert.equal(next.repeated, true)
})

test('sessions are isolated and release clears only that session', () => {
  const policy = new AutoRecallPolicy()
  policy.record('session-1', 'q', items('a'), 1)
  policy.record('session-2', 'q', items('a'), 1)

  const other = policy.select('session-2', 'q', items('a', 'b'), 2, 2)
  assert.deepEqual(other.items.map((item) => item.id), ['b'])

  policy.release('session-1')
  const afterRelease = policy.select('session-1', 'q', items('a', 'b'), 2, 2)
  assert.deepEqual(afterRelease.items.map((item) => item.id), ['a', 'b'])
  assert.equal(afterRelease.repeated, false)

  const stillThere = policy.select('session-2', 'q', items('a', 'b'), 2, 2)
  assert.deepEqual(stillThere.items.map((item) => item.id), ['b'])
})

test('select ignores malformed candidates and honours the limit', () => {
  const policy = new AutoRecallPolicy()
  const result = policy.select('s', 'q', [null, { nope: 1 }, ...items('a', 'b', 'c')], 1, 1)
  assert.deepEqual(result.items.map((item) => item.id), ['a'])
})

test('tracked ids are capped so one long streak cannot grow without bound', () => {
  const policy = new AutoRecallPolicy({ maxTrackedIds: 2 })
  policy.record('s', 'q', items('a', 'b', 'c'), 1)
  assert.equal(policy.sessions.get('s').injectedIds.size, 2)
  assert.deepEqual([...policy.sessions.get('s').injectedIds], ['b', 'c'])
})
