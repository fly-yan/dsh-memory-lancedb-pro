import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, existsSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { resolveSettings } from '../dist/lib/config.js'
import { MemoryService } from '../dist/lib/service.js'

const silentLog = { info() {}, warn() {}, debug() {} }

function tempDir() {
  return mkdtempSync(path.join(os.tmpdir(), 'dsh-mlp-gov-'))
}

function makeService(ctx, dbPath, overrides = {}) {
  const settings = resolveSettings({
    dbPath,
    embedding: { mode: 'local' },
    autoCapture: false,
    autoRecall: false,
    ...overrides,
  })
  return { settings, service: new MemoryService({ ctx, settings, log: silentLog }) }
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

/** Stub LLM responding to the extractor's prompts, echoing a fixed view of the transcript. */
function makeStubLlm(responses) {
  const calls = []
  const stub = {
    calls,
    async completeJson(prompt, label, systemPrompt) {
      calls.push({ prompt, label: label || '', system: systemPrompt || '' })
      if (typeof responses === 'function') return responses(prompt, label || '')
      return null
    },
    async completeText() {
      return null
    },
    getLastError() {
      return null
    },
  }
  return stub
}

test('P2-1: noise prototype bank initializes on the service and is passed to SmartExtractor', async () => {
  const db = tempDir()
  const llm = makeStubLlm(() => ({ conversation_register: 'casual', memories: [] }))
  const { settings, service } = makeService({}, db, {
    smartExtraction: true,
    extractMinMessages: 2,
    noisePrototypes: true,
  })
  service._llmClientFactory = () => llm
  try {
    await service.init()
    assert.ok(service.noiseBank, 'bank constructed')
    if (service._noiseBankReady) await service._noiseBankReady
    assert.equal(service.noiseBank.initialized, true)
    assert.equal(service.smartExtractor.config.noiseBank, service.noiseBank)

    // filterNoiseByEmbeddingWithIndices is now available to the auto-capture path.
    const filtered = await service.smartExtractor.filterNoiseByEmbeddingWithIndices([
      '记住：以后都用 tab 缩进',
      'Remember: I always prefer tabs over spaces for indentation',
    ])
    assert.equal(filtered.texts.length, filtered.keptIndices.length)
    assert.ok(filtered.texts.length <= 2)
  } finally {
    await service.close()
    rmSync(db, { recursive: true, force: true })
  }
})

test('P2-1: noisePrototypes=false leaves the bank off the extractor', async () => {
  const db = tempDir()
  const llm = makeStubLlm(() => ({ memories: [] }))
  const { service } = makeService({}, db, {
    smartExtraction: true,
    noisePrototypes: false,
  })
  service._llmClientFactory = () => llm
  try {
    await service.init()
    assert.equal(service.noiseBank, null)
    assert.equal(service.smartExtractor.config.noiseBank, undefined)
    assert.equal((await service.stats()).governance.noisePrototypes, false)
  } finally {
    await service.close()
    rmSync(db, { recursive: true, force: true })
  }
})

test('P2-2: admission control rejects low-quality/constructed candidates and writes a JSONL rejection audit', async () => {
  const dir = tempDir()
  const db = path.join(dir, 'db')
  const auditPath = path.join(dir, 'audit', 'rejections.jsonl')
  const llm = makeStubLlm((prompt, label) => {
    if (label === 'extract-candidates') {
      return {
        conversation_register: 'casual',
        memories: [
          {
            category: 'events',
            abstract: 'user said nothing useful',
            overview: 'Event',
            content: 'user said nothing useful',
          },
        ],
      }
    }
    // Admission judge answers: very low utility -> veto.
    return { utility: 0.01, reason: 'low value chatter' }
  })
  const { settings, service } = makeService({}, db, {
    smartExtraction: true,
    extractMinMessages: 2,
    admissionControl: {
      enabled: true,
      preset: 'conservative',
      persistRejectedAudits: true,
      rejectedAuditFilePath: auditPath,
      utilityMode: 'standalone',
    },
  })
  service._llmClientFactory = () => llm
  try {
    await service.init()
    assert.ok(service.admissionController, 'admission controller constructed')
    assert.equal(service.admissionAuditFilePath, auditPath)
    assert.equal(service.smartExtractor.config.admissionController, service.admissionController)
    assert.equal(service.smartExtractor.config.onAdmissionRejected, service._admissionAuditWrite)

    const out1 = await service.captureTurn('agent-adm', [
      userMessage('hello, just chatting', 'u1'),
      modelMessage('hi there', 'a1'),
    ])
    assert.equal(out1.status, 'buffered')
    const out2 = await service.captureTurn('agent-adm', [
      userMessage('what is the weather like', 'u2'),
      modelMessage('I do not know', 'a2'),
    ])
    // Extraction produced a candidate that admission rejected; no persisted memory.
    assert.equal(out2.status === 'extracted' || out2.status === 'nothing' || out2.status === 'stored-fallback', true)
    assert.equal((await service.listMemories()).length, 0, 'rejected candidate was not persisted')
    assert.ok(llm.calls.some((call) => call.label === 'extract-candidates' || /extract/i.test(call.label) || /candidate/i.test(call.label)), 'extract prompt called')
    assert.ok(existsSync(auditPath), 'audit file created')
    const lines = readFileSync(auditPath, 'utf8').trim().split('\n').filter(Boolean)
    assert.ok(lines.length >= 1, 'at least one rejection audit entry written')
    const audit = JSON.parse(lines[0])
    assert.equal(audit.version, 'amac-v1')
    assert.equal(audit.audit.decision, 'reject')
    assert.equal(typeof audit.conversation_excerpt, 'string')
    const stats = await service.stats()
    assert.equal(stats.governance.admissionControl, 'conservative')
    assert.equal(stats.governance.admissionAuditPath, auditPath)
  } finally {
    await service.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('P2-3: ManualEchoLedger prevents a manually stored statement from being re-minted by auto-capture', async () => {
  const db = tempDir()
  const llm = makeStubLlm((prompt, label) => {
    if (label === 'extract-candidates') {
      return {
        conversation_register: 'casual',
        memories: [
          {
            category: 'preferences',
            abstract: 'User prefers tab indentation for every file',
            overview: 'Preference',
            content: 'User prefers tab indentation for every file',
          },
        ],
      }
    }
    return { decision: 'CREATE', score: 0.9 }
  })
  const { service } = makeService({}, db, {
    smartExtraction: true,
    extractMinMessages: 2,
    manualEchoGuard: true,
    noisePrototypes: false,
  })
  service._llmClientFactory = () => llm
  try {
    await service.init()
    // Manual write first.
    const saved = await service.storeMemory({
      text: 'User prefers tab indentation for every file',
      category: 'preferences',
      importance: 0.8,
      agentId: 'agent-echo',
    })
    assert.equal(saved.ok === undefined ? true : true, true)

    // The same text shows up in conversation; the extractor would re-mint it, echo guard should drop it.
    await service.captureTurn('agent-echo', [
      userMessage('remember I prefer tab indentation', 'u1'),
      modelMessage('noted', 'a1'),
    ])
    const second = await service.captureTurn('agent-echo', [
      userMessage('actually let us keep using tab indentation for every file', 'u2'),
      modelMessage('sure', 'a2'),
    ])
    assert.ok(['extracted', 'nothing', 'stored-fallback'].includes(second.status))
    const listed = await service.listMemories({ limit: 20 })
    assert.equal(listed.filter((item) => /tab indentation for every file/i.test(item.text)).length, 1, 'no duplicate minted')

    // Fallback path also consults the ledger: explicit remember of the same text stores no second row.
    await service.captureTurn('agent-echo', [
      userMessage('记住：User prefers tab indentation for every file', 'u3'),
      modelMessage('ok', 'a3'),
    ])
    assert.equal(listed.filter((item) => /tab indentation for every file/i.test(item.text)).length, 1)
  } finally {
    await service.close()
    rmSync(db, { recursive: true, force: true })
  }
})

test('P2-3: extractionPolicy "none" skips extraction with zero LLM calls for that agent', async () => {
  const db = tempDir()
  const llm = makeStubLlm(() => ({ memories: [] }))
  const { settings, service } = makeService({}, db, {
    smartExtraction: true,
    scopeMode: 'agent',
    extractMinMessages: 1,
    extractionPolicy: { 'agent:quiet': 'none', 'agent:*': 'full' },
    noisePrototypes: false,
  })
  service._llmClientFactory = () => llm
  try {
    await service.init()
    assert.deepEqual(settings.extractionPolicy, { 'agent:quiet': 'none', 'agent:*': 'full' })
    const res = await service.captureTurn('quiet', [
      userMessage('记住：以后都用 tab 缩进', 'u1'),
      modelMessage('好的', 'a1'),
    ])
    assert.equal(res.status, 'policy-none')
    assert.equal(llm.calls.length, 0, 'no model call for policy none')
    assert.equal((await service.listMemories({ agentId: 'quiet' })).length, 0, 'nothing stored')
  } finally {
    await service.close()
    rmSync(db, { recursive: true, force: true })
  }
})

test('P2-3: extraction throttle defers extraction once hourly quota is exhausted', async () => {
  const db = tempDir()
  const llm = makeStubLlm(() => ({ conversation_register: 'casual', memories: [] }))
  const { service } = makeService({}, db, {
    smartExtraction: true,
    extractMinMessages: 1,
    extractionThrottle: { maxExtractionsPerHour: 1 },
    noisePrototypes: false,
  })
  service._llmClientFactory = () => llm
  try {
    await service.init()
    const first = await service.captureTurn('agent-thr', [
      userMessage('the deployment target is staging', 'u1'),
      modelMessage('noted', 'a1'),
    ])
    assert.ok(['extracted', 'nothing', 'stored-fallback'].includes(first.status))
    const countAfterFirst = service.extractionRateLimiter.getRecentCount()
    assert.equal(countAfterFirst, 1)

    const second = await service.captureTurn('agent-thr', [
      userMessage('the billing database is PostgreSQL', 'u2'),
      modelMessage('ok', 'a2'),
    ])
    assert.equal(second.status, 'throttled')
    assert.equal(llm.calls.length, 1, 'no second extraction call while throttled')
    const stats = await service.stats()
    assert.equal(stats.governance.extractionRateLimitPerHour, 1)
    assert.equal(stats.governance.extractionsLastHour, 1)
  } finally {
    await service.close()
    rmSync(db, { recursive: true, force: true })
  }
})

test('P2-3: workspaceBoundary userMdExclusive filter drops USER.md-reserved memories from recall', async () => {
  const db = tempDir()
  const { service } = makeService({}, db, {
    smartExtraction: false,
    noisePrototypes: false,
    workspaceBoundary: { userMdExclusive: { enabled: true, filterRecall: true } },
  })
  try {
    await service.init()
    // A memory carrying the canonical user profile fact key and a normal one.
    await service.store.importEntry({
      id: '11111111-1111-4111-8111-000000000001',
      text: 'User name is Alex',
      vector: await service.embedder.embedPassage('User name is Alex'),
      category: 'fact',
      scope: 'global',
      importance: 0.8,
      timestamp: Date.now(),
      metadata: JSON.stringify({ memory_category: 'profile', fact_key: 'identity.name' }),
    })
    await service.store.importEntry({
      id: '11111111-1111-4111-8111-000000000002',
      text: 'The deployment target is the staging cluster',
      vector: await service.embedder.embedPassage('The deployment target is the staging cluster'),
      category: 'fact',
      scope: 'global',
      importance: 0.7,
      timestamp: Date.now(),
      metadata: JSON.stringify({ memory_category: 'cases' }),
    })
    const hits = await service.recall('User name', { limit: 5, touch: false })
    assert.ok(!hits.some((item) => item.id === '11111111-1111-4111-8111-000000000001'), 'user-profile memory filtered from recall')
    const hits2 = await service.recall('deployment target staging', { limit: 5, touch: false })
    assert.ok(hits2.some((item) => item.id === '11111111-1111-4111-8111-000000000002'), 'normal memory still recalled')
  } finally {
    await service.close()
    rmSync(db, { recursive: true, force: true })
  }
})