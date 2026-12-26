import type { DshContext, DshLogger } from '../types/dsh-host.js'
import type { ResolvedSettings } from './config.js'
/**
 * MemoryService — the DSH-side wiring around upstream memory-lancedb-pro core.
 *
 * Responsibilities:
 *   - resolve embedding provider (OpenAI-compatible or built-in lexical hash)
 *   - construct MemoryStore / MemoryRetriever / SmartExtractor / decay engine
 *   - recall (including access-frequency metadata updates for lifecycle decay)
 *   - manual store / update / forget / list / stats
 *   - auto-capture turn pipeline with LLM extraction and regex fallback
 *
 * The OpenClaw host layer (hooks, CLI, reflection, dreaming, canonical corpus,
 * session memory, markdown mirror, Redis locking) is intentionally not ported.
 */

import path from 'node:path'
import { mkdir, appendFile } from 'node:fs/promises'
import { createRequire } from 'node:module'

import { MemoryStore } from '../../vendor/upstream/store.js'
import { createEmbedder, getEffectiveVectorDimensions } from '../../vendor/upstream/embedder.js'
import { createRetriever, normalizeRetrievalConfig } from '../../vendor/upstream/retriever.js'
import { SmartExtractor } from '../../vendor/upstream/smart-extractor.js'
import { createLlmClient } from '../../vendor/upstream/llm-client.js'
import { createDecayEngine, DEFAULT_DECAY_CONFIG } from '../../vendor/upstream/decay-engine.js'
import { createTierManager, DEFAULT_TIER_CONFIG } from '../../vendor/upstream/tier-manager.js'
import { createDreamingEngine } from '../../vendor/upstream/dreaming-engine.js'
import { NoisePrototypeBank } from '../../vendor/upstream/noise-prototypes.js'
import { ManualEchoLedger } from '../../vendor/upstream/manual-echo-guard.js'
import {
  normalizeAdmissionControlConfig,
  createAdmissionController,
  resolveRejectedAuditFilePath,
} from '../../vendor/upstream/admission-control.js'
import {
  createExtractionRateLimiter,
  resolveExtractionPolicy,
} from '../../vendor/upstream/smart-extractor.js'
import { filterUserMdExclusiveRecallResults } from '../../vendor/upstream/workspace-boundary.js'
import { resolveToolMemoryCategory } from '../../vendor/upstream/memory-categories.js'
import {
  parseSmartMetadata,
  stringifySmartMetadata,
  toLifecycleMemory,
} from '../../vendor/upstream/smart-metadata.js'

import { clampImportance01, clampLimit, expandEnvVars, resolveDbPath } from './config.js'
import { createLocalHashEmbedder } from './embed-local.js'
import { DshLlmClient } from './dsh-llm.js'
import { capturePairFrom, truncateText } from './conversation.js'
import { fallbackMemoriesFromUserText } from './capture.js'
import { CorpusService } from './corpus.js'
import { reflectConversation } from './reflection.js'
import { applyEmbeddingPreset } from './embedding-presets.js'

const DEFAULT_LOCAL_DIMENSIONS = 512
const MAX_CAPTURED_KEYS_PER_AGENT = 500
const require = createRequire(import.meta.url)
const PLUGIN_VERSION = require('../../package.json').version

function round(value: unknown, digits = 4): number {
  const number = Number(value)
  if (!Number.isFinite(number)) return 0
  const factor = 10 ** digits
  return Math.round(number * factor) / factor
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Resolve a DSH credential reference, then fall back to process.env. */
export async function resolveCredential(ctx: DshContext | undefined, name: unknown): Promise<string> {
  const reference = String(name ?? '').trim()
  if (!reference) return ''
  let credentials
  try {
    credentials = typeof ctx?.get === 'function' ? ctx.get('credentials') : ctx?.credentials
  } catch {
    credentials = undefined
  }
  if (credentials && typeof credentials.resolve === 'function') {
    try {
      const resolved = await credentials.resolve(reference)
      if (typeof resolved === 'string' && resolved !== '') return resolved
      if (resolved && typeof resolved === 'object' && typeof resolved.value === 'string' && resolved.value !== '') return resolved.value
    } catch {
      /* fall back to process.env */
    }
  }
  const env = process.env[reference]
  return typeof env === 'string' ? env : ''
}

export class MemoryService {
  ctx: DshContext | undefined
  settings: ResolvedSettings
  log: DshLogger
  private _llmClientFactory?: (deps: any) => any

  store: any
  embedder: any
  retriever: any
  smartExtractor: any
  decayEngine: any
  tierManager: any
  llmClient: any
  noiseBank: any
  _noiseBankReady: Promise<void> | null
  manualEchoLedger: ManualEchoLedger
  admissionController: any
  admissionAuditConfig: any
  extractionRateLimiter: any
  _admissionAuditWrite: ((entry: any) => Promise<void>) | null
  admissionAuditFilePath: string | null
  private _llmResolvedKey: string
  corpus: CorpusService | null
  dreaming: any
  dreamingLastResult: any
  _summarySeen: Set<string>

  dbPath: string
  vectorDim: number
  embeddingKind: string
  embeddingModel: string
  embeddingProvider: string
  retrievalConfig: any
  lastRecallDiagnostics: Record<string, any> | null
  commandRegistered: boolean

  _initPromise: Promise<this> | null
  pendingTurns: Map<string, Array<{ role: 'user' | 'assistant'; text: string; messageId?: string }>>
  capturedKeys: Map<string, Set<string>>
  extracting: Set<string>
  closed: boolean

  constructor({
    ctx,
    settings,
    log,
    llmClientFactory,
  }: {
    ctx?: DshContext
    settings: ResolvedSettings
    log: DshLogger
    llmClientFactory?: (deps: any) => any
  }) {
    this.ctx = ctx
    this.settings = settings
    this.log = log
    this._llmClientFactory = llmClientFactory

    this.store = null
    this.embedder = null
    this.retriever = null
    this.smartExtractor = null
    this.decayEngine = null
    this.tierManager = null
    this.llmClient = null
    // P2 write governance
    this.noiseBank = null
    this._noiseBankReady = null
    this.manualEchoLedger = new ManualEchoLedger()
    this.admissionController = null
    this.admissionAuditConfig = null
    this.extractionRateLimiter = null
    this._admissionAuditWrite = null
    this.admissionAuditFilePath = null
    this._llmResolvedKey = ''
    // P3 advanced memory forms
    this.corpus = null
    this.dreaming = null
    this.dreamingLastResult = null
    this._summarySeen = new Set()

    this.dbPath = ''
    this.vectorDim = 0
    this.embeddingKind = 'uninitialized'
    this.embeddingModel = ''
    this.embeddingProvider = 'uninitialized'
    this.retrievalConfig = null
    /** Summary of the most recent recall for observability (P0-3). */
    this.lastRecallDiagnostics = null
    /** Set by index.js once the /memory-pro command registration succeeded. */
    this.commandRegistered = false

    this._initPromise = null
    /** @type {Map<string, Array<{role: 'user'|'assistant', text: string, messageId?: string}>>} */
    this.pendingTurns = new Map()
    /** @type {Map<string, Set<string>>} */
    this.capturedKeys = new Map()
    /** @type {Set<string>} */
    this.extracting = new Set()
    this.closed = false
  }

  init() {
    if (!this._initPromise) {
      this._initPromise = this._initialize().catch((error: unknown) => {
        this._initPromise = null
        throw error
      })
    }
    return this._initPromise
  }

  async _initialize() {
    const started = Date.now()
    const settings = this.settings
    const rawEmb = settings.embedding
    const resolvedEmbedding = applyEmbeddingPreset(rawEmb)
    const emb = resolvedEmbedding.embedding
    const preset = resolvedEmbedding.preset
    if (rawEmb.provider && rawEmb.provider !== 'auto' && rawEmb.provider !== 'openai-compatible' && !preset) {
      this.log.warn?.(`[memory-lancedb-pro] unknown embedding.provider "${rawEmb.provider}"; treating it as a generic OpenAI-compatible endpoint`)
    }

    let apiKey = emb.apiKey ? expandEnvVars(emb.apiKey) : ''
    if (!apiKey && emb.apiKeyEnv) apiKey = await resolveCredential(this.ctx, emb.apiKeyEnv)

    const forceRemote = emb.mode === 'openai-compatible'
    const forceLocal = emb.mode === 'local'
    const presetNeedsKey = Boolean(preset && preset.needsKey !== false)
    const presetKeyless = Boolean(preset && preset.needsKey === false)
    // 国产 presets fill baseURL themselves. Without a resolved key a preset
    // that needs one must fall back to local rather than pretend to be remote;
    // generic OpenAI-compatible endpoints with a user baseURL keep the old
    // behaviour (keyless localhost gateways rely on it).
    const autoWithoutKey =
      emb.mode !== 'openai-compatible' && !apiKey && !presetKeyless && (preset ? true : !emb.baseURL)
    const useLocal = forceLocal || autoWithoutKey
    if (useLocal && forceLocal === false && presetNeedsKey) {
      this.log.warn?.(
        `[memory-lancedb-pro] embedding provider "${preset!.id}" selected but no API key was resolved (apiKeyEnv=${emb.apiKeyEnv || '(none)'}); falling back to the local lexical hash embedder. Set the credential or embedding.mode: "openai-compatible".`,
      )
    }

    if (useLocal) {
      // Local hash fallback ignores preset dimensions: only an explicit user
      // embedding.dimensions sizes the lexical vectors (default 512).
      const dimensions = rawEmb.dimensions > 0 ? rawEmb.dimensions : DEFAULT_LOCAL_DIMENSIONS
      this.embedder = createLocalHashEmbedder(dimensions)
      this.vectorDim = dimensions
      this.embeddingKind = 'local-hash'
      this.embeddingModel = 'local-hash'
      this.embeddingProvider = 'local-hash'
    } else {
      let vectorDim = 0
      try {
        vectorDim = Number(
          getEffectiveVectorDimensions(emb.model, emb.dimensions || undefined, emb.requestDimensions || undefined),
        )
      } catch {
        vectorDim = 0
      }
      if (!Number.isFinite(vectorDim) || vectorDim <= 0) {
        if (emb.dimensions > 0) vectorDim = emb.dimensions
        else {
          throw new Error(
            `cannot determine embedding dimensions for model "${emb.model}"; set embedding.dimensions in the plugin config`,
          )
        }
      }
      this.embedder = createEmbedder({
        provider: 'openai-compatible',
        apiKey: apiKey || 'dsh-memory-no-key',
        model: emb.model,
        baseURL: emb.baseURL || undefined,
        dimensions: emb.dimensions || undefined,
        requestDimensions: emb.requestDimensions || undefined,
        taskQuery: emb.taskQuery || undefined,
        taskPassage: emb.taskPassage || undefined,
        normalized: emb.normalized,
        maxInputChars: emb.maxInputChars || undefined,
        omitDimensions: emb.omitDimensions,
        chunking: emb.chunking,
        clientTimeoutMs: emb.clientTimeoutMs,
      })
      this.vectorDim = vectorDim
      this.embeddingKind = 'openai-compatible'
      this.embeddingModel = emb.model
      this.embeddingProvider = preset?.id || (rawEmb.provider || 'openai-compatible')
    }

    this.dbPath = resolveDbPath(settings.dbPath)
    try {
      await mkdir(this.dbPath, { recursive: true })
    } catch {
      /* MemoryStore reports actionable storage path errors on first use. */
    }

    this.store = new MemoryStore({
      dbPath: this.dbPath,
      vectorDim: this.vectorDim,
      disableNativeCosine: settings.retrieval?.disableNativeCosine === true,
      onStoragePathWarning: (message: string) => this.log.warn?.(message),
      onLockWarning: (message: string) => this.log.warn?.(message),
    })

    const retrievalInput = { ...settings.retrieval }
    const explicit = new Set(settings.explicitRetrievalKeys || [])
    if (this.embeddingKind === 'local-hash') {
      // The local hash embedder captures surface overlap only. Lean on BM25
      // and relax the semantic cutoffs unless the user overrode them.
      if (!explicit.has('vectorWeight')) retrievalInput.vectorWeight = 0.3
      if (!explicit.has('bm25Weight')) retrievalInput.bm25Weight = 0.7
      if (!explicit.has('minScore')) retrievalInput.minScore = 0.15
      if (!explicit.has('hardMinScore')) retrievalInput.hardMinScore = 0.15
      if (!explicit.has('rerank')) retrievalInput.rerank = 'lightweight'
      if (!explicit.has('recencyWeight')) retrievalInput.recencyWeight = 0.05
      if (!explicit.has('candidatePoolSize')) retrievalInput.candidatePoolSize = 12
    }
    if (retrievalInput.rerankApiKey) retrievalInput.rerankApiKey = expandEnvVars(retrievalInput.rerankApiKey)
    if (!retrievalInput.rerankApiKey && retrievalInput.rerankApiKeyEnv) {
      retrievalInput.rerankApiKey = await resolveCredential(this.ctx, retrievalInput.rerankApiKeyEnv)
    }
    delete retrievalInput.rerankApiKeyEnv

    this.retrievalConfig = normalizeRetrievalConfig(retrievalInput)
    this.decayEngine = createDecayEngine({ ...DEFAULT_DECAY_CONFIG, ...settings.decay })
    this.tierManager = createTierManager({ ...DEFAULT_TIER_CONFIG, ...settings.tier })
    this.retriever = createRetriever(this.store, this.embedder, this.retrievalConfig, {
      decayEngine: this.decayEngine,
    })

    await this.store.ensureInitialized()

    this.extractionRateLimiter = createExtractionRateLimiter({
      maxExtractionsPerHour: settings.extractionThrottle?.maxExtractionsPerHour,
    })

    if (settings.smartExtraction !== false || settings.memoryReflection?.enabled === true) {
      try {
        if (settings.llm.mode === 'openai') {
          let llmKey = settings.llm.apiKey ? expandEnvVars(settings.llm.apiKey) : ''
          if (!llmKey && settings.llm.apiKeyEnv) {
            llmKey = await resolveCredential(this.ctx, settings.llm.apiKeyEnv)
          }
          this._llmResolvedKey = llmKey
          if (!llmKey && !settings.llm.baseURL) {
            throw new Error('llm.mode "openai" needs llm.apiKey, llm.apiKeyEnv or llm.baseURL')
          }
        }
        const llm = this._llmClientFactory
          ? this._llmClientFactory({ ctx: this.ctx, settings, log: this.log })
          : this._buildLlmClient()
        if (llm) {
          this.llmClient = llm
          if (settings.smartExtraction !== false) {
          // ---- P2 write governance: noise prototypes ----------------------
          if (settings.noisePrototypes !== false) {
            // Prototype detection compares cosine similarity against embedded
            // prototype phrases. With the local hash embedder only near-exact
            // surface overlap matches (documented limitation); with a real
            // embedding provider the semantic prototype check is effective.
            this.noiseBank = new NoisePrototypeBank((...args: unknown[]) => this.log.debug?.(...args))
            this._noiseBankReady = this.noiseBank.init(this.embedder).catch((error: unknown) => {
              this.log.debug?.(`[memory-lancedb-pro] noise prototype bank init failed: ${errorMessage(error)}`)
            })
          }

          // ---- P2 write governance: admission control ---------------------
          let admissionConfig
          try {
            admissionConfig = normalizeAdmissionControlConfig(settings.admissionControl)
          } catch (error) {
            admissionConfig = normalizeAdmissionControlConfig(undefined)
            this.log.warn?.(`[memory-lancedb-pro] invalid admissionControl config: ${errorMessage(error)}`)
          }
          this.admissionAuditConfig = admissionConfig
          if (admissionConfig.enabled === true) {
            this.admissionController = createAdmissionController(
              this.store,
              llm,
              admissionConfig,
              (...args: unknown[]) => this.log.debug?.(...args),
            )
            this._admissionAuditWrite = this._buildAdmissionAuditWriter(admissionConfig)
          }

          this.smartExtractor = new SmartExtractor(this.store, this.embedder, llm, {
            user: 'User',
            extractMinMessages: settings.extractMinMessages,
            extractMaxChars: settings.extractMaxChars,
            batchChunkSize: 6,
            defaultScope: settings.scope,
            captureAssistantEligible: settings.captureAssistant,
            ...(settings.manualEchoGuard !== false ? { manualEchoLedger: this.manualEchoLedger } : {}),
            ...(this.noiseBank ? { noiseBank: this.noiseBank } : {}),
            ...(Object.keys(settings.workspaceBoundary || {}).length > 0
              ? { workspaceBoundary: settings.workspaceBoundary }
              : {}),
            ...(Object.keys(settings.extractionPolicy || {}).length > 0
              ? { extractionPolicy: settings.extractionPolicy }
              : {}),
            ...(admissionConfig.enabled === true
              ? {
                  admissionControl: admissionConfig,
                  admissionController: this.admissionController,
                  ...(this._admissionAuditWrite ? { onAdmissionRejected: this._admissionAuditWrite } : {}),
                }
              : {}),
            log: (message: string) => this.log.info?.(`[memory-lancedb-pro] ${message}`),
            debugLog: (...args: unknown[]) => this.log.debug?.(...args),
          })
          }
        }
      } catch (error) {
        this.smartExtractor = null
        this.log.warn?.(`[memory-lancedb-pro] smart extraction disabled: ${errorMessage(error)}`)
      }
    }

    // P3-1 canonical corpus (workspace MEMORY.md / memory/**.md)
    if (settings.canonicalCorpus?.enabled === true) {
      try {
        this.corpus = new CorpusService({ service: this, settings, log: this.log })
      } catch (error) {
        this.corpus = null
        this.log.warn?.(`[memory-lancedb-pro] canonical corpus disabled: ${errorMessage(error)}`)
      }
    }

    // P3-4 dreaming engine (manual/manual-scheduled sweeps; off by default)
    if (settings.dreaming?.enabled === true) {
      try {
        this.dreaming = createDreamingEngine({
          store: this.store,
          embedder: this.embedder,
          decayEngine: this.decayEngine,
          tierManager: this.tierManager,
          config: settings.dreaming,
          getScopes: async () => Object.keys((await this.store.stats()).scopeCounts).sort(),
          logger: this.log,
        })
      } catch (error) {
        this.dreaming = null
        this.log.warn?.(`[memory-lancedb-pro] dreaming engine disabled: ${errorMessage(error)}`)
      }
    }

    this.log.info?.(
      `[memory-lancedb-pro] ready: store=${this.dbPath} embedding=${this.embeddingKind}(${this.embeddingModel}) dim=${this.vectorDim} smartExtraction=${Boolean(this.smartExtractor)} initMs=${Date.now() - started}`,
    )
    return this
  }

  /**
   * Build the JSONL audit sink for admission rejections. Path follows
   * upstream: admissionControl.rejectedAuditFilePath or
   * <dbPath>/../admission-audit/rejections.jsonl. Disabled unless
   * persistRejectedAudits is true.
   */
  _buildAdmissionAuditWriter(admissionConfig: any) {
    if (admissionConfig.persistRejectedAudits !== true) return null
    let filePath
    try {
      filePath = resolveRejectedAuditFilePath(this.dbPath, admissionConfig)
    } catch {
      return null
    }
    this.admissionAuditFilePath = filePath
    return async (entry: any) => {
      try {
        await mkdir(path.dirname(filePath), { recursive: true })
        await appendFile(filePath, `${JSON.stringify(entry)}\n`, 'utf8')
      } catch (error) {
        this.log.warn?.(`[memory-lancedb-pro] admission rejection audit write failed: ${errorMessage(error)}`)
      }
    }
  }

  _buildLlmClient() {
    const cfg = this.settings.llm
    if (cfg.mode === 'openai') {
      const apiKey = this._llmResolvedKey || (cfg.apiKey ? expandEnvVars(cfg.apiKey) : '')
      return createLlmClient({
        apiKey: apiKey || undefined,
        model: cfg.model || 'gpt-4o-mini',
        baseURL: cfg.baseURL || undefined,
        timeoutMs: cfg.timeoutMs,
        log: (...args: unknown[]) => this.log.debug?.(...args),
        warnLog: (message: string) => this.log.warn?.(message),
        thinkLevel: cfg.reasoningEffort || undefined,
      })
    }
    return new DshLlmClient({ ctx: this.ctx, config: cfg, log: (...args: unknown[]) => this.log.debug?.(...args) })
  }

  /** Default scope for an agent, optionally overridden by an explicit scope. */
  resolveScope(explicitScope?: string, agentId?: string): string {
    const defaultScope =
      this.settings.scopeMode === 'agent' && agentId ? `agent:${agentId}` : this.settings.scope
    const value = typeof explicitScope === 'string' ? explicitScope.trim() : ''
    if (!value || value === defaultScope) return defaultScope
    if (this.settings.allowedScopes.includes(value)) return value
    const allowed = [defaultScope, ...this.settings.allowedScopes]
    throw new Error(`scope "${value}" is not allowed; allowed scopes: ${[...new Set(allowed)].join(', ')}`)
  }

  _entryToItem(entry: any, score?: number): Record<string, any> {
    let meta: Record<string, any> = {}
    try {
      meta = parseSmartMetadata(entry.metadata, entry) || {}
    } catch {
      meta = {}
    }
    const abstract =
      typeof meta.l0_abstract === 'string' && meta.l0_abstract.trim() !== '' ? meta.l0_abstract.trim() : entry.text
    const item: Record<string, any> = {
      id: entry.id,
      text: abstract,
      content: entry.text,
      category: entry.category,
      memoryCategory: meta.memory_category ?? '',
      scope: entry.scope,
      importance: round(entry.importance, 3),
      timestamp: entry.timestamp,
      tier: meta.tier ?? '',
      score: round(score, 4),
    }
    // P3-1: corpus chunks carry their source location so recall can cite it.
    if (meta.openclaw_corpus === true || typeof meta.corpus_path === 'string') {
      item.corpus = true
      item.path = meta.corpus_path ?? ''
      item.startLine = meta.corpus_start_line ?? null
      item.endLine = meta.corpus_end_line ?? null
      if (typeof meta.corpus_workspace_dir === 'string') item.workspace = meta.corpus_workspace_dir
    }
    return item
  }

  _toItem(result: any): Record<string, any> {
    const entry = result.entry || result
    const item = this._entryToItem(entry, result.score ?? 0)
    if (result.sources && typeof result.sources === 'object') {
      const sources: Record<string, any> = {}
      for (const key of ['vector', 'bm25', 'fused', 'reranked']) {
        if (result.sources[key] && typeof result.sources[key].score === 'number') {
          sources[key] = round(result.sources[key].score, 4)
        }
      }
      if (Object.keys(sources).length > 0) item.sources = sources
    }
    return item
  }

  /**
   * Increment access metadata for recalled items. Returns the updated entries
   * so tier maintenance sees the fresh access_count. Serial and awaited: a
   * background patch racing a tool-driven update/delete can sit on the store
   * file lock for minutes.
   */
  async _touchAccess(items: any[], scope: string): Promise<any[]> {
    const updated: any[] = []
    for (const item of items) {
      try {
        const entry = await this.store.getById(item.id, [scope])
        if (!entry) continue
        const meta = parseSmartMetadata(entry.metadata, entry)
        const accessCount = Number(meta.access_count ?? 0) + 1
        const patched = await this.store.patchMetadata(
          item.id,
          { access_count: accessCount, last_accessed_at: Date.now() },
          [scope],
        )
        if (patched) updated.push(patched)
      } catch (error) {
        this.log.debug?.(`[memory-lancedb-pro] access metadata update skipped: ${errorMessage(error)}`)
        continue
      }
    }
    return updated
  }

  /**
   * P0-1: evaluate tier transitions over the recalled entries plus a bounded
   * recent window of the scope (so aging memories can demote), then write
   * tier / tier_updated_at back only for actual transitions.
   * @returns {Promise<Map<string, string>>} memoryId -> new tier
   */
  async _maintainTiers(scope: string, touchedEntries: any[] = []): Promise<Map<string, string>> {
    const overrides = new Map<string, string>()
    if (!this.settings.tierMaintenance || !this.tierManager || !this.decayEngine) return overrides
    const now = Date.now()
    const entries = new Map<string, any>()
    for (const entry of touchedEntries) entries.set(entry.id, entry)
    try {
      const recent = await this.store.list([scope], undefined, 100, 0)
      for (const entry of recent) if (!entries.has(entry.id)) entries.set(entry.id, entry)
    } catch (error) {
      this.log.debug?.(`[memory-lancedb-pro] tier maintenance preload skipped: ${errorMessage(error)}`)
    }
    const candidates = [...entries.values()].filter((entry) => {
      try {
        return parseSmartMetadata(entry.metadata, entry).type !== 'session-summary'
      } catch {
        return true
      }
    })
    if (candidates.length === 0) return overrides
    try {
      const memories = candidates.map((entry: any) => toLifecycleMemory(entry.id, entry))
      const scores = this.decayEngine.scoreAll(memories, now)
      const transitions = this.tierManager.evaluateAll(memories, scores, now)
      for (const transition of transitions) {
        try {
          await this.store.patchMetadata(
            transition.memoryId,
            { tier: transition.toTier, tier_updated_at: now },
            [scope],
          )
          overrides.set(transition.memoryId, transition.toTier)
          this.log.debug?.(
            `[memory-lancedb-pro] tier transition ${transition.memoryId.slice(0, 8)} ${transition.fromTier}->${transition.toTier}: ${transition.reason}`,
          )
        } catch (error) {
          this.log.debug?.(`[memory-lancedb-pro] tier write-back skipped: ${errorMessage(error)}`)
        }
      }
    } catch (error) {
      this.log.warn?.(`[memory-lancedb-pro] tier maintenance failed: ${errorMessage(error)}`)
    }
    return overrides
  }

  /** P0-3: compact, bounded view of the retriever diagnostics for the last recall. */
  _diagnosticsSummary(source: string, limit: number, elapsedMs: number, error?: unknown): Record<string, any> {
    let diag = null
    try {
      diag = typeof this.retriever?.getLastDiagnostics === 'function' ? this.retriever.getLastDiagnostics() : null
    } catch {
      diag = null
    }
    const summary: Record<string, any> = {
      at: Date.now(),
      source: source || 'manual',
      elapsedMs,
      limit,
      rerankMode: this.retrievalConfig?.rerank ?? null,
      rerankProvider: this.retrievalConfig?.rerankProvider ?? null,
    }
    if (diag) {
      summary.mode = diag.mode
      summary.vectorResultCount = diag.vectorResultCount
      summary.bm25ResultCount = diag.bm25ResultCount
      summary.fusedResultCount = diag.fusedResultCount
      summary.finalResultCount = diag.finalResultCount
      summary.rerankInput = diag.stageCounts?.rerankInput ?? null
      summary.afterRerank = diag.stageCounts?.afterRerank ?? null
      if (diag.failureStage) summary.failureStage = diag.failureStage
      if (diag.rerankFallback) summary.rerankFallback = diag.rerankFallback
      if (diag.errorMessage) summary.errorMessage = diag.errorMessage
    }
    if (error) summary.errorMessage = errorMessage(error)
    return summary
  }

  /**
   * Retrieve memories. Options: limit, scope, agentId, source, signal,
   * timeoutMs, touch (default true -> update access metadata).
   */
  async recall(query: unknown, options: Record<string, any> = {}): Promise<any[]> {
    await this.init()
    const text = String(query ?? '').trim()
    if (text === '') return []
    const scope = this.resolveScope(options.scope, options.agentId)
    const limit = clampLimit(options.limit ?? this.settings.autoRecallMaxItems, this.settings.autoRecallMaxItems)
    const started = Date.now()
    const source = options.source || 'manual'

    let signal = options.signal
    let timer: ReturnType<typeof setTimeout> | null = null
    if (Number.isFinite(options.timeoutMs) && options.timeoutMs > 0) {
      const controller = new AbortController()
      timer = setTimeout(() => controller.abort(), options.timeoutMs)
      signal = signal && typeof AbortSignal.any === 'function' ? AbortSignal.any([signal, controller.signal]) : controller.signal
    }
    try {
      // P3-1: sync the canonical corpus before searching when enabled. The
      // upstream indexer throttles by syncIntervalMs, so this is a no-op most turns.
      if (this.corpus?.enabled && this.settings.canonicalCorpus.syncOnSearch !== false) {
        try {
          await this.corpus.sync({ reason: source === 'auto-recall' ? 'auto-recall' : 'search', signal })
        } catch (error) {
          this.log.debug?.(`[memory-lancedb-pro] corpus sync before recall failed: ${errorMessage(error)}`)
        }
      }
      let results
      try {
        results = await this.retriever.retrieve({
          query: text,
          limit,
          scopeFilter: [scope],
          category:
            typeof options.category === 'string' && options.category.trim() !== ''
              ? options.category.trim()
              : undefined,
          source,
          signal,
        })
      } catch (error) {
        this.lastRecallDiagnostics = this._diagnosticsSummary(source, limit, Date.now() - started, error)
        throw error
      }
      // P2-3: workspace boundary — facts reserved for USER.md are filtered out
      // of recall when userMdExclusive.filterRecall is enabled.
      const bounded = filterUserMdExclusiveRecallResults(
        Array.isArray(results) ? results : [],
        this.settings.workspaceBoundary,
      )
      const items = bounded.map((result) => this._toItem(result))
      if (options.touch !== false) {
        const updatedEntries = await this._touchAccess(items, scope)
        const overrides = await this._maintainTiers(scope, updatedEntries)
        for (const item of items) {
          const nextTier = overrides.get(item.id)
          if (nextTier) item.tier = nextTier
        }
      }
      this.lastRecallDiagnostics = this._diagnosticsSummary(source, limit, Date.now() - started)
      this.log.debug?.(
        `[memory-lancedb-pro] recall hits=${items.length} scope=${scope} ms=${Date.now() - started} vector=${this.lastRecallDiagnostics.vectorResultCount ?? '?'} bm25=${this.lastRecallDiagnostics.bm25ResultCount ?? '?'} rerank=${this.lastRecallDiagnostics.rerankMode ?? 'none'} query=${JSON.stringify(text.slice(0, 80))}`,
      )
      return items
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  /**
   * P0-1 optional path: the auto-recall hook can record access and maintain
   * tiers asynchronously when tierMaintenanceOnAutoRecall is enabled. Never
   * called on the hint-injection critical path otherwise.
   */
  async recordAutoRecall(items: any[], { scope, agentId }: { scope?: string; agentId?: string } = {}): Promise<Map<string, string>> {
    if (!Array.isArray(items) || items.length === 0) return new Map()
    await this.init()
    const targetScope = this.resolveScope(scope, agentId)
    const updated = await this._touchAccess(items, targetScope)
    return this._maintainTiers(targetScope, updated)
  }

  _resolveEntry(id: unknown, scope: string): Promise<any> {
    const value = String(id ?? '').trim()
    if (value === '') throw new Error('memory id must not be empty')
    return (async () => {
      let entry = await this.store.getById(value, [scope])
      if (entry) return entry
      const matches = await this.store.findByIdPrefix(value, [scope])
      if (matches.length === 1) return matches[0]
      if (matches.length > 1) {
        throw new Error(`ambiguous memory id prefix "${value}"; provide more characters`)
      }
      throw new Error(`memory not found in scope ${scope}: ${value}`)
    })()
  }

  async storeMemory({ text, category, importance, scope, agentId, source = 'manual' }: Record<string, any> = {}): Promise<any> {
    await this.init()
    const value = String(text ?? '').trim()
    if (value === '') throw new Error('text must not be empty')
    const targetScope = this.resolveScope(scope, agentId)
    const resolved = resolveToolMemoryCategory(String(category || 'fact'))
    const imp = clampImportance01(importance, this.settings.defaultImportance)
    const vector = await this.embedder.embedPassage(value)
    const metadata = stringifySmartMetadata({
      memory_category: resolved.memoryCategory,
      l0_abstract: value,
      l1_overview: value,
      l2_content: value,
      confidence: 0.9,
      source,
      created_by: 'dsh-memory-lancedb-pro',
    })
    const entry = await this.store.store({
      text: value,
      vector,
      category: resolved.storageCategory,
      scope: targetScope,
      importance: imp,
      metadata,
    })
    // P2-3: remember the text so the extractor does not re-mint it as a new memory.
    if (this.settings.manualEchoGuard !== false) this.manualEchoLedger.record(agentId, value)
    return this._entryToItem(entry, 1)
  }

  async updateMemory({ id, text, importance, category, scope, agentId }: Record<string, any> = {}): Promise<any> {
    await this.init()
    const targetScope = this.resolveScope(scope, agentId)
    const entry = await this._resolveEntry(id, targetScope)
    const meta = parseSmartMetadata(entry.metadata, entry)
    const updates: Record<string, any> = {}
    const nextText = typeof text === 'string' ? text.trim() : ''

    if (nextText !== '') {
      updates.text = nextText
      updates.vector = await this.embedder.embedPassage(nextText)
      meta.l0_abstract = nextText
      if (!meta.l1_overview || meta.l1_overview === entry.text) meta.l1_overview = nextText
      if (!meta.l2_content || meta.l2_content === entry.text) meta.l2_content = nextText
    }
    if (importance !== undefined && importance !== null) {
      updates.importance = clampImportance01(importance, Number(entry.importance) || 0.6)
    }
    if (typeof category === 'string' && category.trim() !== '') {
      const resolved = resolveToolMemoryCategory(category)
      updates.category = resolved.storageCategory
      meta.memory_category = resolved.memoryCategory
    }
    if (Object.keys(updates).length === 0) throw new Error('nothing to update: provide text, importance or category')
    updates.metadata = stringifySmartMetadata(meta)

    const updated = await this.store.update(entry.id, updates, [targetScope])
    if (!updated) throw new Error(`memory update failed: ${entry.id}`)
    if (this.settings.manualEchoGuard !== false && nextText !== '') {
      this.manualEchoLedger.invalidate(agentId, entry.text)
      this.manualEchoLedger.record(agentId, nextText)
    }
    return this._entryToItem(updated, 1)
  }

  async forgetMemory({ id, scope, agentId }: Record<string, any> = {}): Promise<any> {
    await this.init()
    const targetScope = this.resolveScope(scope, agentId)
    const entry = await this._resolveEntry(id, targetScope)
    const deleted = await this.store.delete(entry.id, [targetScope])
    if (deleted && this.settings.manualEchoGuard !== false) this.manualEchoLedger.invalidate(agentId, entry.text)
    return { id: entry.id, deleted }
  }

  async listMemories({ scope, agentId, category, limit }: Record<string, any> = {}): Promise<any[]> {
    await this.init()
    const targetScope = this.resolveScope(scope, agentId)
    const entries = await this.store.list(
      [targetScope],
      typeof category === 'string' && category.trim() !== '' ? category.trim() : undefined,
      clampLimit(limit ?? 20, 20),
    )
    return entries.map((entry: any) => this._entryToItem(entry, 0))
  }

  async stats({ scope, agentId }: { scope?: string; agentId?: string } = {}): Promise<Record<string, any>> {
    await this.init()
    const targetScope = this.resolveScope(scope, agentId)
    const stats = await this.store.stats([targetScope])
    let fts = null
    try {
      fts = typeof this.store.getFtsStatus === 'function' ? this.store.getFtsStatus() : null
    } catch {
      fts = null
    }
    return {
      ...stats,
      version: PLUGIN_VERSION,
      commandRegistered: this.commandRegistered === true,
      scope: targetScope,
      dbPath: this.dbPath,
      vectorDim: this.vectorDim,
      embedding: this.embeddingKind,
      embeddingModel: this.embeddingModel,
      embeddingProvider: this.embeddingProvider,
      fts,
      smartExtraction: Boolean(this.smartExtractor),
      tierMaintenance: this.settings.tierMaintenance,
      tierMaintenanceOnAutoRecall: this.settings.tierMaintenanceOnAutoRecall,
      governance: {
        noisePrototypes: Boolean(this.noiseBank && this.noiseBank.initialized),
        manualEchoGuard: this.settings.manualEchoGuard !== false,
        admissionControl: this.admissionController ? this.admissionAuditConfig?.preset ?? true : false,
        admissionAuditPath: this.admissionAuditFilePath ?? null,
        extractionPolicy: this.settings.extractionPolicy,
        extractionRateLimitPerHour: this.settings.extractionThrottle?.maxExtractionsPerHour ?? null,
        extractionsLastHour: this.extractionRateLimiter?.getRecentCount?.() ?? null,
      },
      advanced: {
        canonicalCorpus: this.corpus ? this.corpus.status() : { enabled: false },
        sessionMemory: this.settings.sessionMemory?.enabled === true,
        memoryReflection: this.settings.memoryReflection || { enabled: false },
        dreaming: {
          enabled: this.dreaming !== null,
          autoIntervalMinutes: this.settings.dreaming?.autoIntervalMinutes ?? 0,
          lastSweep: this.dreamingLastResult,
        },
        selfImprovement: this.settings.selfImprovement || { enabled: true, maxEntries: 500 },
      },
      lastRecall: this.lastRecallDiagnostics,
      retrieval: {
        mode: this.retrievalConfig?.mode,
        rerank: this.retrievalConfig?.rerank,
        vectorWeight: this.retrievalConfig?.vectorWeight,
        bm25Weight: this.retrievalConfig?.bm25Weight,
        minScore: this.retrievalConfig?.minScore,
        hardMinScore: this.retrievalConfig?.hardMinScore,
      },
    }
  }

  /**
   * P3-2 Session memory: persist one compaction summary as a session-summary
   * memory. Mirrors upstream's metadata shape (type, tier peripheral, etc.).
   */
  async captureSessionSummary({ sessionId, agentId, summary, compactionId, scope, now = Date.now() }: Record<string, any> = {}): Promise<Record<string, any>> {
    await this.init()
    if (this.settings.sessionMemory?.enabled !== true) return { status: 'disabled' }
    const text = typeof summary === 'string' ? summary.trim() : ''
    if (text === '') return { status: 'empty' }
    if (compactionId !== undefined && compactionId !== null) {
      const key = String(compactionId)
      if (this._summarySeen.has(key)) return { status: 'duplicate' }
      this._summarySeen.add(key)
    }
    const id = String(agentId ?? sessionId ?? 'unknown')
    const targetScope = this.resolveScope(scope, id)
    const dateStr = new Date(now).toISOString().slice(0, 10)
    const vector = await this.embedder.embedPassage(text)
    const metadata = stringifySmartMetadata({
      l0_abstract: `Session summary for ${dateStr}`,
      l1_overview: text.slice(0, 500),
      l2_content: text,
      memory_category: 'patterns',
      tier: 'peripheral',
      confidence: 0.5,
      type: 'session-summary',
      sessionKey: `dsh:${id}`,
      sessionId: String(sessionId ?? id),
      date: dateStr,
      agentId: id,
      scope: targetScope,
      ...(compactionId ? { compaction_id: String(compactionId) } : {}),
    })
    const entry = await this.store.store({
      text,
      vector,
      category: 'fact',
      scope: targetScope,
      importance: 0.5,
      metadata,
    })
    this.log.info?.(`[memory-lancedb-pro] session memory stored summary for ${id} (${entry.id.slice(0, 8)})`)
    return { status: 'stored', id: entry.id, date: dateStr }
  }

  /** P3-3 Reflection: distill a finished session into reflection memories. */
  async reflect({ agentId, sessionId, messages, scope }: Record<string, any> = {}): Promise<Record<string, any>> {
    await this.init()
    if (this.settings.memoryReflection?.enabled !== true) return { status: 'disabled' }
    return reflectConversation(this, { agentId, sessionId, messages, scope })
  }

  /** P3-4 Dreaming: run one consolidation sweep (light dedupe, deep promote, REM patterns). */
  async dream(scopes?: string[]): Promise<Record<string, any>> {
    await this.init()
    if (!this.dreaming) return { status: 'disabled' }
    try {
      const result = await this.dreaming.runSweep(Array.isArray(scopes) && scopes.length > 0 ? scopes : undefined)
      this.dreamingLastResult = {
        startedAt: result.startedAt,
        finishedAt: result.finishedAt,
        scopes: result.scopes,
        phases: result.phases,
        errors: result.errors,
      }
      return { status: 'done', ...result }
    } catch (error) {
      return { status: 'error', error: errorMessage(error) }
    }
  }

  /**
   * Called by the turn-stopping hook with the session's derived messages.
   * Buffers turns until extractMinMessages, runs LLM smart extraction, and
   * falls back to explicit remember/preference/decision statements.
   */
  async captureTurn(agentId: unknown, messages: unknown): Promise<Record<string, any>> {
    try {
      await this.init()
    } catch (error) {
      this.log.debug?.(`[memory-lancedb-pro] capture skipped, init failed: ${errorMessage(error)}`)
      return { status: 'init-failed' }
    }
    const pair = capturePairFrom(messages)
    if (!pair) return { status: 'no-pair' }

    const id = String(agentId ?? 'unknown')
    let seen = this.capturedKeys.get(id)
    if (!seen) {
      seen = new Set()
      this.capturedKeys.set(id, seen)
    }
    if (seen.has(pair.key)) return { status: 'duplicate' }
    seen.add(pair.key)
    if (seen.size > MAX_CAPTURED_KEYS_PER_AGENT) {
      const oldest = seen.values().next().value
      if (oldest !== undefined) seen.delete(oldest)
    }

    const targetScope = this.resolveScope(undefined, id)
    const settings = this.settings

    // P2-3: extraction policy "none" for this scope means zero LLM calls.
    try {
      if (resolveExtractionPolicy(targetScope, settings.extractionPolicy) === 'none') {
        this.log.debug?.(`[memory-lancedb-pro] extraction policy "none" for scope ${targetScope}; skipping capture`)
        return { status: 'policy-none' }
      }
    } catch {
      /* an unreadable policy must not break capture */
    }

    // Without an extractor, react to explicit statements immediately.
    if (!this.smartExtractor) {
      return this._storeFallback(id, pair.user.text, targetScope)
    }

    let pending = this.pendingTurns.get(id)
    if (!pending) {
      pending = []
      this.pendingTurns.set(id, pending)
    }
    pending.push({
      role: 'user',
      text: truncateText(pair.user.text, settings.captureMaxChars),
      messageId: pair.user.id,
    })
    if (settings.captureAssistant && pair.assistant.text.trim() !== '') {
      pending.push({
        role: 'assistant',
        text: truncateText(pair.assistant.text, settings.captureMaxChars),
        messageId: pair.assistant.id,
      })
    }
    if (pending.length > 40) pending.splice(0, pending.length - 40)

    if (pending.length < settings.extractMinMessages) return { status: 'buffered', pending: pending.length }
    if (this.extracting.has(id)) return { status: 'busy' }

    this.extracting.add(id)
    try {
      // P2-3: hourly extraction throttle (upstream semantics: the window is
      // charged only after the model produced a usable result).
      if (this.extractionRateLimiter?.isRateLimited()) {
        this.log.debug?.('[memory-lancedb-pro] extraction rate limit reached; deferring buffered turns')
        return { status: 'throttled' }
      }

      // P2-1: embedding noise pre-filter (language-agnostic prototype bank).
      // Only active once the bank finished initializing; otherwise keep all.
      let turns = pending.map((turn) => ({ role: turn.role, text: turn.text }))
      if (this.noiseBank) {
        try {
          if (this._noiseBankReady) await this._noiseBankReady
          if (this.noiseBank.initialized) {
            const filtered = await this.smartExtractor.filterNoiseByEmbeddingWithIndices(
              turns.map((turn) => turn.text),
            )
            if (Array.isArray(filtered?.keptIndices) && filtered.texts.length !== turns.length) {
              turns = filtered.keptIndices.map((index: number) => turns[index]).filter(Boolean)
              if (turns.length === 0) {
                this.pendingTurns.set(id, [])
                this.log.debug?.('[memory-lancedb-pro] all buffered turns filtered as embedding noise')
                return { status: 'noise-filtered' }
              }
            }
          }
        } catch (error) {
          this.log.debug?.(`[memory-lancedb-pro] embedding noise filter skipped: ${errorMessage(error)}`)
        }
      }

      const conversationText = turns.map((turn) => `${turn.role === 'user' ? 'User' : 'Assistant'}: ${turn.text}`).join('\n')
      let stats = null
      let modelCalled = false
      try {
        modelCalled = true
        stats = await this.smartExtractor.extractAndPersist(conversationText, `dsh:${id}`, {
          scope: targetScope,
          scopeFilter: [targetScope],
          agentId: id,
          conversationTurns: turns,
        })
      } catch (error) {
        this.log.warn?.(`[memory-lancedb-pro] smart extraction failed: ${errorMessage(error)}`)
        return { status: 'extraction-error' }
      }

      if (stats?.extractionFailed) {
        // The LLM never answered: keep buffered turns for the next turn.
        this.log.warn?.(
          `[memory-lancedb-pro] smart extraction produced no usable result${stats.llmUnavailable ? ' (model unavailable)' : ''}; will retry`,
        )
        return { status: 'extraction-failed', stats }
      }

      if (modelCalled) this.extractionRateLimiter?.recordExtraction?.()
      this.pendingTurns.set(id, [])
      const created = Number(stats?.created ?? 0)
      const merged = Number(stats?.merged ?? 0)
      if (created + merged > 0) {
        this.log.info?.(
          `[memory-lancedb-pro] smart extraction persisted memories: created=${created} merged=${merged} skipped=${Number(stats?.skipped ?? 0)}`,
        )
        return { status: 'extracted', stats }
      }

      // Definitive "nothing worth storing": try the deterministic fallback on
      // the most recent real user statement.
      return this._storeFallback(id, pair.user.text, targetScope, { afterExtraction: true })
    } finally {
      this.extracting.delete(id)
    }
  }

  async _storeFallback(agentId: string, userText: string, targetScope: string, extra: Record<string, any> = {}): Promise<Record<string, any>> {
    const candidates = fallbackMemoriesFromUserText(userText).slice(0, 3)
    let stored = 0
    for (const candidate of candidates) {
      try {
        // P2-3: ManualEchoLedger match also covers the deterministic fallback;
        // if the same statement was just stored manually, do not add a copy.
        if (
          this.settings.manualEchoGuard !== false &&
          this.manualEchoLedger.match(agentId, candidate.text) !== null
        ) {
          this.log.debug?.('[memory-lancedb-pro] fallback capture dropped as manual echo')
          continue
        }
        await this.storeMemory({
          text: candidate.text,
          category: candidate.category,
          importance: candidate.importance,
          scope: targetScope,
          agentId,
          source: 'fallback',
        })
        stored += 1
      } catch (error) {
        this.log.warn?.(`[memory-lancedb-pro] fallback capture failed: ${errorMessage(error)}`)
      }
    }
    if (stored > 0) this.log.info?.(`[memory-lancedb-pro] fallback capture stored ${stored} memories`)
    return { status: stored > 0 ? 'stored-fallback' : 'nothing', stored, ...extra }
  }

  releaseAgent(agentId: unknown): void {
    const id = String(agentId ?? '')
    this.pendingTurns.delete(id)
    this.capturedKeys.delete(id)
    this.extracting.delete(id)
  }

  /** Flush pending LanceDB writes. Never destroys the shared store. */
  async close() {
    this.closed = true
    try {
      if (this.store && typeof this.store.flush === 'function') await this.store.flush()
    } catch {
      /* cleanup must not throw into the host */
    }
  }
}
