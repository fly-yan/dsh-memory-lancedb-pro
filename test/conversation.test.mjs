import test from 'node:test'
import assert from 'node:assert/strict'

import {
  MEMORY_SOURCE_KIND,
  buildConversationText,
  capturePairFrom,
  formatRecallBlock,
  recallQueryFrom,
  textOfContent,
} from '../dist/lib/conversation.js'

const userMessage = (text, id = 'u1') => ({
  id,
  role: 'user',
  source: { kind: 'user' },
  content: [{ type: 'text', text }],
})
const modelMessage = (text, id = 'a1') => ({
  id,
  role: 'assistant',
  source: { kind: 'model', provider: 'ark', model: 'deepseek-v4.1-flash' },
  content: [{ type: 'text', text }],
})

test('textOfContent keeps only text blocks', () => {
  assert.equal(
    textOfContent([
      { type: 'text', text: 'hello' },
      { type: 'reasoning', text: 'hidden' },
      { type: 'text', text: ' world' },
    ]),
    'hello\n world',
  )
  assert.equal(textOfContent(' raw '), 'raw')
  assert.equal(textOfContent(undefined), '')
})

test('recallQueryFrom skips the injected memory context and returns the latest real user text', () => {
  const messages = [
    { id: 'm1', role: 'user', source: { kind: MEMORY_SOURCE_KIND, form: 'recall' }, content: [{ type: 'text', text: '<relevant-memories>old</relevant-memories>' }] },
    userMessage('first question', 'u1'),
    modelMessage('answer', 'a1'),
    userMessage('second question', 'u2'),
  ]
  assert.equal(recallQueryFrom(messages), 'second question')
  assert.equal(recallQueryFrom(messages.slice(0, 1)), '')
})

test('capturePairFrom takes only real user/model messages and the latest pair', () => {
  const messages = [
    userMessage('old question', 'u1'),
    modelMessage('old answer', 'a1'),
    { id: 't1', role: 'tool', source: { kind: 'tool' }, content: [{ type: 'text', text: 'tool output' }] },
    { id: 'u2', role: 'user', source: { kind: MEMORY_SOURCE_KIND, form: 'recall' }, content: [{ type: 'text', text: '<relevant-memories>x</relevant-memories>' }] },
    userMessage('new question', 'u2'),
    modelMessage('new answer', 'a2'),
  ]
  const pair = capturePairFrom(messages)
  assert.equal(pair.user.text, 'new question')
  assert.equal(pair.assistant.text, 'new answer')
  assert.equal(pair.key, 'u2:a2')
  assert.equal(capturePairFrom([userMessage('only question', 'u3')]), null)
})

test('formatRecallBlock enforces its item and character budgets with untrusted-data framing', () => {
  const items = [
    { id: 'aaaaaaaa-1111', text: 'alpha memory', category: 'fact', scope: 'global', tier: 'working' },
    { id: 'bbbbbbbb-2222', text: 'beta memory', category: 'preference', scope: 'global', tier: 'core' },
    { id: 'cccccccc-3333', text: 'gamma memory', category: 'fact', scope: 'global' },
  ]
  const block = formatRecallBlock(items, { limit: 2, maxChars: 400, perItemMaxChars: 100 })
  assert.match(block, /^<relevant-memories>/)
  assert.match(block, /\[UNTRUSTED DATA/)
  assert.match(block, /\[id:aaaaaaaa\] \(fact \/ global \/ working\) alpha memory/)
  assert.match(block, /beta memory/)
  assert.doesNotMatch(block, /gamma memory/)
  assert.match(block, /\[END UNTRUSTED DATA\]\n<\/relevant-memories>$/)
  assert.equal(formatRecallBlock([]), '')
})

test('formatRecallBlock truncates a single over-long memory', () => {
  const block = formatRecallBlock([{ id: 'x', text: 'a'.repeat(200) }], { perItemMaxChars: 20 })
  assert.match(block, /…/)
  assert.ok(block.length < 400)
})

test('buildConversationText tags roles', () => {
  const text = buildConversationText([
    { role: 'user', text: 'hello' },
    { role: 'assistant', text: 'hi' },
  ])
  assert.match(text, /user_message/)
  assert.match(text, /assistant_message/)
})
