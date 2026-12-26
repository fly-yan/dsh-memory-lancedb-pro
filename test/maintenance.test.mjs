import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { resolveSettings } from '../dist/lib/config.js'
import { MemoryService } from '../dist/lib/service.js'
import {
  deleteBulk,
  exportMemories,
  fetchAllEntries,
  reembedMemories,
  runMemoryProCommand,
  upgradeMemories,
} from '../dist/lib/maintenance.js'
import { parseSmartMetadata } from '../vendor/upstream/smart-metadata.js'

const silentLog = { info() {}, warn() {}, debug() {} }

function tempDir() {
  return mkdtempSync(path.join(os.tmpdir(), 'dsh-mlp-maint-'))
}

function makeService(dbPath, overrides = {}) {
  const settings = resolveSettings({
    dbPath,
    embedding: { mode: 'local' },
    smartExtraction: false,
    autoCapture: false,
    autoRecall: false,
    allowedScopes: ['project:alpha'],
    ...overrides,
  })
  return new MemoryService({ ctx: {}, settings, log: silentLog })
}

async function put(service, entry) {
  const text = entry.text
  const id = entry.id ?? `00000000-0000-4000-8000-${String(Math.floor(Math.random() * 1e12)).padStart(12, '0')}`
  await service.store.importEntry({
    id,
    text,
    vector: await service.embedder.embedPassage(text),
    category: entry.category ?? 'fact',
    scope: entry.scope ?? 'global',
    importance: entry.importance ?? 0.7,
    timestamp: entry.timestamp ?? Date.now(),
    metadata: entry.metadata ?? '{}',
  })
  return id
}

const ID = (n) => `11111111-1111-4111-8111-${String(n).padStart(12, '0')}`

test('export covers every scope by default and filters by scope; entries carry no vectors', async () => {
  const db = tempDir()
  const service = makeService(db)
  try {
    await service.init()
    await put(service, { id: ID(1), text: 'Global memory about deployment', scope: 'global', timestamp: 1000 })
    await put(service, { id: ID(2), text: 'Project alpha uses blue-green deployment', scope: 'project:alpha', timestamp: 2000, category: 'decision' })

    const all = await exportMemories(service, {})
    assert.equal(all.count, 2)
    assert.deepEqual(all.scopeCounts, { global: 1, 'project:alpha': 1 })
    assert.equal(all.data.version, '1.0')
    assert.equal(all.data.filters.scope, null)
    for (const memory of all.memories) {
      assert.equal('vector' in memory, false)
      assert.deepEqual(Object.keys(memory).sort(), ['category', 'id', 'importance', 'metadata', 'scope', 'text', 'timestamp'])
    }

    const scoped = await exportMemories(service, { scope: 'global' })
    assert.equal(scoped.count, 1)
    assert.equal(scoped.memories[0].id, ID(1))

    const jsonl = await exportMemories(service, { format: 'jsonl' })
    const lines = jsonl.text.trim().split('\n')
    assert.equal(lines.length, 2)
    assert.deepEqual(JSON.parse(lines[0]).id, ID(2))

    await assert.rejects(() => exportMemories(service, { scope: 'project:beta' }), /not allowed/)
    await assert.rejects(() => exportMemories(service, { format: 'xml' }), /--format must be json or jsonl/)
  } finally {
    await service.close()
    rmSync(db, { recursive: true, force: true })
  }
})

test('fetchAllEntries pages through more than one page without truncation, and honours an explicit limit', async () => {
  const rows = Array.from({ length: 1200 }, (_, index) => ({
    id: `id-${index}`,
    text: `row ${index}`,
    category: 'fact',
    scope: 'global',
    importance: 0.5,
    timestamp: index,
    metadata: '{}',
  }))
  const calls = []
  const store = {
    async list(scopeFilter, category, limit, offset) {
      calls.push({ limit, offset })
      return rows.slice(offset, offset + limit)
    },
  }
  const all = await fetchAllEntries(store)
  assert.equal(all.length, 1200)
  assert.equal(calls.length, 3)
  assert.deepEqual(calls[0], { limit: 500, offset: 0 })
  assert.deepEqual(calls[2], { limit: 500, offset: 1000 })

  const limited = await fetchAllEntries(store, { limit: 700 })
  assert.equal(limited.length, 700)
  assert.equal(limited[699].id, 'id-699')
})

test('export → import round-trips ids, text, scope, timestamp, importance and metadata across scopes', async () => {
  const dir = tempDir()
  const dbA = path.join(dir, 'source')
  const dbB = path.join(dir, 'target')
  const outJson = path.join(dir, 'dump with space.json')
  const outJsonl = path.join(dir, 'dump.jsonl')
  const a = makeService(dbA)
  try {
    await a.init()
    await put(a, { id: ID(1), text: 'Global fact: the deployment target is staging', scope: 'global', timestamp: 1700000000000, importance: 0.8, metadata: JSON.stringify({ note: 'keep me' }) })
    await put(a, { id: ID(2), text: 'Project alpha uses blue-green deployment', scope: 'project:alpha', timestamp: 1700000060000, category: 'decision', importance: 0.65, metadata: JSON.stringify({ memory_category: 'events' }) })

    const exported = await runMemoryProCommand(`export --output "${outJson}"`, { service: a })
    assert.equal(exported.kind, 'success')
    assert.match(exported.text, /Exported 2 memories/)
    assert.ok(existsSync(outJson))

    const exportedJsonl = await runMemoryProCommand(`export --format jsonl --output "${outJsonl}"`, { service: a })
    assert.equal(exportedJsonl.kind, 'success')
    assert.equal(readFileSync(outJsonl, 'utf8').trim().split('\n').length, 2)
  } finally {
    await a.close()
  }

  const b = makeService(dbB)
  try {
    await b.init()
    const dry = await runMemoryProCommand(`import "${outJson}" --dry-run`, { service: b })
    assert.equal(dry.kind, 'success')
    assert.match(dry.text, /DRY RUN/)
    assert.match(dry.text, /would import: 2/)
    assert.equal((await fetchAllEntries(b.store)).length, 0, 'dry-run writes nothing')

    const imported = await runMemoryProCommand(`import "${outJson}"`, { service: b })
    assert.equal(imported.kind, 'success')
    assert.match(imported.text, /imported: 2/)
    assert.match(imported.text, /skipped: 0/)

    const stored = await fetchAllEntries(b.store)
    assert.equal(stored.length, 2)
    const byId = new Map(stored.map((entry) => [entry.id, entry]))
    assert.equal(byId.get(ID(1)).text, 'Global fact: the deployment target is staging')
    assert.equal(byId.get(ID(1)).scope, 'global')
    assert.equal(byId.get(ID(1)).timestamp, 1700000000000)
    assert.equal(byId.get(ID(1)).importance, 0.8)
    assert.equal(byId.get(ID(1)).metadata, JSON.stringify({ note: 'keep me' }))
    assert.equal(byId.get(ID(2)).scope, 'project:alpha')
    assert.equal(byId.get(ID(2)).category, 'decision')
    assert.equal(byId.get(ID(2)).timestamp, 1700000060000)
    assert.equal(byId.get(ID(2)).importance, 0.65)

    const again = await runMemoryProCommand(`import "${outJson}"`, { service: b })
    assert.equal(again.kind, 'success')
    assert.match(again.text, /imported: 0\s+skipped: 2/)
    assert.equal((await fetchAllEntries(b.store)).length, 2, 're-import is idempotent by id')

    // JSONL import parses the same way.
    const importedJsonl = await runMemoryProCommand(`import "${outJsonl}" --dry-run`, { service: b })
    assert.match(importedJsonl.text, /would import: 0\s+would skip \(existing id\): 2/)

    // Invalid entries are reported and skipped; the rest import.
    const mixed = path.join(dir, 'mixed.json')
    writeFileSync(mixed, JSON.stringify({ memories: [
      { text: '' , scope: 'global' },
      { nope: true },
      { id: ID(3), text: 'Mixed valid entry', scope: 'project:alpha', timestamp: 1700000120000 },
    ] }))
    const mixedDry = await runMemoryProCommand(`import "${mixed}" --dry-run`, { service: b })
    assert.match(mixedDry.text, /valid: 1\s+invalid: 2/)
    assert.match(mixedDry.text, /would import: 1/)
    const mixedRun = await runMemoryProCommand(`import "${mixed}"`, { service: b })
    assert.match(mixedRun.text, /imported: 1\s+skipped: 0\s+failed: 0\s+invalid: 2/)
    assert.equal((await fetchAllEntries(b.store)).length, 3)
  } finally {
    await b.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('import --scope overrides every entry scope; unknown scope is refused', async () => {
  const dir = tempDir()
  const db = path.join(dir, 'db')
  const service = makeService(db)
  try {
    await service.init()
    const file = path.join(dir, 'in.json')
    writeFileSync(file, JSON.stringify({ memories: [
      { id: ID(9), text: 'Scoped on import', scope: 'global', timestamp: 1700000000000 },
    ] }))
    const res = await runMemoryProCommand(`import "${file}" --scope project:alpha`, { service })
    assert.equal(res.kind, 'success')
    assert.match(res.text, /imported: 1/)
    const stored = await fetchAllEntries(service.store)
    assert.equal(stored.length, 1)
    assert.equal(stored[0].scope, 'project:alpha')

    const refused = await runMemoryProCommand(`import "${file}" --scope project:beta`, { service })
    assert.equal(refused.kind, 'error')
    assert.match(refused.text, /not allowed/)

    const missing = await runMemoryProCommand('import "C:\\no\\such\\file.json"', { service })
    assert.equal(missing.kind, 'error')
    assert.match(missing.text, /cannot read import file/)
  } finally {
    await service.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('delete-bulk: refuses without a narrowing filter, dry-runs by default, deletes only inside the resolved scope with --apply', async () => {
  const db = tempDir()
  const service = makeService(db)
  try {
    await service.init()
    const OLD1 = Date.parse('2025-01-01T00:00:00Z')
    const OLD2 = Date.parse('2025-02-01T00:00:00Z')
    const NEW1 = Date.parse('2026-06-01T00:00:00Z')
    await put(service, { id: ID(1), text: 'Old global one', scope: 'global', timestamp: OLD1 })
    await put(service, { id: ID(2), text: 'Old global two', scope: 'global', timestamp: OLD2, category: 'decision' })
    await put(service, { id: ID(3), text: 'New global one', scope: 'global', timestamp: NEW1 })
    await put(service, { id: ID(4), text: 'Old project alpha', scope: 'project:alpha', timestamp: OLD1 })

    const noFilter = await runMemoryProCommand('delete-bulk', { service })
    assert.equal(noFilter.kind, 'error')
    assert.match(noFilter.text, /narrowing filter/)

    const dry = await runMemoryProCommand('delete-bulk --before 2026-01-01', { service })
    assert.equal(dry.kind, 'success')
    assert.match(dry.text, /DRY RUN/)
    assert.match(dry.text, /matching: 2 \(of 2\)/)
    assert.equal((await fetchAllEntries(service.store)).length, 4, 'dry-run deletes nothing')

    const applied = await runMemoryProCommand('delete-bulk --before 2026-01-01 --apply', { service })
    assert.equal(applied.kind, 'success')
    assert.match(applied.text, /deleted: 2 of 2/)
    let ids = (await fetchAllEntries(service.store)).map((entry) => entry.id).sort()
    assert.deepEqual(ids, [ID(3), ID(4)].sort())

    const alpha = await runMemoryProCommand('delete-bulk --before 2026-01-01 --scope project:alpha --apply', { service })
    assert.match(alpha.text, /deleted: 1 of 1/)
    ids = (await fetchAllEntries(service.store)).map((entry) => entry.id)
    assert.deepEqual(ids, [ID(3)])

    // Category narrows further; limit caps the applied batch.
    await put(service, { id: ID(5), text: 'Old global decision', scope: 'global', timestamp: OLD1, category: 'decision' })
    const byCategory = await runMemoryProCommand('delete-bulk --before 2026-01-01 --category decision --apply --limit 1', { service })
    assert.match(byCategory.text, /deleted: 1 of 1/)
    assert.equal((await fetchAllEntries(service.store)).length, 1)

    await assert.rejects(() => deleteBulk(service, { before: 'not-a-date', apply: false }), /not a valid date/)
  } finally {
    await service.close()
    rmSync(db, { recursive: true, force: true })
  }
})

test('delete <prefix> removes exactly one memory by 8+ character id prefix', async () => {
  const db = tempDir()
  const service = makeService(db)
  try {
    await service.init()
    const deleteMe = '77777777-1111-4111-8111-000000000007'
    const keepMe = '88888888-1111-4111-8111-000000000008'
    await put(service, { id: deleteMe, text: 'Delete me by prefix' })
    await put(service, { id: keepMe, text: 'Keep me' })
    const res = await runMemoryProCommand('delete 77777777', { service })
    assert.equal(res.kind, 'success')
    assert.match(res.text, /Deleted memory/)
    const ids = (await fetchAllEntries(service.store)).map((entry) => entry.id)
    assert.deepEqual(ids, [keepMe])
  } finally {
    await service.close()
    rmSync(db, { recursive: true, force: true })
  }
})

test('upgrade --dry-run changes nothing; upgrade --no-llm fills smart metadata for legacy rows', async () => {
  const db = tempDir()
  const service = makeService(db)
  try {
    await service.init()
    await put(service, { id: ID(1), text: 'Legacy fact about the deployment target being staging.', metadata: '{}' })
    const before = await service.store.getById(ID(1), ['global'])
    assert.equal(before.metadata, '{}')

    const dry = await runMemoryProCommand('upgrade --dry-run', { service })
    assert.equal(dry.kind, 'success')
    assert.match(dry.text, /DRY RUN/)
    assert.match(dry.text, /legacy \(needs upgrade\): 1/)
    assert.equal((await service.store.getById(ID(1), ['global'])).metadata, '{}', 'dry-run changed metadata')

    const upgraded = await runMemoryProCommand('upgrade --no-llm', { service })
    assert.equal(upgraded.kind, 'success')
    assert.match(upgraded.text, /upgraded: 1/)
    const after = await service.store.getById(ID(1), ['global'])
    const meta = parseSmartMetadata(after.metadata, after)
    assert.ok(['profile', 'preferences', 'entities', 'events', 'cases', 'patterns'].includes(meta.memory_category))
    assert.ok(typeof meta.l0_abstract === 'string' && meta.l0_abstract.length > 0)
    assert.notEqual(after.metadata, '{}')

    const again = await runMemoryProCommand('upgrade --dry-run', { service })
    assert.match(again.text, /legacy \(needs upgrade\): 0/)
    const noop = await upgradeMemories(service, { dryRun: false, noLlm: true })
    assert.equal(noop.result, null)
  } finally {
    await service.close()
    rmSync(db, { recursive: true, force: true })
  }
})

test('reembed: refuses in place, dry-run writes nothing, --source-db → current dbPath preserves id/scope/timestamp; --skip-existing is idempotent', async () => {
  const dir = tempDir()
  const sourceDb = path.join(dir, 'old-db')
  const targetDb = path.join(dir, 'new-db')
  const source = makeService(sourceDb)
  try {
    await source.init()
    await put(source, { id: ID(1), text: 'Old global memory one', scope: 'global', timestamp: 1700000000000 })
    await put(source, { id: ID(2), text: 'Old project alpha memory', scope: 'project:alpha', timestamp: 1700000060000, category: 'decision' })
  } finally {
    await source.close()
  }

  const target = makeService(targetDb)
  try {
    await target.init()
    assert.equal((await fetchAllEntries(target.store)).length, 0)
    assert.equal(typeof target.embedder.embedBatchPassage, 'function')

    const noSource = await runMemoryProCommand('reembed', { service: target })
    assert.equal(noSource.kind, 'error')
    assert.match(noSource.text, /requires --source-db/)

    const missing = await runMemoryProCommand('reembed --source-db "C:\\no\\such\\db"', { service: target })
    assert.equal(missing.kind, 'error')
    assert.match(missing.text, /source database directory not found/)

    const inPlace = await runMemoryProCommand(`reembed --source-db "${targetDb}"`, { service: target })
    assert.equal(inPlace.kind, 'error')
    assert.match(inPlace.text, /refusing to re-embed in place/)

    const dry = await runMemoryProCommand(`reembed --source-db "${sourceDb}" --dry-run`, { service: target })
    assert.equal(dry.kind, 'success')
    assert.match(dry.text, /DRY RUN/)
    assert.match(dry.text, /\(2 rows\)/)
    assert.equal((await fetchAllEntries(target.store)).length, 0, 'dry-run writes nothing')

    const real = await runMemoryProCommand(`reembed --source-db "${sourceDb}"`, { service: target })
    assert.equal(real.kind, 'success')
    assert.match(real.text, /imported: 2\s+skipped: 0\s+failed: 0/)
    const stored = await fetchAllEntries(target.store)
    assert.equal(stored.length, 2)
    const byId = new Map(stored.map((entry) => [entry.id, entry]))
    assert.equal(byId.get(ID(1)).timestamp, 1700000000000)
    assert.equal(byId.get(ID(1)).scope, 'global')
    assert.equal(byId.get(ID(2)).scope, 'project:alpha')
    assert.equal(byId.get(ID(2)).category, 'decision')
    assert.equal(byId.get(ID(2)).timestamp, 1700000060000)

    const rerun = await runMemoryProCommand(`reembed --source-db "${sourceDb}" --skip-existing`, { service: target })
    assert.equal(rerun.kind, 'success')
    assert.match(rerun.text, /imported: 0\s+skipped: 2/)
    assert.equal((await fetchAllEntries(target.store)).length, 2)

    // limit caps how many source rows are read.
    const dir2 = tempDir()
    const target2 = makeService(path.join(dir2, 'limit-target'))
    try {
      await target2.init()
      const limited = await reembedMemories(target2, { sourceDb, limit: 1 })
      assert.equal(limited.sourceCount, 1)
      assert.equal(limited.imported, 1)
    } finally {
      await target2.close()
      rmSync(dir2, { recursive: true, force: true })
    }
  } finally {
    await target.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('list / search / stats / help command views work and usage errors are returned as kind:error', async () => {
  const db = tempDir()
  const service = makeService(db)
  try {
    await service.init()
    await put(service, { id: ID(1), text: 'Global memory about blue-green deployment', scope: 'global', timestamp: 1700000000000 })
    await put(service, { id: ID(2), text: 'Project alpha blue-green deployment note', scope: 'project:alpha', timestamp: 1700000001000 })

    const help = await runMemoryProCommand('help', { service })
    assert.equal(help.kind, 'success')
    assert.match(help.text, /Usage: \/memory-pro/)

    const list = await runMemoryProCommand('list', { service })
    assert.equal(list.kind, 'success')
    assert.match(list.text, /1 memories/)
    assert.match(list.text, /Global memory/)

    const listAlpha = await runMemoryProCommand('list --scope project:alpha', { service })
    assert.match(listAlpha.text, /Project alpha blue-green/)

    const search = await runMemoryProCommand('search blue-green deployment', { service })
    assert.equal(search.kind, 'success')
    assert.match(search.text, /Global memory about blue-green/)
    assert.match(search.text, /diagnostics:/)

    const stats = await runMemoryProCommand('stats', { service })
    assert.equal(stats.kind, 'success')
    assert.match(stats.text, /live: 1/)
    assert.match(stats.text, /tierMaintenance: true/)

    const empty = await runMemoryProCommand('search', { service })
    assert.equal(empty.kind, 'error')
    assert.match(empty.text, /requires a query/)

    const unknown = await runMemoryProCommand('frobnicate', { service })
    assert.equal(unknown.kind, 'error')
    assert.match(unknown.text, /unknown subcommand "frobnicate"/)

    const badFlag = await runMemoryProCommand('list --bogus', { service })
    assert.equal(badFlag.kind, 'error')
    assert.match(badFlag.text, /unknown option --bogus/)
  } finally {
    await service.close()
    rmSync(db, { recursive: true, force: true })
  }
})
