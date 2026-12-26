import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { resolveSettings } from '../dist/lib/config.js'
import { MemoryService } from '../dist/lib/service.js'
import { buildTools } from '../dist/lib/tools.js'
import { parseSmartMetadata } from '../vendor/upstream/smart-metadata.js'

const silentLog = { info() {}, warn() {}, debug() {} }

function tempDb() {
  return mkdtempSync(path.join(os.tmpdir(), 'dsh-mlp-test-'))
}

function makeSettings(dbPath, overrides = {}) {
  return resolveSettings({
    dbPath,
    embedding: { mode: 'local' },
    smartExtraction: false,
    autoCapture: false,
    autoRecall: false,
    ...overrides,
  })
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

test('store → recall → update → forget cycle against a real LanceDB table', async () => {
  const db = tempDb()
  const service = new MemoryService({ ctx: {}, settings: makeSettings(db), log: silentLog })
  try {
    await service.init()
    assert.equal(service.embeddingKind, 'local-hash')
    assert.equal(service.vectorDim, 512)

    const tabs = await service.storeMemory({
      text: 'User prefers tab indentation in all code and always adds error handling.',
      category: 'preferences',
      importance: 0.8,
    })
    const pg = await service.storeMemory({
      text: 'We decided to use PostgreSQL instead of MongoDB for the billing service.',
      category: 'decision',
      importance: 0.75,
    })
    assert.match(tabs.id, /^[0-9a-f-]{36}$/)
    assert.equal(tabs.scope, 'global')
    assert.equal(tabs.category, 'preference')

    let hits = await service.recall('tab indentation preference', { limit: 3, touch: false })
    assert.equal(hits[0].id, tabs.id)
    assert.match(hits[0].text, /tab indentation/)
    assert.ok(hits[0].score > 0)
    assert.ok(hits[0].sources && typeof hits[0].sources.fused === 'number')

    hits = await service.recall('which database did we decide on for billing', { limit: 3, touch: false })
    assert.equal(hits[0].id, pg.id)

    const listed = await service.listMemories({ limit: 10 })
    assert.equal(listed.length, 2)

    const updated = await service.updateMemory({
      id: tabs.id.slice(0, 8),
      text: 'User now prefers spaces instead of tabs, and still always adds error handling.',
      importance: 0.9,
    })
    assert.equal(updated.id, tabs.id)
    assert.match(updated.text, /prefers spaces/)
    assert.equal(updated.importance, 0.9)

    const oldHits = await service.recall('tab indentation', { limit: 5, touch: false })
    assert.ok(!oldHits.some((item) => item.id === tabs.id && /tab indentation/.test(item.text)))
    const newHits = await service.recall('spaces error handling', { limit: 5, touch: false })
    assert.ok(newHits.some((item) => item.id === tabs.id))

    const stats = await service.stats()
    assert.equal(stats.liveCount, 2)
    assert.equal(stats.scopeCounts.global, 2)
    assert.equal(stats.fts.available, true)
    assert.equal(stats.smartExtraction, false)

    const forgotten = await service.forgetMemory({ id: tabs.id.slice(0, 8) })
    assert.equal(forgotten.deleted, true)
    assert.equal((await service.listMemories()).length, 1)
    const afterDelete = await service.recall('spaces error handling', { limit: 5, touch: false })
    assert.ok(!afterDelete.some((item) => item.id === tabs.id))

    await assert.rejects(() => service.forgetMemory({ id: 'deadbeef' }), /not found/)
    await assert.rejects(() => service.storeMemory({ text: '   ' }), /must not be empty/)
  } finally {
    await service.close()
    rmSync(db, { recursive: true, force: true })
  }
})

test('scope isolation: default scope is the only one allowed unless configured', async () => {
  const db = tempDb()
  const service = new MemoryService({
    ctx: {},
    settings: makeSettings(db, { allowedScopes: ['project:alpha'] }),
    log: silentLog,
  })
  try {
    await service.init()
    assert.equal(service.resolveScope(undefined, 'agent-1'), 'global')
    assert.equal(service.resolveScope('project:alpha', 'agent-1'), 'project:alpha')
    assert.throws(() => service.resolveScope('project:beta', 'agent-1'), /not allowed/)

    await service.storeMemory({ text: 'Project alpha uses a blue-green deployment', scope: 'project:alpha' })
    await service.storeMemory({ text: 'Global note about the weather being sunny' })

    const globalHits = await service.recall('blue-green deployment', { limit: 5, touch: false })
    assert.ok(!globalHits.some((item) => item.scope === 'project:alpha'))
    const projectHits = await service.recall('blue-green deployment', { scope: 'project:alpha', limit: 5, touch: false })
    assert.equal(projectHits.length, 1)
    assert.equal(projectHits[0].scope, 'project:alpha')

    const stats = await service.stats({ scope: 'project:alpha' })
    assert.equal(stats.liveCount, 1)
    assert.deepEqual(stats.scopeCounts, { 'project:alpha': 1 })
  } finally {
    await service.close()
    rmSync(db, { recursive: true, force: true })
  }
})

test('scopeMode agent isolates memories per agent id', async () => {
  const db = tempDb()
  const service = new MemoryService({ ctx: {}, settings: makeSettings(db, { scopeMode: 'agent' }), log: silentLog })
  try {
    await service.init()
    await service.storeMemory({ text: 'Agent one likes concise answers', agentId: 'agent-1' })
    assert.equal((await service.listMemories({ agentId: 'agent-1' })).length, 1)
    assert.equal((await service.listMemories({ agentId: 'agent-2' })).length, 0)
    assert.equal((await service.recall('concise answers', { agentId: 'agent-2', touch: false })).length, 0)
  } finally {
    await service.close()
    rmSync(db, { recursive: true, force: true })
  }
})

test('fallback capture stores explicit remember statements once per exchange', async () => {
  const db = tempDb()
  const service = new MemoryService({ ctx: {}, settings: makeSettings(db), log: silentLog })
  try {
    await service.init()
    const messages = [
      userMessage('记住：以后都用 tab 缩进，不要空格', 'u1'),
      modelMessage('好的，我记住了。', 'a1'),
    ]
    const first = await service.captureTurn('agent-1', messages)
    assert.equal(first.status, 'stored-fallback')
    assert.equal(first.stored, 1)
    assert.equal((await service.listMemories()).length, 1)

    const second = await service.captureTurn('agent-1', messages)
    assert.equal(second.status, 'duplicate')
    assert.equal((await service.listMemories()).length, 1)

    const hits = await service.recall('缩进', { limit: 5, touch: false })
    assert.equal(hits.length, 1)
    assert.match(hits[0].text, /tab 缩进/)

    const chatty = await service.captureTurn('agent-1', [
      userMessage('今天天气怎么样？', 'u2'),
      modelMessage('我不太确定，我们看看天气工具的结果。', 'a2'),
    ])
    assert.equal(chatty.status, 'nothing')
    assert.equal((await service.listMemories()).length, 1)

    service.releaseAgent('agent-1')
    assert.equal(service.pendingTurns.has('agent-1'), false)
  } finally {
    await service.close()
    rmSync(db, { recursive: true, force: true })
  }
})

test('smart extraction is wired to an injected LLM client: buffering, definitive zero, then fallback', async () => {
  const db = tempDb()
  const calls = []
  const stubLlm = {
    async completeJson(prompt, label) {
      calls.push({ prompt, label })
      return { conversation_register: 'casual', memories: [] }
    },
    async completeText() {
      return null
    },
    getLastError() {
      return null
    },
  }
  const service = new MemoryService({
    ctx: {},
    settings: makeSettings(db, { smartExtraction: true, extractMinMessages: 2 }),
    log: silentLog,
    llmClientFactory: () => stubLlm,
  })
  try {
    await service.init()
    assert.ok(service.smartExtractor)

    const first = await service.captureTurn('agent-1', [
      userMessage('记住：以后都用 tab 缩进，不要空格', 'u1'),
      modelMessage('好的。', 'a1'),
    ])
    assert.equal(first.status, 'buffered')
    assert.equal(first.pending, 1)
    assert.equal(calls.length, 0)
    assert.equal((await service.listMemories()).length, 0)

    const second = await service.captureTurn('agent-1', [
      userMessage('我们决定改用 PostgreSQL，而不是 MongoDB', 'u2'),
      modelMessage('明白，采用 PostgreSQL。', 'a2'),
    ])
    assert.ok(calls.length >= 1, 'the extractor called the LLM')
    assert.match(calls[0].prompt, /tab 缩进/)
    assert.equal(second.status, 'stored-fallback')
    assert.equal(second.stored, 1)
    const items = await service.listMemories()
    assert.equal(items.length, 1)
    assert.match(items[0].text, /PostgreSQL/)
    assert.equal(service.pendingTurns.get('agent-1')?.length || 0, 0)
  } finally {
    await service.close()
    rmSync(db, { recursive: true, force: true })
  }
})

test('model-facing tools: six definitions and working store/recall/update/forget/list/stats', async () => {
  const db = tempDb()
  const service = new MemoryService({ ctx: {}, settings: makeSettings(db), log: silentLog })
  try {
    await service.init()
    const settings = makeSettings(db)
    const tools = buildTools({ service, settings })
    assert.deepEqual(
      tools.slice(0, 6).map((tool) => tool.name),
      ['memory_recall', 'memory_store', 'memory_update', 'memory_forget', 'memory_stats', 'memory_list'],
    )
    assert.deepEqual(
      tools.slice(6).map((tool) => tool.name),
      ['self_improvement_log', 'self_improvement_review', 'self_improvement_extract_skill'],
    )
    const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool]))
    const exec = { agent: { id: 'agent-1' }, signal: undefined }

    const stored = await byName.memory_store.execute(
      { text: 'The deployment target is the staging cluster', category: 'fact', importance: 0.7 },
      exec,
    )
    assert.equal(stored.ok, true)
    assert.match(stored.memory.id, /^[0-9a-f-]{36}$/)
    assert.equal(stored.memory.category, 'fact')

    const recalled = await byName.memory_recall.execute({ query: 'deployment target staging', limit: 3 }, exec)
    assert.equal(recalled.ok, true)
    assert.equal(recalled.count >= 1, true)
    assert.equal(recalled.items[0].id, stored.memory.id)

    const updated = await byName.memory_update.execute(
      { id: stored.memory.id.slice(0, 8), importance: 0.95 },
      exec,
    )
    assert.equal(updated.ok, true)
    assert.equal(updated.memory.importance, 0.95)

    const list = await byName.memory_list.execute({ limit: 10 }, exec)
    assert.equal(list.count, 1)

    const stats = await byName.memory_stats.execute({}, exec)
    assert.equal(stats.ok, true)
    assert.equal(stats.liveCount, 1)
    assert.equal(stats.embedding, 'local-hash')

    const forgotten = await byName.memory_forget.execute({ id: stored.memory.id.slice(0, 8) }, exec)
    assert.equal(forgotten.ok, true)
    assert.equal(forgotten.deleted, true)

    const emptyQuery = await byName.memory_recall.execute({ query: '  ' }, exec)
    assert.equal(emptyQuery.ok, false)
    const badScope = await byName.memory_store.execute({ text: 'x', scope: 'project:beta' }, exec)
    assert.equal(badScope.ok, false)
    assert.match(badScope.error, /not allowed/)

    const classify = byName.memory_store.execute.bind(null)
    void classify
  } finally {
    await service.close()
    rmSync(db, { recursive: true, force: true })
  }
})

test('P0-1: manual recall promotes a peripheral memory to working then core through real decay + tier manager', async () => {
  const db = tempDb()
  const service = new MemoryService({
    ctx: {},
    settings: makeSettings(db, {
      tier: {
        workingAccessThreshold: 1,
        workingCompositeThreshold: 0.01,
        coreAccessThreshold: 2,
        coreCompositeThreshold: 0.01,
        coreImportanceThreshold: 0.5,
        peripheralCompositeThreshold: 0,
        peripheralAgeDays: 99999,
      },
    }),
    log: silentLog,
  })
  try {
    await service.init()
    const stored = await service.storeMemory({
      text: 'User prefers tab indentation for every code file',
      category: 'preferences',
      importance: 0.9,
    })
    // Start from a peripheral tier with no access history.
    await service.store.patchMetadata(
      stored.id,
      { tier: 'peripheral', access_count: 0, confidence: 0.95 },
      ['global'],
    )

    const first = await service.recall('tab indentation', { limit: 3, touch: true })
    assert.equal(first[0].id, stored.id)
    assert.equal(first[0].tier, 'working')
    let entry = await service.store.getById(stored.id, ['global'])
    let meta = parseSmartMetadata(entry.metadata, entry)
    assert.equal(meta.tier, 'working')
    assert.equal(meta.access_count, 1)
    assert.ok(meta.tier_updated_at > 0)

    const second = await service.recall('tab indentation', { limit: 3, touch: true })
    assert.equal(second[0].tier, 'core')
    entry = await service.store.getById(stored.id, ['global'])
    meta = parseSmartMetadata(entry.metadata, entry)
    assert.equal(meta.tier, 'core')
    assert.equal(meta.access_count, 2)
  } finally {
    await service.close()
    rmSync(db, { recursive: true, force: true })
  }
})

test('P0-1: tier maintenance demotes aging working memories, including ones not touched by the recall', async () => {
  const db = tempDb()
  const service = new MemoryService({
    ctx: {},
    settings: makeSettings(db, {
      tier: {
        workingAccessThreshold: 5,
        workingCompositeThreshold: 0.01,
        coreAccessThreshold: 100,
        peripheralCompositeThreshold: 0.99,
        peripheralAgeDays: 3650,
      },
    }),
    log: silentLog,
  })
  try {
    await service.init()
    const hit = await service.storeMemory({
      text: 'User prefers tab indentation for every code file',
      category: 'preferences',
      importance: 0.8,
    })
    const bystander = await service.storeMemory({
      text: 'The deployment target is the staging cluster',
      category: 'fact',
      importance: 0.7,
    })
    for (const item of [hit, bystander]) {
      await service.store.patchMetadata(item.id, { tier: 'working', access_count: 0 }, ['global'])
    }

    const hits = await service.recall('tab indentation', { limit: 3, touch: true })
    assert.equal(hits[0].id, hit.id)
    assert.equal(hits[0].tier, 'peripheral')

    const hitMeta = parseSmartMetadata(
      (await service.store.getById(hit.id, ['global'])).metadata,
      await service.store.getById(hit.id, ['global']),
    )
    assert.equal(hitMeta.tier, 'peripheral')
    const bystanderEntry = await service.store.getById(bystander.id, ['global'])
    const bystanderMeta = parseSmartMetadata(bystanderEntry.metadata, bystanderEntry)
    assert.equal(bystanderMeta.tier, 'peripheral')
    assert.equal(bystanderMeta.access_count, 0)
  } finally {
    await service.close()
    rmSync(db, { recursive: true, force: true })
  }
})

test('P0-1: recordAutoRecall provides opt-in access + tier updates for the auto-recall path', async () => {
  const db = tempDb()
  const service = new MemoryService({
    ctx: {},
    settings: makeSettings(db, {
      tier: {
        workingAccessThreshold: 1,
        workingCompositeThreshold: 0.01,
        peripheralCompositeThreshold: 0,
        peripheralAgeDays: 99999,
      },
    }),
    log: silentLog,
  })
  try {
    await service.init()
    const stored = await service.storeMemory({ text: 'User prefers tab indentation', category: 'preferences', importance: 0.8 })
    await service.store.patchMetadata(stored.id, { tier: 'peripheral', access_count: 0 }, ['global'])
    const items = await service.recall('tab indentation', { limit: 3, touch: false })
    assert.equal(items[0].tier, 'peripheral', 'touch:false leaves metadata untouched')
    const entryBefore = await service.store.getById(stored.id, ['global'])
    assert.equal(parseSmartMetadata(entryBefore.metadata, entryBefore).access_count, 0)

    await service.recordAutoRecall(items, { agentId: undefined })
    const entryAfter = await service.store.getById(stored.id, ['global'])
    const meta = parseSmartMetadata(entryAfter.metadata, entryAfter)
    assert.equal(meta.access_count, 1)
    assert.equal(meta.tier, 'working')
  } finally {
    await service.close()
    rmSync(db, { recursive: true, force: true })
  }
})

test('P0-3: recall records compact diagnostics (hit counts, rerank input, elapsed) and exposes them via stats', async () => {
  const db = tempDb()
  const service = new MemoryService({ ctx: {}, settings: makeSettings(db), log: silentLog })
  try {
    await service.init()
    assert.equal(service.lastRecallDiagnostics, null)
    await service.storeMemory({ text: 'The deployment target is the staging cluster', category: 'fact', importance: 0.7 })
    const hits = await service.recall('deployment target staging', { limit: 3, touch: false })
    assert.ok(hits.length >= 1)

    const diag = service.lastRecallDiagnostics
    assert.ok(diag)
    assert.equal(diag.source, 'manual')
    assert.equal(diag.mode, 'hybrid')
    assert.equal(typeof diag.elapsedMs, 'number')
    assert.ok(diag.elapsedMs >= 0)
    assert.ok(diag.vectorResultCount >= 1)
    assert.ok(diag.bm25ResultCount >= 1)
    assert.ok(diag.fusedResultCount >= 1)
    assert.equal(diag.finalResultCount, hits.length)
    assert.equal(diag.rerankMode, 'lightweight')
    assert.equal(typeof diag.rerankInput, 'number')
    assert.equal(diag.failureStage, undefined)
    assert.equal(diag.errorMessage, undefined)

    const stats = await service.stats()
    assert.deepEqual(stats.lastRecall, diag)
    assert.equal(stats.tierMaintenance, true)
    assert.equal(stats.tierMaintenanceOnAutoRecall, false)
  } finally {
    await service.close()
    rmSync(db, { recursive: true, force: true })
  }
})

test('P0-3: a failing recall records the error and elapsed time, then rethrows', async () => {
  const db = tempDb()
  const service = new MemoryService({ ctx: {}, settings: makeSettings(db), log: silentLog })
  try {
    await service.init()
    await service.storeMemory({ text: 'The deployment target is the staging cluster', category: 'fact' })
    const originalRetrieve = service.retriever.retrieve
    const originalDiagnostics = service.retriever.getLastDiagnostics
    service.retriever.retrieve = async () => {
      service.retriever.getLastDiagnostics = () => ({
        failureStage: 'hybrid.rerank',
        errorMessage: 'simulated rerank timeout',
        mode: 'hybrid',
        vectorResultCount: 2,
        bm25ResultCount: 1,
        fusedResultCount: 2,
        finalResultCount: 0,
        stageCounts: { rerankInput: 2, afterRerank: 0 },
      })
      throw new Error('simulated timeout')
    }
    await assert.rejects(
      () => service.recall('deployment', { limit: 3, touch: false, source: 'auto-recall' }),
      /simulated timeout/,
    )
    const diag = service.lastRecallDiagnostics
    assert.equal(diag.source, 'auto-recall')
    assert.equal(diag.failureStage, 'hybrid.rerank')
    assert.equal(diag.errorMessage, 'simulated timeout')
    assert.equal(diag.vectorResultCount, 2)
    assert.equal(diag.rerankInput, 2)
    assert.ok(diag.elapsedMs >= 0)
    service.retriever.retrieve = originalRetrieve
    service.retriever.getLastDiagnostics = originalDiagnostics
  } finally {
    await service.close()
    rmSync(db, { recursive: true, force: true })
  }
})

test('P0-3: memory_recall tool returns the diagnostics summary alongside items', async () => {
  const db = tempDb()
  const service = new MemoryService({ ctx: {}, settings: makeSettings(db), log: silentLog })
  try {
    await service.init()
    await service.storeMemory({ text: 'The deployment target is the staging cluster', category: 'fact' })
    const tools = buildTools({ service, settings: makeSettings(db) })
    const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool]))
    const recalled = await byName.memory_recall.execute({ query: 'deployment target staging', limit: 3 }, { agent: { id: 'a1' } })
    assert.equal(recalled.ok, true)
    assert.ok(recalled.diagnostics)
    assert.equal(recalled.diagnostics.source, 'manual')
    assert.equal(recalled.diagnostics.finalResultCount, recalled.count)
    assert.equal(typeof recalled.diagnostics.elapsedMs, 'number')
    const stats = await byName.memory_stats.execute({}, { agent: { id: 'a1' } })
    assert.equal(stats.ok, true)
    assert.deepEqual(stats.lastRecall, recalled.diagnostics)
  } finally {
    await service.close()
    rmSync(db, { recursive: true, force: true })
  }
})
