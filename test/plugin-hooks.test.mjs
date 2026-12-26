import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { apply } from '../dist/index.js'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function makeCtx() {
  const handlers = new Map()
  const toolMap = new Map()
  const commandMap = new Map()
  const logs = []
  const ctx = {
    handlers,
    toolMap,
    commandMap,
    logs,
    logger: {
      info: (...args) => logs.push(['info', args.join(' ')]),
      warn: (...args) => logs.push(['warn', args.join(' ')]),
      debug: (...args) => logs.push(['debug', args.join(' ')]),
    },
    get(name) {
      if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'ark', model: 'deepseek-v4.1-flash' }) }
      if (name === 'commands') {
        return {
          register(definition) {
            commandMap.set(definition.name, definition)
            return () => commandMap.delete(definition.name)
          },
        }
      }
      return undefined
    },
    on(event, handler) {
      if (!handlers.has(event)) handlers.set(event, [])
      handlers.get(event).push(handler)
      return () => {
        const list = handlers.get(event) || []
        const index = list.indexOf(handler)
        if (index >= 0) list.splice(index, 1)
      }
    },
    tools: {
      register(definition) {
        toolMap.set(definition.name, definition)
        return () => toolMap.delete(definition.name)
      },
    },
  }
  return ctx
}

const userMessage = (text, id) => ({
  id,
  role: 'user',
  source: { kind: 'user' },
  content: [{ type: 'text', text }],
})
const modelMessage = (text, id) => ({
  id,
  role: 'assistant',
  source: { kind: 'model' },
  content: [{ type: 'text', text }],
})

test('apply registers DSH hooks + tools, auto-recall injects, auto-capture stores, cleanup disposes', async () => {
  const db = mkdtempSync(path.join(os.tmpdir(), 'dsh-mlp-hooks-'))
  const ctx = makeCtx()
  const dispose = apply(ctx, {
    dbPath: db,
    embedding: { mode: 'local' },
    smartExtraction: false,
    autoCapture: true,
    autoRecall: true,
    enableManagementTools: true,
  })
  try {
    assert.deepEqual(
      [...ctx.toolMap.keys()].sort(),
      [
        'memory_forget', 'memory_list', 'memory_recall', 'memory_stats', 'memory_store', 'memory_update',
        'self_improvement_extract_skill', 'self_improvement_log', 'self_improvement_review',
      ],
    )
    assert.equal(ctx.handlers.get('agent/pre-step')?.length, 1)
    assert.equal(ctx.handlers.get('agent/turn-stopping')?.length, 1)
    assert.equal(ctx.handlers.get('agent/disposed')?.length, 1)
    assert.ok(ctx.commandMap.has('memory-pro'), 'the /memory-pro command is registered')
    const helpResult = await ctx.commandMap.get('memory-pro').handler({ rawInput: 'help', agent: { id: 'agent-1' } })
    assert.equal(helpResult.kind, 'success')
    assert.match(helpResult.text, /\/memory-pro/)

    const storeTool = ctx.toolMap.get('memory_store')
    const stored = await storeTool.execute(
      { text: 'User prefers tab indentation in code', category: 'preferences', importance: 0.8 },
      { agent: { id: 'agent-1' } },
    )
    assert.equal(stored.ok, true)

    const preStep = ctx.handlers.get('agent/pre-step')[0]
    const payload = {
      agent: { id: 'agent-1' },
      turn: 7,
      step: 1,
      signal: new AbortController().signal,
      modelSelection: { provider: 'ark', model: 'deepseek-v4.1-flash' },
    }
    const decision = {
      kind: 'enter',
      messages: [userMessage('what did I say about tab indentation preference?', 'u1')],
    }
    const out = await preStep(payload, async () => decision)
    assert.notEqual(out, decision)
    assert.equal(out.messages.length, 2)
    assert.equal(out.messages[0].source.kind, 'memory-lancedb-pro')
    assert.match(out.messages[0].content[0].text, /^<relevant-memories>/)
    assert.match(out.messages[0].content[0].text, /tab indentation/)
    assert.equal(out.messages[1], decision.messages[0])

    // Same turn never receives the block twice.
    const again = await preStep(payload, async () => decision)
    assert.equal(again, decision)

    // A new turn may inject again.
    const nextTurn = await preStep({ ...payload, turn: 8 }, async () => ({
      kind: 'enter',
      messages: [userMessage('do you remember my indentation preference?', 'u2')],
    }))
    assert.equal(nextTurn.messages.length, 2)
    assert.equal(nextTurn.messages[1].id, 'u2')

    // Non-enter decisions and trivial messages are left untouched.
    const exitDecision = { kind: 'exit' }
    assert.equal(await preStep(payload, async () => exitDecision), exitDecision)
    const greeting = await preStep(payload, async () => ({ kind: 'enter', messages: [userMessage('hi', 'u3')] }))
    assert.equal(greeting.messages.length, 1)

    // Auto-capture: the hook fires asynchronously, so poll memory_list.
    const turnStopping = ctx.handlers.get('agent/turn-stopping')[0]
    const messages = [
      userMessage('记住：以后都用 tab 缩进，不要空格', 'u4'),
      modelMessage('好的，我记住了。', 'a4'),
    ]
    turnStopping({ agent: { id: 'agent-1', session: { deriveMessages: () => messages } } })

    const listTool = ctx.toolMap.get('memory_list')
    let count = 0
    for (let attempt = 0; attempt < 80; attempt += 1) {
      await sleep(25)
      const listed = await listTool.execute({ limit: 20 }, { agent: { id: 'agent-1' } })
      count = listed.count
      if (count >= 2) break
    }
    assert.equal(count, 2, 'fallback capture stored the explicit preference')

    const recallTool = ctx.toolMap.get('memory_recall')
    const recalled = await recallTool.execute({ query: 'tab 缩进', limit: 5 }, { agent: { id: 'agent-1' } })
    assert.equal(recalled.ok, true)
    assert.ok(recalled.items.some((item) => /缩进/.test(item.text)))

    // Disposing removes every registration.
    dispose()
    assert.equal(ctx.toolMap.size, 0)
    assert.equal(ctx.commandMap.size, 0)
    assert.equal(ctx.handlers.get('agent/pre-step')?.length, 0)
    assert.equal(ctx.handlers.get('agent/turn-stopping')?.length, 0)
  } finally {
    try {
      dispose()
    } catch {
      /* already disposed */
    }
    await sleep(50)
    rmSync(db, { recursive: true, force: true })
  }
})

test('P0-2: consecutive same-query auto-recall suppresses already-injected memories; a new query still injects', async () => {
  const db = mkdtempSync(path.join(os.tmpdir(), 'dsh-mlp-hooks-policy-'))
  const ctx = makeCtx()
  const dispose = apply(ctx, {
    dbPath: db,
    embedding: { mode: 'local' },
    smartExtraction: false,
    autoCapture: false,
    autoRecall: true,
    autoRecallMaxItems: 1,
    enableManagementTools: true,
  })
  try {
    const storeTool = ctx.toolMap.get('memory_store')
    const stored = await storeTool.execute(
      { text: 'User prefers tab indentation in code', category: 'preferences', importance: 0.8 },
      { agent: { id: 'agent-1' } },
    )
    assert.equal(stored.ok, true)

    const preStep = ctx.handlers.get('agent/pre-step')[0]
    const payload = (turn) => ({
      agent: { id: 'agent-1' },
      turn,
      step: 1,
      signal: new AbortController().signal,
      modelSelection: { provider: 'ark', model: 'deepseek-v4.1-flash' },
    })
    const decision = (text, id) => ({
      kind: 'enter',
      messages: [userMessage(text, id)],
    })
    const query = 'what did I say about tab indentation preference?'

    // Turn 1: injects the one matching memory.
    const first = await preStep(payload(1), async () => decision(query, 'u1'))
    assert.equal(first.messages.length, 2)
    assert.match(first.messages[0].content[0].text, /tab indentation/)
    assert.ok(ctx.logs.some(([, text]) => /auto-recall injected 1\/1 memories/.test(text)))

    // Turn 2: same query, the only memory was already injected -> nothing new.
    const second = await preStep(payload(2), async () => decision(query, 'u2'))
    assert.equal(second.messages.length, 1)
    assert.ok(ctx.logs.some(([, text]) => /repeated memories suppressed/.test(text)))

    // Turn 3: still the same streak -> still nothing.
    const third = await preStep(payload(3), async () => decision(query, 'u3'))
    assert.equal(third.messages.length, 1)

    // Turn 4: a new query is not suppressed even though it resolves to the same memory.
    const fresh = await preStep(payload(4), async () => decision('do you remember my indentation preference?', 'u4'))
    assert.equal(fresh.messages.length, 2)
    assert.match(fresh.messages[0].content[0].text, /tab indentation/)

    // Another session has its own streak state.
    const otherSession = await preStep({ ...payload(1), agent: { id: 'agent-2' } }, async () => decision(query, 'u5'))
    assert.equal(otherSession.messages.length, 2)
  } finally {
    try {
      dispose()
    } catch {
      /* already disposed */
    }
    await sleep(50)
    rmSync(db, { recursive: true, force: true })
  }
})
