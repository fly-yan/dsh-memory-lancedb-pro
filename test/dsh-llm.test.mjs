import test from 'node:test'
import assert from 'node:assert/strict'

import { DshLlmClient, extractJsonFromText } from '../dist/lib/dsh-llm.js'
import { DEFAULT_LLM } from '../dist/lib/config.js'

function fakeCtx({ chunks, selection = { provider: 'ark', model: 'deepseek-v4.1-flash' } }) {
  const calls = []
  const ctx = {
    calls,
    get(name) {
      if (name === 'llm') {
        return {
          stream(options) {
            calls.push(options)
            return (async function* () {
              for (const chunk of chunks) yield chunk
            })()
          },
        }
      }
      if (name === 'agentDefaultModel') return { currentSelection: () => selection }
      return undefined
    },
  }
  return ctx
}

test('extractJsonFromText handles plain, fenced, reasoning-prefixed and embedded JSON', () => {
  assert.deepEqual(extractJsonFromText('{"a":1}'), { a: 1 })
  assert.deepEqual(extractJsonFromText('```json\n{"a":2}\n```'), { a: 2 })
  assert.deepEqual(extractJsonFromText('<think>not json</think>{"a":3}'), { a: 3 })
  assert.deepEqual(extractJsonFromText('Here you go: {"a":{"b":[1,2]}} done'), { a: { b: [1, 2] } })
  assert.equal(extractJsonFromText('no json here'), undefined)
})

test('completeJson calls ctx.llm.stream with the default selection and collects deltas', async () => {
  const ctx = fakeCtx({
    chunks: [
      { type: 'text-delta', index: 0, text: '{"memories":' },
      { type: 'text-delta', index: 0, text: '[]}' },
      { type: 'finish', reason: { kind: 'stop' } },
    ],
  })
  const client = new DshLlmClient({ ctx, config: { ...DEFAULT_LLM, maxOutputTokens: 1234 }, log: () => {} })
  const result = await client.completeJson('extract this', 'test', 'system prompt', 0.1)
  assert.deepEqual(result, { memories: [] })
  assert.equal(ctx.calls.length, 1)
  const options = ctx.calls[0]
  assert.equal(options.provider, 'ark')
  assert.equal(options.model, 'deepseek-v4.1-flash')
  assert.equal(options.system, 'system prompt')
  assert.equal(options.maxTokens, 1234)
  assert.equal(options.temperature, 0.1)
  assert.equal(options.messages[0].role, 'user')
  assert.equal(options.messages[0].content[0].text, 'extract this')
})

test('explicit llm.provider/model override the DSH default selection', async () => {
  const ctx = fakeCtx({ chunks: [{ type: 'text-delta', text: 'ok' }, { type: 'finish', reason: { kind: 'stop' } }] })
  const client = new DshLlmClient({
    ctx,
    config: { ...DEFAULT_LLM, provider: 'custom', model: 'cheap-model' },
    log: () => {},
  })
  assert.equal(await client.completeText('hello'), 'ok')
  assert.equal(ctx.calls[0].provider, 'custom')
  assert.equal(ctx.calls[0].model, 'cheap-model')
})

test('missing llm service / model yields null and a diagnostic instead of throwing', async () => {
  const client = new DshLlmClient({ ctx: { get: () => undefined }, config: DEFAULT_LLM, log: () => {} })
  assert.equal(await client.completeJson('x'), null)
  assert.match(client.getLastError(), /unavailable|selection/i)
})

test('a failed finish chunk is reported through getLastError', async () => {
  const ctx = fakeCtx({
    chunks: [
      { type: 'text-delta', text: 'partial' },
      { type: 'finish', reason: { kind: 'error', failure: { message: 'rate limited' } } },
    ],
  })
  const client = new DshLlmClient({ ctx, config: DEFAULT_LLM, log: () => {} })
  assert.equal(await client.completeText('x'), null)
  assert.match(client.getLastError(), /rate limited/)
})

test('completeJson returns null when the model answers non-JSON', async () => {
  const ctx = fakeCtx({ chunks: [{ type: 'text-delta', text: 'sorry, I cannot' }, { type: 'finish', reason: { kind: 'stop' } }] })
  const client = new DshLlmClient({ ctx, config: DEFAULT_LLM, log: () => {} })
  assert.equal(await client.completeJson('x'), null)
  assert.match(client.getLastError(), /JSON/)
})
