/**
 * Ambient module declarations for vendored upstream ESM modules under
 * vendor/upstream/*.js. Keeps strict TS checking across src/** while
 * preserving direct runtime resolution to vendor/upstream/*.js.
 */

declare module '*vendor/upstream/adaptive-retrieval.js' {
  export function shouldSkipRetrieval(query: string, minLength?: number): boolean
}

declare module '*vendor/upstream/store.js' {
  export interface MemoryEntry {
    id: string
    text: string
    vector?: number[]
    category?: string
    scope?: string
    importance?: number
    timestamp?: number
    metadata?: string
    [key: string]: unknown
  }

  export class MemoryStore {
    constructor(options: Record<string, unknown>)
    readonly hasFtsSupport?: boolean
    list(scopeFilter?: string[], category?: string, limit?: number, offset?: number): Promise<MemoryEntry[]>
    getById(id: string, scopeFilter?: string[]): Promise<MemoryEntry | null>
    hasId(id: string): Promise<boolean>
    store(entry: Record<string, unknown>): Promise<MemoryEntry>
    importEntry(entry: Record<string, unknown>): Promise<MemoryEntry>
    update(id: string, patch: Record<string, unknown>, scopeFilter?: string[]): Promise<MemoryEntry | null>
    patchMetadata(id: string, patch: Record<string, unknown>, scopeFilter?: string[]): Promise<MemoryEntry | null>
    delete(id: string, scopeFilter?: string[]): Promise<boolean>
    bulkDelete(scopeFilter: string[], beforeTimestamp?: number): Promise<number>
    stats(scopeFilter?: string[]): Promise<Record<string, unknown>>
    flush?(): Promise<void>
  }

  export function loadLanceDB(): Promise<any>
}

declare module '*vendor/upstream/embedder.js' {
  export interface Embedder {
    readonly dimensions?: number
    readonly provider?: string
    embedQuery(text: string): Promise<number[]>
    embedPassage(text: string): Promise<number[]>
    embedBatchPassage?(texts: string[]): Promise<number[][]>
    embed?(text: string): Promise<number[]>
  }
  export function createEmbedder(config: Record<string, unknown>): Embedder
  export function getEffectiveVectorDimensions(
    model: string,
    dimensions?: number,
    requestDimensions?: number,
  ): number
}

declare module '*vendor/upstream/retriever.js' {
  export interface RetrievalResult {
    entry: {
      id: string
      text: string
      category?: string
      scope?: string
      importance?: number
      timestamp?: number
      metadata?: string
      [key: string]: unknown
    }
    score: number
    sources?: Record<string, unknown>
    [key: string]: unknown
  }
  export interface Retriever {
    readonly lastDiagnostics?: Record<string, unknown>
    retrieve(options: Record<string, unknown>): Promise<RetrievalResult[]>
  }
  export function createRetriever(
    store: unknown,
    embedder: unknown,
    config?: Record<string, unknown>,
    extra?: Record<string, unknown>,
  ): Retriever
  export function normalizeRetrievalConfig(config?: Record<string, unknown>): Record<string, unknown>
}

declare module '*vendor/upstream/smart-extractor.js' {
  export class ExtractionRateLimiter {
    constructor(maxPerHour?: number)
    isRateLimited(): boolean
    recordExtraction(): void
    getStatus?(): Record<string, unknown>
  }
  export function resolveExtractionPolicy(scope: string, policy?: Record<string, unknown>): string
  export class SmartExtractor {
    constructor(store: unknown, embedder: unknown, llm: unknown, config?: Record<string, unknown>)
    filterNoiseByEmbeddingWithIndices(texts: string[]): Promise<{ texts: string[]; keptIndices: number[] }>
    extractAndPersist(
      conversationText: string,
      sessionKey: string,
      options?: Record<string, unknown>,
    ): Promise<Record<string, unknown>>
  }
}

declare module '*vendor/upstream/llm-client.js' {
  export interface LlmClient {
    completeJson(prompt: string, label?: string, systemPrompt?: string, temperature?: number): Promise<any>
    completeText?(prompt: string, label?: string, systemPrompt?: string, temperature?: number): Promise<string | null>
    getLastError?(): string | null
  }
  export function createLlmClient(config: Record<string, unknown>): LlmClient
}

declare module '*vendor/upstream/decay-engine.js' {
  export const DEFAULT_DECAY_CONFIG: Record<string, unknown>
  export interface DecayEngine {
    scoreAll(memories: unknown[], now: number): unknown[]
  }
  export function createDecayEngine(config?: Record<string, unknown>): DecayEngine
}

declare module '*vendor/upstream/tier-manager.js' {
  export const DEFAULT_TIER_CONFIG: Record<string, unknown>
  export interface TierTransition {
    memoryId: string
    fromTier: string
    toTier: string
    reason: string
  }
  export interface TierManager {
    evaluateAll(memories: unknown[], scores: unknown[], now: number): TierTransition[]
  }
  export function createTierManager(config?: Record<string, unknown>): TierManager
}

declare module '*vendor/upstream/dreaming-engine.js' {
  export interface DreamingEngine {
    run(options?: Record<string, unknown>): Promise<Record<string, unknown>>
    sweep?(options?: Record<string, unknown>): Promise<Record<string, unknown>>
  }
  export function createDreamingEngine(options: Record<string, unknown>): DreamingEngine
}

declare module '*vendor/upstream/noise-prototypes.js' {
  export class NoisePrototypeBank {
    constructor(log?: (...args: unknown[]) => void)
    readonly initialized: boolean
    init(embedder: unknown): Promise<void>
  }
}

declare module '*vendor/upstream/manual-echo-guard.js' {
  export class ManualEchoLedger {
    constructor(options?: Record<string, unknown>)
    record(agentId: string, text: string, id?: string): void
    match(agentId: string, text: string): unknown | null
    invalidate(agentId: string, text?: string): void
  }
}

declare module '*vendor/upstream/admission-control.js' {
  export const ADMISSION_PRESETS: Record<string, Record<string, unknown>>
  export function normalizeAdmissionControlConfig(raw?: Record<string, unknown>): Record<string, unknown>
}

declare module '*vendor/upstream/workspace-boundary.js' {
  export function filterUserMdExclusiveRecallResults<T>(results: T[], config?: Record<string, unknown>): T[]
}

declare module '*vendor/upstream/memory-categories.js' {
  export function resolveToolMemoryCategory(category?: string): { storageCategory: string; memoryCategory: string }
}

declare module '*vendor/upstream/smart-metadata.js' {
  export function buildSmartMetadata(
    entry: Record<string, unknown>,
    extra?: Record<string, unknown>,
  ): Record<string, unknown>
  export function parseSmartMetadata(raw: unknown, entry?: Record<string, unknown>): Record<string, unknown>
  export function stringifySmartMetadata(meta: Record<string, unknown>): string
  export function toLifecycleMemory(id: string, entry: Record<string, unknown>): Record<string, unknown>
}

declare module '*vendor/upstream/corpus-indexer.js' {
  export class CanonicalCorpusIndexer {
    constructor(options: Record<string, unknown>)
    sync(options?: Record<string, unknown>): Promise<Record<string, unknown>>
    status?(): Record<string, unknown>
    getStats?(): Record<string, unknown>
  }
  export function parseCanonicalCorpusConfig(raw?: Record<string, unknown>): Record<string, unknown>
}

declare module '*vendor/upstream/memory-upgrader.js' {
  export interface MemoryUpgrader {
    upgrade(options?: Record<string, unknown>): Promise<Record<string, any>>
    countLegacy(scopeFilter?: string[]): Promise<{ total: number; legacy: number; byCategory?: Record<string, number> }>
  }
  export function createMemoryUpgrader(store: unknown, llm: unknown, options?: Record<string, unknown>): MemoryUpgrader
}

declare module '*vendor/upstream/reflection-store.js' {
  export function storeReflectionToLanceDB(options: Record<string, unknown>): Promise<Record<string, unknown>>
}

declare module '*vendor/upstream/self-improvement-files.js' {
  export function appendLearningEntry(options: Record<string, unknown>): Promise<Record<string, unknown>>
  export function reviewLearningEntries(options: Record<string, unknown>): Promise<Record<string, unknown>>
  export function extractSkillFromLearning(options: Record<string, unknown>): Promise<Record<string, unknown>>
  export function ensureSelfImprovementFiles(workspaceDir: string): Promise<void>
  export function readSelfImprovementSummary(workspaceDir: string, options?: Record<string, unknown>): Promise<Record<string, unknown>>
  export function resolveSelfImprovementPaths(workspaceDir: string): Record<string, string>
  export function appendSelfImprovementEntry(options: Record<string, unknown>): Promise<Record<string, unknown>>
  export function scaffoldSkillFromEntry(options: Record<string, unknown>): Promise<Record<string, unknown>>
}

declare module '*vendor/upstream/self-improvement-files.js' {
  export function countSelfImprovementEntries(content: string): number
  export function ensureSelfImprovementLearningFiles(workspaceDir: string): Promise<Record<string, any>>
}

declare module '*vendor/upstream/admission-control.js' {
  export function createAdmissionController(...args: any[]): any
  export function resolveRejectedAuditFilePath(dbPath: string, configured?: string): string
}

declare module '*vendor/upstream/smart-extractor.js' {
  export function createExtractionRateLimiter(config?: number | Record<string, unknown>): ExtractionRateLimiter
}
