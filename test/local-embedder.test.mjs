import test from 'node:test'
import assert from 'node:assert/strict'

import { LocalHashEmbedder } from '../dist/lib/embed-local.js'
import { fallbackMemoriesFromUserText, looksLikeMemoryStatement } from '../dist/lib/capture.js'

test('local hash embedder is deterministic, normalised and fixed-dimensional', async () => {
  const embedder = new LocalHashEmbedder(128)
  const a = await embedder.embed('User prefers tab indentation')
  const b = await embedder.embedQuery('User prefers tab indentation')
  assert.equal(a.length, 128)
  assert.deepEqual(a, b)
  const norm = Math.sqrt(a.reduce((sum, value) => sum + value * value, 0))
  assert.ok(Math.abs(norm - 1) < 1e-6)
  assert.notDeepEqual(a, await embedder.embed('a completely different sentence'))
  const batch = await embedder.embedBatch(['one', 'two'])
  assert.equal(batch.length, 2)
})

test('local hash embedder captures shared CJK characters and English tokens', async () => {
  const embedder = new LocalHashEmbedder(256)
  const dot = (a, b) => a.reduce((sum, value, index) => sum + value * b[index], 0)
  const query = await embedder.embedQuery('以后都用 tab 缩进')
  const related = await embedder.embedPassage('以后都用 tab 缩进，不要空格')
  const unrelated = await embedder.embedPassage('the weather is sunny today')
  assert.ok(dot(query, related) > dot(query, unrelated))
})

test('empty text still yields a unit-ish vector', async () => {
  const vector = await new LocalHashEmbedder(32).embed('')
  assert.equal(vector.length, 32)
  assert.equal(vector[0], 1)
})

test('fallback capture accepts only explicit remember/preference/decision statements', () => {
  assert.equal(looksLikeMemoryStatement('我觉得这个方案不错'), false)
  assert.equal(looksLikeMemoryStatement('记住：以后都用 tab 缩进，不要空格'), true)
  const [memory] = fallbackMemoriesFromUserText('记住：以后都用 tab 缩进，不要空格')
  assert.equal(memory.text, '以后都用 tab 缩进，不要空格')
  assert.equal(memory.category, 'preference')
  assert.ok(memory.importance >= 0.5)

  const [decision] = fallbackMemoriesFromUserText('我们决定改用 PostgreSQL，而不是 MongoDB')
  assert.equal(decision.category, 'decision')

  assert.deepEqual(fallbackMemoriesFromUserText('hello there'), [])
})
