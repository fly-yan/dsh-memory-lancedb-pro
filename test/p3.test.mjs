import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, appendFileSync, existsSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { resolveSettings } from '../dist/lib/config.js'
import { MemoryService } from '../dist/lib/service.js'
import { buildTools } from '../dist/lib/tools.js'
import { runMemoryProCommand } from '../dist/lib/maintenance.js'
import { parseSmartMetadata } from '../vendor/upstream/smart-metadata.js'

const silentLog = { info() {}, warn() {}, debug() {} }
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function tempDir(prefix = 'dsh-mlp-p3-') {
  return mkdtempSync(path.join(os.tmpdir(), prefix))
}

function makeService(dbPath, overrides = {}, ctx = {}) {
  const settings = resolveSettings({
    dbPath,
    embedding: { mode: 'local' },
    smartExtraction: false,
    autoCapture: false,
    autoRecall: false,
    ...overrides,
  })
  return new MemoryService({ ctx, settings, log: silentLog })
}

const userMessage = (text, id) => ({ id, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] })
const modelMessage = (text, id) => ({ id, role: 'assistant', source: { kind: 'model' }, content: [{ type: 'text', text }] })

test('P3-1 canonical corpus indexes MEMORY.md and memory/**.md, citations carry path + line range, and changes are incremental', async () => {
  const dir = tempDir()
  const ws = path.join(dir, 'workspace')
  const db = path.join(dir, 'db')
  mkdirSync(path.join(ws, 'memory'), { recursive: true })
  writeFileSync(
    path.join(ws, 'MEMORY.md'),
    ['# Project Memory', '', '- User prefers tab indentation for code.', '- Deployment target is the staging cluster.', ''].join('\n'),
  )
  writeFileSync(
    path.join(ws, 'memory', 'billing.md'),
    ['# Billing notes', '', 'The billing service stores invoices in PostgreSQL.', 'Invoices are archived nightly.', ''].join('\n'),
  )
  // A non-markdown file in memory/ must be ignored.
  writeFileSync(path.join(ws, 'memory', 'ignore.txt'), 'PostgreSQL secret scratch file should not be indexed')

  const service = makeService(db, {
    canonicalCorpus: { enabled: true, workspaces: [ws], syncOnSearch: true, syncIntervalMs: 0 },
  })
  try {
    await service.init()
    assert.ok(service.corpus, 'corpus service constructed')
    assert.equal(service.corpus.status().enabled, true)
    assert.equal(service.corpus.status().includeSessionTranscripts, false)

    const stats = await service.corpus.sync({ force: true })
    assert.ok(stats.documents >= 2, `indexed >= 2 docs, got ${stats.documents}`)
    assert.ok(stats.chunks >= 2, `indexed chunks, got ${stats.chunks}`)
    assert.ok(stats.indexed >= 2)
    assert.equal(stats.errors.length, 0)

    // syncOnSearch (enabled by default) makes the corpus searchable through recall.
    const hits = await service.recall('billing invoices PostgreSQL', { limit: 5, touch: false })
    const billing = hits.find((item) => item.corpus === true && /billing\.md$/.test(item.path || ''))
    assert.ok(billing, 'recall returns a corpus chunk with its path')
    assert.equal(billing.corpus, true)
    assert.equal(typeof billing.startLine, 'number')
    assert.equal(typeof billing.endLine, 'number')
    assert.ok(billing.startLine >= 1 && billing.endLine >= billing.startLine)
    assert.ok(!hits.some((item) => item.path === 'memory/ignore.txt'), 'non-markdown files are not indexed')

    // A second sync without changes must detect unchanged chunks rather than re-index them.
    const again = await service.corpus.sync({ force: true })
    assert.ok(again.unchanged >= 2, `unchanged chunks reported: ${again.unchanged}`)

    // Edit a document: incremental sync picks up the new content and recall cites it.
    appendFileSync(path.join(ws, 'memory', 'billing.md'), ['', 'The billing audit log is written to the S3 bucket billing-audit.', ''].join('\n'))
    const afterEdit = await service.corpus.sync({ force: true })
    assert.ok(afterEdit.indexed >= 1 || afterEdit.changed >= 1, 'changed document is re-indexed')
    const newHits = await service.recall('billing audit log S3 bucket billing-audit', { limit: 8, touch: false })
    const edited = newHits.find((item) => item.corpus === true && /billing\.md$/.test(item.path || '') && /S3 bucket/.test(item.text || ''))
    assert.ok(edited, 'recall sees the edited corpus content')
    assert.ok(edited.endLine >= edited.startLine)

    // corpus read returns the workspace-relative file slice and line numbers.
    const read = await service.corpus.readFile('MEMORY.md', { from: 1, lines: 2, workspaceDir: ws })
    assert.ok(read && /Project Memory/.test(read.text))
    assert.equal(read.from, 1)
    assert.equal(read.lines, 2)

    const viaCmd = await runMemoryProCommand('corpus status', { service })
    assert.equal(viaCmd.kind, 'success')
    assert.match(viaCmd.text, /"enabled": true/)
    const syncCmd = await runMemoryProCommand('corpus sync --force', { service })
    assert.equal(syncCmd.kind, 'success')
    assert.match(syncCmd.text, /documents: /)
    const readCmd = await runMemoryProCommand('corpus read MEMORY.md --lines 1', { service })
    assert.equal(readCmd.kind, 'success')
    assert.match(readCmd.text, /Project Memory/)
  } finally {
    await service.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('P3-1 corpus is off by default and config carries the enable switch', async () => {
  const dir = tempDir()
  const service = makeService(path.join(dir, 'db'))
  try {
    await service.init()
    assert.equal(service.corpus, null)
    assert.equal((await service.stats()).advanced.canonicalCorpus.enabled, false)
    const cmd = await runMemoryProCommand('corpus sync', { service })
    assert.equal(cmd.kind, 'error')
    assert.match(cmd.text, /canonical corpus is not enabled/)
  } finally {
    await service.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('P3-2 session memory stores a compaction summary as a session-summary memory once per compaction', async () => {
  const dir = tempDir()
  const service = makeService(path.join(dir, 'db'), { sessionMemory: { enabled: true } })
  try {
    await service.init()
    const summary = 'We discussed the deployment target staging cluster and agreed to use PostgreSQL billing.'
    const first = await service.captureSessionSummary({
      sessionId: 'sess-1', agentId: 'sess-1', summary, compactionId: 'cmp-1', scope: undefined,
    })
    assert.equal(first.status, 'stored')
    const dup = await service.captureSessionSummary({
      sessionId: 'sess-1', agentId: 'sess-1', summary, compactionId: 'cmp-1',
    })
    assert.equal(dup.status, 'duplicate')

    const listed = await service.listMemories({ limit: 20 })
    assert.equal(listed.length, 1)
    const item = listed[0]
    assert.equal(item.content, summary)
    assert.equal(item.tier, 'peripheral')
    assert.equal(item.memoryCategory, 'patterns')
    const entry = await service.store.getById(first.id, ['global'])
    const meta = parseSmartMetadata(entry.metadata, entry)
    assert.equal(meta.type, 'session-summary')
    assert.equal(meta.sessionId, 'sess-1')
    assert.equal(meta.agentId, 'sess-1')
    assert.equal(meta.tier, 'peripheral')

    // The summary is recallable.
    const hits = await service.recall('deployment target staging cluster PostgreSQL billing', { limit: 5, touch: false })
    assert.ok(hits.some((hit) => hit.id === first.id), 'summary can be recalled')
    const stats = await service.stats()
    assert.equal(stats.advanced.sessionMemory, true)
  } finally {
    await service.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('P3-2 sessionMemory disabled by default: captureSessionSummary is a no-op', async () => {
  const dir = tempDir()
  const service = makeService(path.join(dir, 'db'))
  try {
    await service.init()
    const res = await service.captureSessionSummary({ sessionId: 's', agentId: 's', summary: 'x', compactionId: 'c' })
    assert.equal(res.status, 'disabled')
    assert.equal((await service.listMemories()).length, 0)
  } finally {
    await service.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('P3-3 reflection: LLM reflection is sliced and persisted as reflection memories', async () => {
  const dir = tempDir()
  const reflectionText = [
    '## Context (session background)',
    '- (none captured)',
    '',
    '## Decisions (durable)',
    '- Use PostgreSQL for billing',
    '',
    '## Invariants',
    '- Always verify the deployment target before shipping',
    '',
    '## Derived',
    '- This run showed that staging needs a fresh migration step',
  ].join('\n')
  const calls = []
  const stubLlm = {
    async completeText(prompt, label, system) {
      calls.push({ prompt, label, system })
      return reflectionText
    },
    async completeJson() { return null },
    getLastError() { return null },
  }
  const service = makeService(path.join(dir, 'db'), { memoryReflection: { enabled: true } })
  service._llmClientFactory = () => stubLlm
  try {
    await service.init()
    assert.equal(service.llmClient, stubLlm, 'llm client built even with smartExtraction off')
    assert.equal(service.smartExtractor, null)
    const messages = [
      userMessage('Let us use PostgreSQL for billing and verify the deployment target first.', 'u1'),
      modelMessage('Agreed. I will always verify the deployment target before shipping.', 'a1'),
    ]
    const res = await service.reflect({ agentId: 'agent-r', sessionId: 'sess-r', messages })
    assert.equal(res.status, 'stored', `reflection status: ${res.status} ${res.error || ''}`)
    assert.ok(res.storedKinds.includes('item-invariant') || res.storedKinds.length > 0)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].label, 'memory-reflection')
    assert.match(calls[0].prompt, /deployment target/)
    assert.match(calls[0].system, /## Invariants/)
    assert.ok(res.slices.invariants.length >= 1, 'invariant slice extracted')
    assert.ok(res.slices.derived.length >= 1, 'derived slice extracted')

    const rows = await service.store.list(['global'], 'reflection', 50, 0)
    assert.ok(rows.length >= 1, 'reflection rows persisted in LanceDB')
    assert.ok(rows.some((row) => /Always verify the deployment target/.test(row.text)))

    const empty = await service.reflect({ agentId: 'agent-r', sessionId: 'sess-r', messages: [] })
    assert.equal(empty.status, 'empty')

    // Manual /memory-pro reflect uses the agent session messages.
    const cmd = await runMemoryProCommand('reflect', {
      service, agentId: 'agent-r',
      getMessages: () => messages,
    })
    assert.equal(cmd.kind, 'success')
    assert.match(cmd.text, /reflection: (stored|deduped)/)
  } finally {
    await service.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('P3-3 reflection disabled by default; reflect returns disabled', async () => {
  const dir = tempDir()
  const service = makeService(path.join(dir, 'db'))
  try {
    await service.init()
    assert.equal((await service.reflect({ agentId: 'a', messages: [] })).status, 'disabled')
    assert.equal((await runMemoryProCommand('reflect', { service })).kind, 'error')
  } finally {
    await service.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('P3-4 dreaming: a manual sweep archives duplicate memories in the light phase; REM/deep phases can be disabled', async () => {
  const dir = tempDir()
  const service = makeService(path.join(dir, 'db'), {
    dreaming: {
      enabled: true,
      phases: {
        light: { enabled: true, lookbackDays: 2, limit: 50, dedupeSimilarity: 0.9 },
        deep: { enabled: false },
        rem: { enabled: false },
      },
    },
  })
  try {
    await service.init()
    assert.ok(service.dreaming, 'dreaming engine constructed')
    const text = 'The billing service stores invoices in PostgreSQL.'
    const a = await service.storeMemory({ text, category: 'fact', importance: 0.6 })
    const b = await service.storeMemory({ text, category: 'fact', importance: 0.6 })
    const c = await service.storeMemory({ text: 'The weather in Beijing is clear today', category: 'fact', importance: 0.6 })

    const result = await service.dream(['global'])
    assert.equal(result.status, 'done')
    assert.equal(result.enabled, true)
    assert.deepEqual(result.scopes, ['global'])
    assert.ok(result.phases.light.archived >= 1, `light archived duplicates: ${result.phases.light.archived}`)
    assert.equal(result.phases.deep.changed, 0)
    assert.equal(result.phases.rem.changed, 0)

    const stats = await service.stats()
    assert.equal(stats.advanced.dreaming.enabled, true)
    assert.ok(stats.advanced.dreaming.lastSweep)

    // One of the two duplicate rows is archived; the third distinct one stays active.
    const listed = await service.listMemories({ limit: 20 })
    const archivedRows = await service.fetchAllForTest?.()
    // Inspect raw metadata for archived state.
    const rows = await service.store.list(['global'], undefined, 50, 0)
    const archived = rows.filter((row) => parseSmartMetadata(row.metadata, row).state === 'archived')
    assert.equal(archived.length, result.phases.light.archived)
    assert.ok(archived.length >= 1)
    assert.ok(archived[0].id === a.id || archived[0].id === b.id)
    assert.ok(!rows.some((row) => row.id === c.id && parseSmartMetadata(row.metadata, row).state === 'archived'))
    void listed
  } finally {
    await service.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('P3-4 dreaming disabled by default: dream returns disabled and the command errors', async () => {
  const dir = tempDir()
  const service = makeService(path.join(dir, 'db'))
  try {
    await service.init()
    assert.equal(service.dreaming, null)
    assert.equal((await service.dream(['global'])).status, 'disabled')
    const res = await runMemoryProCommand('dream', { service })
    assert.equal(res.kind, 'error')
    assert.match(res.text, /dreaming is not enabled/)
  } finally {
    await service.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('P3-3 self_improvement tools: log → review → extract_skill scaffold in workspace/.learnings and skills/', async () => {
  const dir = tempDir()
  const ws = path.join(dir, 'workspace')
  mkdirSync(ws, { recursive: true })
  const service = makeService(path.join(dir, 'db'))
  try {
    await service.init()
    const tools = buildTools({ service, settings: service.settings })
    const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool]))
    assert.ok(byName.self_improvement_log)
    assert.ok(byName.self_improvement_review)
    assert.ok(byName.self_improvement_extract_skill)
    const exec = { agent: { id: 'agent-1', session: { header: { cwd: ws } } } }

    const logged = await byName.self_improvement_log.execute({
      type: 'learning', summary: 'Verify deployment target before shipping', details: 'Staging differed from production',
      suggestedAction: 'Add a preflight check', category: 'best_practice', area: 'infra', priority: 'high',
    }, exec)
    assert.equal(logged.ok, true)
    assert.match(logged.id, /^(LRN|ERR)-\d{8}-\d{3}$/)
    const learningsFile = path.join(ws, '.learnings', 'LEARNINGS.md')
    assert.ok(existsSync(learningsFile))
    assert.match(readFileSync(learningsFile, 'utf8'), /Verify deployment target before shipping/)

    const review = await byName.self_improvement_review.execute({}, exec)
    assert.equal(review.ok, true)
    assert.equal(review.stats.total, 1)
    assert.equal(review.stats.pending, 1)
    assert.equal(review.stats.high, 1)

    const extracted = await byName.self_improvement_extract_skill.execute({
      learningId: logged.id, skillName: 'deploy-preflight',
    }, exec)
    assert.equal(extracted.ok, true)
    assert.equal(extracted.skillPath, 'skills/deploy-preflight/SKILL.md')
    const skillFile = path.join(ws, 'skills', 'deploy-preflight', 'SKILL.md')
    assert.ok(existsSync(skillFile))
    const skillText = readFileSync(skillFile, 'utf8')
    assert.match(skillText, /name: deploy-preflight/)
    assert.match(skillText, /Verify deployment target before shipping/)
    assert.match(skillText, /## Source Learning/)

    const review2 = await byName.self_improvement_review.execute({}, exec)
    assert.equal(review2.stats.promoted, 1)

    const bad = await byName.self_improvement_extract_skill.execute({ learningId: 'nope', skillName: 'x' }, exec)
    assert.equal(bad.ok, false)
    const missing = await byName.self_improvement_extract_skill.execute({ learningId: 'LRN-20260101-999', skillName: 'x-y' }, exec)
    assert.equal(missing.ok, false)
    assert.match(missing.error, /not found/)
  } finally {
    await service.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('P3-2 session/event hook stores a session-summary memory when sessionMemory is enabled', async () => {
  const dir = tempDir()
  const db = path.join(dir, 'db')
  // Minimal fake ctx that mimics the session/event hook surface.
  const handlers = new Map()
  const toolMap = new Map()
  const ctx = {
    get(name) {
      if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'ark', model: 'deepseek-v4.1-flash' }) }
      if (name === 'commands') return { register: (d) => { toolMap.set('cmd:' + d.name, d); return () => toolMap.delete('cmd:' + d.name) } }
      return undefined
    },
    on(event, handler) {
      if (!handlers.has(event)) handlers.set(event, [])
      handlers.get(event).push(handler)
      return () => { const list = handlers.get(event); const i = list.indexOf(handler); if (i >= 0) list.splice(i, 1) }
    },
    tools: { register(definition) { toolMap.set(definition.name, definition); return () => toolMap.delete(definition.name) } },
    logger: { info() {}, warn() {}, debug() {} },
  }
  const { apply } = await import('../dist/index.js')
  const dispose = apply(ctx, {
    dbPath: db, embedding: { mode: 'local' }, smartExtraction: false, autoCapture: false, autoRecall: false,
    sessionMemory: { enabled: true },
  })
  try {
    assert.ok(handlers.get('session/event')?.length === 1, 'session/event hook registered')
    const hook = handlers.get('session/event')[0]
    hook({ id: 'sess-hook' }, { type: 'compaction/summary', data: { compactionId: 'cmp-hook', summary: 'Hook summary: we chose PostgreSQL for the billing ledger.' } })
    // Let the async store finish.
    const listTool = toolMap.get('memory_list')
    let count = 0
    for (let i = 0; i < 80; i += 1) {
      await sleep(25)
      const listed = await listTool.execute({ limit: 10 }, { agent: { id: 'sess-hook' } })
      count = listed.count
      if (count >= 1) break
    }
    assert.equal(count, 1, 'summary stored via hook')
    const remembered = (await toolMap.get('memory_list').execute({ limit: 10 }, { agent: { id: 'sess-hook' } })).items[0]
    assert.match(remembered.content, /Hook summary: we chose PostgreSQL/)
    assert.equal(remembered.memoryCategory, 'patterns')

    // Unrelated session events are ignored.
    hook({ id: 'sess-hook' }, { type: 'turn/end', data: {} })
    await sleep(50)
    assert.equal((await toolMap.get('memory_list').execute({ limit: 10 }, { agent: { id: 'sess-hook' } })).count, 1)
  } finally {
    try { dispose() } catch {}
    await sleep(60)
    rmSync(dir, { recursive: true, force: true })
  }
})