import type { DshLogger } from '../types/dsh-host.js'
import type { MemoryService } from './service.js'
/**
 * P1 operations behind the `/memory-pro` command: export, import,
 * delete, delete-bulk, upgrade, reembed, plus the CLI views of
 * list / search / stats.
 *
 * Data layer reuses upstream MemoryStore methods (list / importEntry /
 * delete / hasId) and vendored helpers (MemoryUpgrader, loadLanceDB);
 * no second storage format is introduced.
 */

import { randomUUID } from 'node:crypto'
import { readFile, writeFile, realpath, mkdir } from 'node:fs/promises'
import path from 'node:path'

import { createMemoryUpgrader } from '../../vendor/upstream/memory-upgrader.js'
import { loadLanceDB } from '../../vendor/upstream/store.js'

import { resolveDbPath } from './config.js'
import { tokenize, parseTokens, flagValue, flagBool, intOption, UsageError } from './args.js'

const MAX_TEXT = 12000
const PAGE_SIZE = 500
const LEGACY_CATEGORIES = new Set(['preference', 'fact', 'decision', 'entity', 'other'])

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function clip(text: unknown, max = MAX_TEXT): string {
  const value = String(text ?? '')
  return value.length > max ? `${value.slice(0, max)}鈥n(truncated ${value.length - max} chars)` : value
}

function countBy(rows: any[], field: string): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const row of rows) {
    const key = row?.[field] === undefined || row?.[field] === null ? '(none)' : String(row[field])
    counts[key] = (counts[key] || 0) + 1
  }
  return counts
}

export function helpText() {
  return [
    'Usage: /memory-pro <command> [options]',
    '',
    'Commands:',
    '  list [--scope s] [--category c] [--limit n]',
    '  search <query> [--scope s] [--category c] [--limit n]',
    '  stats [--scope s]',
    '  export [--scope s] [--category c] [--format json|jsonl] [--output file] [--limit n]',
    '      Default exports every scope and every row; --scope restricts to one scope.',
    '  import <file> [--scope s] [--dry-run]',
    '      Reads JSON ({memories:[...]} or array) or JSONL; preserves id/scope/timestamp.',
    '  delete <id|prefix> [--scope s]',
    '  delete-bulk [--scope s] [--before YYYY-MM-DD] [--category c] [--limit n] [--apply]',
    '      Dry-run by default; destructive execution requires --before and/or --category plus --apply.',
    '  upgrade [--scope s] [--dry-run] [--no-llm] [--limit n] [--batch-size n]',
    '  reembed --source-db <old-db-path> [--dry-run] [--skip-existing] [--limit n] [--batch-size n]',
    '      Target is the currently configured dbPath and must differ from source.',
    '  corpus sync [--force] | corpus read <path> [--from n] [--lines n] | corpus status',
    '      P3-1 canonical corpus: index workspace MEMORY.md / memory/**.md (enabled via canonicalCorpus).',
    '  reflect [--scope s]',
    '      P3-3 distill the current session into reflection memories (enabled via memoryReflection).',
    '  dream [--scope s] [--all]',
    '      P3-4 run one dreaming sweep: light dedupe, deep promote, REM pattern reflection.',
    '',
    'All mutating output is dry-run first where a dry-run flag exists.',
  ].join('\n')
}

// ---------------------------------------------------------------------------
// Export / import
// ---------------------------------------------------------------------------

/** Page through every matching row (all scopes when scopeFilter is undefined). */
export async function fetchAllEntries(store: any, { scopeFilter, category, limit }: { scopeFilter?: string[]; category?: string; limit?: number } = {}): Promise<any[]> {
  const rows: any[] = []
  const max = typeof limit === 'number' && Number.isFinite(limit) && limit > 0 ? Math.trunc(limit) : Infinity
  let offset = 0
  while (rows.length < max) {
    const want = Math.min(PAGE_SIZE, max - rows.length)
    const page = await store.list(scopeFilter, category, want, offset, { excludeInactive: false })
    if (!Array.isArray(page) || page.length === 0) break
    rows.push(...page)
    offset += page.length
    if (page.length < want) break
  }
  return rows
}

function toExportEntry(entry: any) {
  return {
    id: entry.id,
    text: entry.text,
    category: entry.category,
    scope: entry.scope,
    importance: entry.importance,
    timestamp: entry.timestamp,
    metadata: entry.metadata ?? '{}',
  }
}

/**
 * @returns {Promise<{ text: string, format: string, count: number, data: any, memories: any[], scopeCounts: Record<string, number> }>}
 */
export async function exportMemories(service: MemoryService, { scope, category, format = 'json', limit }: { scope?: string; category?: string; format?: string; limit?: number } = {}) {
  await service.init()
  if (format !== 'json' && format !== 'jsonl') throw new UsageError('--format must be json or jsonl')
  const scopeFilter = scope ? [service.resolveScope(scope)] : undefined
  const raw = await fetchAllEntries(service.store, { scopeFilter, category, limit })
  const memories = raw.map(toExportEntry)
  const data = {
    version: '1.0',
    exporter: 'dsh-memory-lancedb-pro',
    exportedAt: new Date().toISOString(),
    count: memories.length,
    filters: { scope: scope ?? null, category: category ?? null },
    memories,
  }
  const text =
    format === 'jsonl'
      ? memories.map((memory) => JSON.stringify(memory)).join('\n') + (memories.length > 0 ? '\n' : '')
      : JSON.stringify(data, null, 2)
  return { text, format, count: memories.length, data, memories, scopeCounts: countBy(memories, 'scope') }
}

/** Parse an export JSON document, a bare JSON array, or JSONL. */
export function parseImportText(input: unknown): { format: string; memories: any[] } {
  const trimmed = String(input ?? '').trim()
  if (trimmed === '') throw new UsageError('import file is empty')
  let parsed
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    parsed = undefined
  }
  if (parsed !== undefined) {
    if (Array.isArray(parsed)) return { format: 'json-array', memories: parsed }
    if (parsed && typeof parsed === 'object' && Array.isArray(parsed.memories)) {
      return { format: 'json', memories: parsed.memories }
    }
    throw new UsageError('import JSON must be an array or an object with a "memories" array')
  }
  const lines = trimmed.split(/\r?\n/).filter((line) => line.trim() !== '')
  const memories = []
  for (let index = 0; index < lines.length; index += 1) {
    try {
      memories.push(JSON.parse(lines[index]))
    } catch {
      throw new UsageError(`invalid JSONL at line ${index + 1}`)
    }
  }
  return { format: 'jsonl', memories }
}

export function validateImportEntry(raw: any, index: number, { defaultScope, overrideScope }: { defaultScope: string; overrideScope?: string }) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: 'entry is not an object' }
  const text = typeof raw.text === 'string' ? raw.text.trim() : ''
  if (text === '') return { error: 'text is required' }
  const rawScope = typeof raw.scope === 'string' ? raw.scope.trim() : ''
  const scope = overrideScope || rawScope || defaultScope
  if (!scope) return { error: 'scope is required' }
  const category = LEGACY_CATEGORIES.has(raw.category) ? raw.category : 'other'
  const numericImportance = Number(raw.importance)
  const importance = Number.isFinite(numericImportance) ? numericImportance : 0.7
  const numericTimestamp = Number(raw.timestamp)
  const timestamp = Number.isFinite(numericTimestamp) ? numericTimestamp : Date.now()
  let metadata
  if (typeof raw.metadata === 'string') metadata = raw.metadata
  else if (raw.metadata && typeof raw.metadata === 'object') metadata = JSON.stringify(raw.metadata)
  else metadata = '{}'
  const id = typeof raw.id === 'string' && raw.id.trim() !== '' ? raw.id.trim() : undefined
  return { entry: { id, text, scope, category, importance, timestamp, metadata } }
}

/**
 * Import memories from JSON/JSONL text. Existing ids are skipped; entries
 * without an id get a fresh UUID. Text is re-embedded with the current
 * embedder; id/scope/timestamp/metadata are preserved.
 */
export async function importMemoriesFromText(service: MemoryService, { text, scope, dryRun = false, agentId }: { text?: string; scope?: string; dryRun?: boolean; agentId?: string } = {}) {
  await service.init()
  const { format, memories } = parseImportText(text)
  const overrideScope = scope ? service.resolveScope(scope, agentId) : undefined
  const defaultScope = service.settings.scope
  const valid: any[] = []
  const errors: string[] = []
  memories.forEach((raw, index) => {
    const result = validateImportEntry(raw, index, { defaultScope, overrideScope })
    if (result.error) errors.push(`#${index + 1}: ${result.error}`)
    else valid.push(result.entry)
  })

  if (dryRun) {
    let wouldSkip = 0
    for (const entry of valid) {
      if (entry.id && (await service.store.hasId(entry.id))) wouldSkip += 1
    }
    return {
      dryRun: true,
      format,
      total: memories.length,
      valid: valid.length,
      invalid: errors.length,
      errors: errors.slice(0, 20),
      wouldImport: valid.length - wouldSkip,
      wouldSkip,
    }
  }

  let imported = 0
  let skipped = 0
  let failed = 0
  const failures = []
  for (const entry of valid) {
    try {
      if (entry.id && (await service.store.hasId(entry.id))) {
        skipped += 1
        continue
      }
      const vector = await service.embedder.embedPassage(entry.text)
      await service.store.importEntry({
        id: entry.id ?? randomUUID(),
        text: entry.text,
        vector,
        category: entry.category,
        scope: entry.scope,
        importance: entry.importance,
        timestamp: entry.timestamp,
        metadata: entry.metadata,
      })
      imported += 1
    } catch (error) {
      failed += 1
      failures.push(`${entry.id ?? '(new)'}: ${errorMessage(error)}`)
    }
  }
  return {
    dryRun: false,
    format,
    total: memories.length,
    imported,
    skipped,
    failed,
    invalid: errors.length,
    errors: errors.slice(0, 20),
    failures: failures.slice(0, 20),
  }
}

// ---------------------------------------------------------------------------
// Delete
// ---------------------------------------------------------------------------

export async function deleteOne(service: MemoryService, { id, scope, agentId }: { id?: string; scope?: string; agentId?: string } = {}) {
  const value = String(id ?? '').trim()
  if (value === '') throw new UsageError('delete requires a memory id or 8+ character prefix')
  return service.forgetMemory({ id: value, scope, agentId })
}

export function parseBefore(value: unknown): number {
  const raw = String(value ?? '').trim()
  if (raw === '') throw new UsageError('--before must be a date such as 2026-01-31')
  if (/^\d+$/.test(raw)) {
    const numeric = Number(raw)
    if (Number.isFinite(numeric)) return numeric
  }
  const parsed = Date.parse(raw)
  if (!Number.isFinite(parsed)) throw new UsageError(`--before is not a valid date: ${raw}`)
  return parsed
}

/**
 * Bulk delete with hard safety rails: needs --before and/or --category as a
 * narrowing filter, is dry-run unless --apply is supplied, and stays inside
 * one resolved scope (default or allowed).
 */
export async function deleteBulk(service: MemoryService, { scope, agentId, before, category, apply = false, limit }: { scope?: string; agentId?: string; before?: string | number; category?: string; apply?: boolean; limit?: number } = {}) {
  await service.init()
  if (!before && !category) {
    throw new UsageError('delete-bulk needs a narrowing filter: --before and/or --category')
  }
  const targetScope = service.resolveScope(scope, agentId)
  const beforeMs = before ? parseBefore(before) : undefined
  const entries = await fetchAllEntries(service.store, {
    scopeFilter: [targetScope],
    category: typeof category === 'string' && category.trim() !== '' ? category.trim() : undefined,
  })
  const matching = beforeMs === undefined ? entries : entries.filter((entry) => Number(entry.timestamp) < beforeMs)
  const capped = typeof limit === 'number' && Number.isFinite(limit) && limit > 0 ? matching.slice(0, limit) : matching

  if (!apply) {
    return {
      dryRun: true,
      scope: targetScope,
      before: before ?? null,
      beforeMs: beforeMs ?? null,
      category: category ?? null,
      count: capped.length,
      totalMatching: matching.length,
      sample: capped.slice(0, 10).map((entry) => ({
        id: entry.id,
        timestamp: entry.timestamp,
        text: String(entry.text ?? '').slice(0, 80),
      })),
    }
  }

  let deleted = 0
  const failures = []
  for (const entry of capped) {
    try {
      const ok = await service.store.delete(entry.id, [targetScope])
      if (ok) deleted += 1
    } catch (error) {
      failures.push(`${String(entry.id).slice(0, 8)}: ${errorMessage(error)}`)
    }
  }
  return {
    dryRun: false,
    scope: targetScope,
    before: before ?? null,
    beforeMs: beforeMs ?? null,
    category: category ?? null,
    count: capped.length,
    deleted,
    failures: failures.slice(0, 20),
  }
}

// ---------------------------------------------------------------------------
// Upgrade (legacy metadata -> smart metadata)
// ---------------------------------------------------------------------------

export async function upgradeMemories(service: MemoryService, { scope, dryRun = false, noLlm = false, limit, batchSize = 10 }: { scope?: string; dryRun?: boolean; noLlm?: boolean; limit?: number; batchSize?: number } = {}) {
  await service.init()
  const scopeFilter = scope ? [service.resolveScope(scope)] : undefined
  const upgrader = createMemoryUpgrader(service.store, noLlm ? null : service.llmClient || null, {
    log: (message: string) => service.log.debug?.(`[memory-lancedb-pro] upgrader: ${message}`),
  })
  const counts = await upgrader.countLegacy(scopeFilter)
  if (dryRun || counts.legacy === 0) return { dryRun, counts, result: null }
  const result = await upgrader.upgrade({ dryRun: false, batchSize, noLlm, limit, scopeFilter })
  return { dryRun: false, counts, result }
}

// ---------------------------------------------------------------------------
// Reembed (source db -> current dbPath, which must be a different directory)
// ---------------------------------------------------------------------------

function normalizedPathForCompare(value: string): string {
  const resolved = path.resolve(value)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

export async function reembedMemories(service: MemoryService, { sourceDb, dryRun = false, skipExisting = false, batchSize = 32, limit }: { sourceDb?: string; dryRun?: boolean; skipExisting?: boolean; batchSize?: number; limit?: number } = {}): Promise<Record<string, any>> {
  await service.init()
  if (typeof sourceDb !== 'string' || sourceDb.trim() === '') {
    throw new UsageError('reembed requires --source-db <path> pointing at the old database directory')
  }
  const source = resolveDbPath(sourceDb)
  let sourceReal
  try {
    sourceReal = await realpath(source)
  } catch {
    throw new UsageError(`source database directory not found: ${source}`)
  }
  let targetReal = resolveDbPath(service.dbPath)
  try {
    targetReal = await realpath(targetReal)
  } catch {
    /* target may not exist yet on a fresh path; path.resolve is enough */
  }
  if (normalizedPathForCompare(sourceReal) === normalizedPathForCompare(targetReal)) {
    throw new UsageError(
      'refusing to re-embed in place: --source-db resolves to the current dbPath. Point dbPath at a new empty directory first (in-place re-embed duplicates rows).',
    )
  }

  const lancedb = await loadLanceDB()
  const db = await lancedb.connect(sourceReal)
  let rows
  try {
    const table = await db.openTable('memories')
    let query = table.query().select(['id', 'text', 'category', 'scope', 'importance', 'timestamp', 'metadata'])
    if (typeof limit === 'number' && Number.isFinite(limit) && limit > 0) query = query.limit(Math.trunc(limit))
    rows = (await query.toArray())
      .filter((row: any) => row && typeof row.text === 'string' && row.text.trim().length > 0)
      .filter((row: any) => row.id && row.id !== '__schema__')
  } finally {
    try {
      if (typeof db.close === 'function') await db.close()
    } catch {
      /* connection close is best-effort */
    }
  }

  const summary = {
    dryRun,
    source: sourceReal,
    target: targetReal,
    sourceCount: rows.length,
    batchSize,
  }
  if (rows.length === 0) return { ...summary, imported: 0, skipped: 0, failed: 0, scopeless: 0, failures: [] }
  if (dryRun) {
    return {
      ...summary,
      imported: 0,
      skipped: 0,
      failed: 0,
      scopeless: 0,
      sample: { id: String(rows[0].id).slice(0, 8), text: String(rows[0].text).slice(0, 80) },
    }
  }

  const embedBatch = async (texts: string[]) => {
    if (typeof service.embedder.embedBatchPassage === 'function') return service.embedder.embedBatchPassage(texts)
    if (typeof service.embedder.embedBatch === 'function') return service.embedder.embedBatch(texts)
    return Promise.all(texts.map((text: string) => service.embedder.embedPassage(text)))
  }

  let imported = 0
  let skipped = 0
  let failed = 0
  let scopeless = 0
  const failures = []
  for (let offset = 0; offset < rows.length; offset += batchSize) {
    const batch: any[] = rows.slice(offset, offset + batchSize)
    const texts = batch.map((row: any) => String(row.text))
    let vectors
    try {
      vectors = await embedBatch(texts)
    } catch (error) {
      vectors = []
      failures.push(`batch@${offset}: ${errorMessage(error)}`)
    }
    for (let index = 0; index < batch.length; index += 1) {
      const row = batch[index]
      const id = String(row.id)
      const rowScope = typeof row.scope === 'string' ? row.scope.trim() : ''
      if (rowScope === '') {
        scopeless += 1
        continue
      }
      if (skipExisting && (await service.store.hasId(id))) {
        skipped += 1
        continue
      }
      const vector = vectors[index]
      if (!Array.isArray(vector) || vector.length === 0) {
        failed += 1
        if (failures.length < 20) failures.push(`${id.slice(0, 8)}: no embedding vector`)
        continue
      }
      try {
        await service.store.importEntry({
          id,
          text: String(row.text),
          vector,
          category: LEGACY_CATEGORIES.has(row.category) ? row.category : 'other',
          scope: rowScope,
          importance: row.importance != null ? Number(row.importance) : 0.7,
          timestamp: row.timestamp != null ? Number(row.timestamp) : Date.now(),
          metadata: typeof row.metadata === 'string' ? row.metadata : '{}',
        })
        imported += 1
      } catch (error) {
        failed += 1
        if (failures.length < 20) failures.push(`${id.slice(0, 8)}: ${errorMessage(error)}`)
      }
    }
  }
  return { ...summary, imported, skipped, failed, scopeless, failures }
}

// ---------------------------------------------------------------------------
// Command dispatch + formatting
// ---------------------------------------------------------------------------

function formatMemoryLine(item: any): string {
  const id = typeof item.id === 'string' ? item.id.slice(0, 8) : '?'
  const meta = [item.category, item.scope, item.tier || null].filter(Boolean).join(' / ')
  const time = Number(item.timestamp) ? new Date(Number(item.timestamp)).toISOString().slice(0, 10) : ''
  return `- [${id}] (${meta})${time ? ` ${time}` : ''} ${String(item.text ?? '').replace(/\s+/g, ' ').slice(0, 200)}`
}

function formatMemoryList(items: any[]): string {
  if (!items.length) return '(no memories)'
  return items.map(formatMemoryLine).join('\n')
}

async function runSubcommand(tokens: string[], { service, agentId, getMessages }: { service: MemoryService; agentId?: string; getMessages?: () => any[] }): Promise<string> {
  const sub = tokens[0]
  if (sub === undefined || sub === 'help' || sub === '--help' || sub === '-h') return helpText()

  if (sub === 'list') {
    const { flags } = parseTokens(tokens.slice(1), { value: ['scope', 'category', 'limit'] })
    const limit = intOption(flags, 'limit', { max: 20, fallback: 20 })
    const items = await service.listMemories({
      scope: flagValue(flags, 'scope'),
      category: flagValue(flags, 'category'),
      limit,
      agentId,
    })
    return `${items.length} memories:\n${formatMemoryList(items)}`
  }

  if (sub === 'search') {
    const { positionals, flags } = parseTokens(tokens.slice(1), { value: ['scope', 'category', 'limit'] })
    const query = positionals.join(' ').trim()
    if (query === '') throw new UsageError('search requires a query: /memory-pro search <query>')
    const limit = intOption(flags, 'limit', { max: 20, fallback: 5 })
    const items = await service.recall(query, {
      limit,
      category: flagValue(flags, 'category'),
      scope: flagValue(flags, 'scope'),
      agentId,
      source: 'manual',
    })
    const diag = service.lastRecallDiagnostics
    return [
      `${items.length} results for ${JSON.stringify(query)}:`,
      formatMemoryList(items),
      diag ? `diagnostics: ${diag.finalResultCount ?? '?'} final, vector=${diag.vectorResultCount ?? '?'}, bm25=${diag.bm25ResultCount ?? '?'}, rerank=${diag.rerankMode ?? 'none'}, ${diag.elapsedMs}ms` : '',
    ].filter(Boolean).join('\n')
  }

  if (sub === 'stats') {
    const { flags } = parseTokens(tokens.slice(1), { value: ['scope'] })
    const stats = await service.stats({ scope: flagValue(flags, 'scope'), agentId })
    return [
      `scope: ${stats.scope}`,
      `total: ${stats.totalCount}  live: ${stats.liveCount}`,
      `scopes: ${JSON.stringify(stats.scopeCounts)}`,
      `categories: ${JSON.stringify(stats.categoryCounts)}`,
      `dbPath: ${stats.dbPath}  dim: ${stats.vectorDim}  embedding: ${stats.embedding}(${stats.embeddingModel})`,
      `fts: ${stats.fts?.available ? 'available' : 'unavailable'}  smartExtraction: ${stats.smartExtraction}`,
      `tierMaintenance: ${stats.tierMaintenance}  tierOnAutoRecall: ${stats.tierMaintenanceOnAutoRecall}`,
      `retrieval: ${JSON.stringify(stats.retrieval)}`,
    ].join('\n')
  }

  if (sub === 'export') {
    const { flags } = parseTokens(tokens.slice(1), {
      value: ['scope', 'category', 'format', 'output', 'limit'],
    })
    const format = flagValue(flags, 'format') ?? 'json'
    const limit = intOption(flags, 'limit', { max: 1000000, fallback: undefined })
    const result = await exportMemories(service, {
      scope: flagValue(flags, 'scope'),
      category: flagValue(flags, 'category'),
      format,
      limit,
    })
    const output = flagValue(flags, 'output')
    if (output) {
      const target = resolveDbPath(output)
      await mkdir(path.dirname(target), { recursive: true })
      await writeFile(target, result.text, 'utf8')
      return `Exported ${result.count} memories (${result.format}) to ${target}\nscopes: ${JSON.stringify(result.scopeCounts)}`
    }
    if (result.count === 0) return 'Exported 0 memories.'
    return clip(`Exported ${result.count} memories (${result.format}).\nscopes: ${JSON.stringify(result.scopeCounts)}\n\n${result.text}`)
  }

  if (sub === 'import') {
    const { positionals, flags } = parseTokens(tokens.slice(1), {
      boolean: ['dry-run'],
      value: ['scope', 'file'],
    })
    const fileArg = positionals[0] ?? flagValue(flags, 'file')
    if (!fileArg) throw new UsageError('import requires a file: /memory-pro import <file> [--dry-run]')
    const filePath = resolveDbPath(fileArg)
    let text
    try {
      text = await readFile(filePath, 'utf8')
    } catch (error) {
      throw new UsageError(`cannot read import file ${filePath}: ${errorMessage(error)}`)
    }
    const result = await importMemoriesFromText(service, {
      text,
      scope: flagValue(flags, 'scope'),
      dryRun: flagBool(flags, 'dry-run'),
      agentId,
    })
    const lines: string[] = []
    if (result.dryRun) {
      lines.push('DRY RUN 鈥?nothing was written.')
      lines.push(`file: ${filePath} (${result.format})`)
      lines.push(`entries: ${result.total}  valid: ${result.valid}  invalid: ${result.invalid}`)
      lines.push(`would import: ${result.wouldImport}  would skip (existing id): ${result.wouldSkip}`)
    } else {
      lines.push(`imported: ${result.imported}  skipped: ${result.skipped}  failed: ${result.failed}  invalid: ${result.invalid}`)
    }
    if (result.errors?.length) lines.push('invalid entries:', ...result.errors.map((line: string) => `  ${line}`))
    if (result.failures?.length) lines.push('failures:', ...result.failures.map((line: string) => `  ${line}`))
    return lines.join('\n')
  }

  if (sub === 'delete') {
    const { positionals, flags } = parseTokens(tokens.slice(1), { value: ['scope'] })
    const id = positionals[0]
    if (!id) throw new UsageError('delete requires an id or 8+ character prefix')
    const result = await deleteOne(service, { id, scope: flagValue(flags, 'scope'), agentId })
    return result.deleted ? `Deleted memory ${result.id}` : `Memory ${result.id} was not deleted`
  }

  if (sub === 'delete-bulk') {
    const { flags } = parseTokens(tokens.slice(1), {
      boolean: ['apply'],
      value: ['scope', 'before', 'category', 'limit'],
    })
    const limit = intOption(flags, 'limit', { max: 1000000, fallback: undefined })
    const result = await deleteBulk(service, {
      scope: flagValue(flags, 'scope'),
      before: flagValue(flags, 'before'),
      category: flagValue(flags, 'category'),
      apply: flagBool(flags, 'apply'),
      limit,
      agentId,
    })
    const filters = `scope=${result.scope} before=${result.before ?? '(any)'} category=${result.category ?? '(any)'}`
    if (result.dryRun) {
      const lines = [
        'DRY RUN 鈥?nothing was deleted. Re-run with --apply to execute.',
        `filters: ${filters}`,
        `matching: ${result.count} (of ${result.totalMatching})`,
      ]
      if (result.sample?.length) lines.push(...result.sample.map((entry) => `  - [${entry.id.slice(0, 8)}] ${new Date(entry.timestamp).toISOString().slice(0, 10)} ${entry.text}`))
      return lines.join('\n')
    }
    const lines = [`filters: ${filters}`, `deleted: ${result.deleted} of ${result.count}`]
    if (result.failures?.length) lines.push('failures:', ...result.failures.map((line: string) => `  ${line}`))
    return lines.join('\n')
  }

  if (sub === 'upgrade') {
    const { flags } = parseTokens(tokens.slice(1), {
      boolean: ['dry-run', 'no-llm'],
      value: ['scope', 'limit', 'batch-size'],
    })
    const limit = intOption(flags, 'limit', { max: 1000000, fallback: undefined })
    const batchSize = intOption(flags, 'batch-size', { max: 200, fallback: 10 })
    const result = await upgradeMemories(service, {
      scope: flagValue(flags, 'scope'),
      dryRun: flagBool(flags, 'dry-run'),
      noLlm: flagBool(flags, 'no-llm'),
      limit,
      batchSize,
    })
    const lines = [
      `total: ${result.counts.total}  legacy (needs upgrade): ${result.counts.legacy}`,
      `legacy by category: ${JSON.stringify(result.counts.byCategory)}`,
    ]
    if (result.dryRun) {
      lines.unshift('DRY RUN 鈥?nothing was modified.')
    } else if (result.result) {
      lines.push(`upgraded: ${result.result.upgraded}  skipped: ${result.result.skipped}  errors: ${result.result.errors.length}`)
      if (result.result.errors.length) lines.push(...result.result.errors.slice(0, 10).map((line: string) => `  ${line}`))
    } else {
      lines.push('All memories are already in the new format. No upgrade needed.')
    }
    return lines.join('\n')
  }

  if (sub === 'reembed') {
    const { flags } = parseTokens(tokens.slice(1), {
      boolean: ['dry-run', 'skip-existing'],
      value: ['source-db', 'limit', 'batch-size'],
    })
    const limit = intOption(flags, 'limit', { max: 1000000, fallback: undefined })
    const batchSize = intOption(flags, 'batch-size', { max: 256, fallback: 32 })
    const result = await reembedMemories(service, {
      sourceDb: flagValue(flags, 'source-db'),
      dryRun: flagBool(flags, 'dry-run'),
      skipExisting: flagBool(flags, 'skip-existing'),
      limit,
      batchSize,
    })
    const lines = [
      `source: ${result.source} (${result.sourceCount} rows)`,
      `target: ${result.target}`,
    ]
    if (result.dryRun) {
      lines.unshift('DRY RUN 鈥?nothing was written.')
      if (result.sample) lines.push(`first row: [${result.sample.id}] ${result.sample.text}`)
    } else {
      lines.push(`imported: ${result.imported}  skipped: ${result.skipped}  failed: ${result.failed}  scope-less: ${result.scopeless}`)
      if (result.failures?.length) lines.push(...result.failures.slice(0, 10).map((line: string) => `  ${line}`))
    }
    return lines.join('\n')
  }

  if (sub === 'corpus') {
    await service.init()
    if (!service.corpus) throw new UsageError('canonical corpus is not enabled; set canonicalCorpus.enabled: true in the plugin config')
    const action = tokens[1] ?? 'status'
    if (action === 'status') {
      return JSON.stringify(service.corpus.status(), null, 2)
    }
    const { positionals, flags } = parseTokens(tokens.slice(2), {
      boolean: ['force'],
      value: ['from', 'lines', 'workspace'],
    })
    if (action === 'sync') {
      const result = await service.corpus.sync({ force: flagBool(flags, 'force'), reason: 'command' })
      return [
        `documents: ${result.documents}  chunks: ${result.chunks}`,
        `indexed: ${result.indexed}  unchanged: ${result.unchanged}  skipped: ${result.skipped}  staleDeleted: ${result.staleDeleted}`,
        `errors: ${result.errors?.length ?? 0}`,
        ...(result.errors?.slice(0, 10) ?? []),
      ].join('\n')
    }
    if (action === 'read') {
      const rel = positionals[0]
      if (!rel) throw new UsageError('corpus read requires a workspace-relative path')
      const from = intOption(flags, 'from', { max: 10000000, fallback: undefined })
      const lines = intOption(flags, 'lines', { max: 1000, fallback: undefined })
      const result = await service.corpus.readFile(rel, {
        from,
        lines,
        workspaceDir: flagValue(flags, 'workspace'),
      })
      if (!result) return `not found: ${rel}`
      return `${result.path}${result.from ? ` (from line ${result.from}${result.lines ? `, ${result.lines} lines` : ''})` : ''}\n${clip(result.text)}`
    }
    throw new UsageError(`unknown corpus action "${action}". Use sync | read <path> | status`)
  }

  if (sub === 'reflect') {
    const { flags } = parseTokens(tokens.slice(1), { value: ['scope'] })
    if (service.settings.memoryReflection?.enabled !== true) {
      throw new UsageError('memoryReflection is not enabled; set memoryReflection.enabled: true in the plugin config')
    }
    const messages = typeof getMessages === 'function' ? getMessages() : []
    const result = await service.reflect({
      agentId,
      sessionId: agentId,
      messages,
      scope: flagValue(flags, 'scope'),
    })
    if (result.status !== 'stored' && result.status !== 'deduped') {
      return `reflection: ${result.status}${result.error ? ` (${result.error})` : ''}`
    }
    return [
      `reflection: ${result.status}`,
      `eventId: ${result.eventId}`,
      `storedKinds: ${(result.storedKinds || []).join(', ') || '(none)'}`,
      `invariants: ${result.slices?.invariants?.length ?? 0}  derived: ${result.slices?.derived?.length ?? 0}`,
    ].join('\n')
  }

  if (sub === 'dream') {
    const { flags } = parseTokens(tokens.slice(1), { boolean: ['all'], value: ['scope'] })
    if (!service.settings.dreaming?.enabled) {
      throw new UsageError('dreaming is not enabled; set dreaming.enabled: true in the plugin config')
    }
    const scopes = flagBool(flags, 'all')
      ? undefined
      : flagValue(flags, 'scope')
        ? [flagValue(flags, 'scope')]
        : undefined
    const result = await service.dream(scopes?.filter((s): s is string => typeof s === 'string'))
    if (result.status !== 'done') return `dreaming: ${result.status}${result.error ? ` (${result.error})` : ''}`
    const lines = [`dreaming sweep scopes: ${result.scopes.join(', ') || '(none)'}`]
    for (const phase of ['light', 'deep', 'rem']) {
      const p = result.phases[phase]
      lines.push(`${phase}: scanned=${p.scanned} changed=${p.changed}${p.created ? ` created=${p.created}` : ''}${p.archived ? ` archived=${p.archived}` : ''}${p.promoted ? ` promoted=${p.promoted}` : ''}`)
    }
    if (result.errors?.length) lines.push(`errors: ${result.errors.length}`, ...result.errors.slice(0, 5).map((e: any) => `  ${e.scope}/${e.phase}: ${e.message}`))
    return lines.join('\n')
  }

  throw new UsageError(`unknown subcommand "${sub}". Run /memory-pro help`)
}

/**
 * Execute `/memory-pro <subcommand> ...`.
 * @returns {Promise<{kind:'success'|'error', text:string}>}
 */
export async function runMemoryProCommand(rawInput: unknown, { service, agentId, log, getMessages }: { service: MemoryService; agentId?: string; signal?: AbortSignal; log?: DshLogger; getMessages?: () => any[] }): Promise<{ kind: string; text: string }> {
  const tokens = tokenize(rawInput)
  try {
    const text = await runSubcommand(tokens, { service, agentId, getMessages })
    return { kind: 'success', text: clip(text) }
  } catch (error) {
    const message = errorMessage(error)
    if (!(error instanceof UsageError)) {
      log?.warn?.(`[memory-lancedb-pro] /memory-pro ${tokens[0] ?? ''} failed: ${message}`)
    }
    return { kind: 'error', text: error instanceof UsageError ? message : `memory-pro failed: ${message}` }
  }
}
