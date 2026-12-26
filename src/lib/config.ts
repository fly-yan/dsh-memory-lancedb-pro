/**
 * Config normalization for dsh-memory-lancedb-pro.
 *
 * Defaults are derived from the single-source CONFIG_SCHEMA in
 * src/config/schema.ts so config normalization, settings-bridge validation,
 * and UI metadata never drift apart.
 */

import os from 'node:os'
import path from 'node:path'

import { buildDefaultSettings } from '../config/schema.js'

function isObject(value: unknown): value is Record<string, any> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value.trim() : fallback
}

function asBool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

function asNumber(value: unknown, fallback: number): number {
  const number = Number(value)
  return Number.isFinite(number) ? number : fallback
}

function asInt(value: unknown, fallback: number, min: number, max: number): number {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(number)))
}

function pickStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  for (const item of value) {
    if (typeof item === 'string' && item.trim() !== '' && !out.includes(item.trim())) out.push(item.trim())
  }
  return out
}

const SCHEMA_DEFAULTS = buildDefaultSettings()

export const DEFAULT_EMBEDDING = {
  ...SCHEMA_DEFAULTS.embedding,
  normalized: undefined as boolean | undefined,
}

export const DEFAULT_LLM = {
  ...SCHEMA_DEFAULTS.llm,
}

export const DEFAULT_SETTINGS = {
  ...SCHEMA_DEFAULTS,
  admissionControl: {} as Record<string, any>,
  extractionPolicy: {} as Record<string, any>,
  workspaceBoundary: {} as Record<string, any>,
  embedding: DEFAULT_EMBEDDING,
  retrieval: {} as Record<string, any>,
  llm: DEFAULT_LLM,
  decay: {} as Record<string, any>,
  tier: {} as Record<string, number>,
}

export interface NormalizedEmbedding {
  mode: 'auto' | 'openai-compatible' | 'local'
  provider: string
  apiKey: string
  apiKeyEnv: string
  baseURL: string
  model: string
  dimensions: number
  requestDimensions: number
  taskQuery: string
  taskPassage: string
  normalized: boolean | undefined
  maxInputChars: number
  omitDimensions: boolean
  chunking: boolean
  clientTimeoutMs: number
}

export interface NormalizedLlm {
  mode: 'dsh' | 'openai'
  provider: string
  model: string
  reasoningEffort: string
  temperature: number
  maxOutputTokens: number
  timeoutMs: number
  apiKey: string
  apiKeyEnv: string
  baseURL: string
}

export function normalizeEmbedding(raw: unknown): NormalizedEmbedding {
  const value = isObject(raw) ? raw : {}
  const mode: NormalizedEmbedding['mode'] =
    value.mode === 'openai-compatible' || value.mode === 'local' ? value.mode : 'auto'
  return {
    mode,
    provider: asString(value.provider, 'auto').toLowerCase(),
    apiKey: asString(value.apiKey),
    apiKeyEnv: asString(value.apiKeyEnv),
    baseURL: asString(value.baseURL),
    model: asString(value.model),
    dimensions:
      value.dimensions === undefined || value.dimensions === null || value.dimensions === ''
        ? 0
        : asInt(value.dimensions, 0, 1, 65536),
    requestDimensions:
      value.requestDimensions === undefined || value.requestDimensions === null || value.requestDimensions === ''
        ? 0
        : asInt(value.requestDimensions, 0, 1, 65536),
    taskQuery: asString(value.taskQuery),
    taskPassage: asString(value.taskPassage),
    normalized: typeof value.normalized === 'boolean' ? value.normalized : undefined,
    maxInputChars: value.maxInputChars === undefined ? 0 : asInt(value.maxInputChars, 0, 0, 1000000),
    omitDimensions: asBool(value.omitDimensions, false),
    chunking: asBool(value.chunking, true),
    clientTimeoutMs: asInt(value.clientTimeoutMs, 30000, 1000, 600000),
  }
}

export function normalizeLlm(raw: unknown): NormalizedLlm {
  const value = isObject(raw) ? raw : {}
  const mode: NormalizedLlm['mode'] = value.mode === 'openai' ? 'openai' : 'dsh'
  return {
    mode,
    provider: asString(value.provider),
    model: asString(value.model),
    reasoningEffort: asString(value.reasoningEffort),
    temperature: asNumber(value.temperature, 0.2),
    maxOutputTokens: asInt(value.maxOutputTokens, 2000, 64, 64000),
    timeoutMs: asInt(value.timeoutMs, 60000, 1000, 600000),
    apiKey: asString(value.apiKey),
    apiKeyEnv: asString(value.apiKeyEnv),
    baseURL: asString(value.baseURL),
  }
}

/** Keys forwarded to upstream normalizeRetrievalConfig(). */
export const RETRIEVAL_KEYS = [
  'mode',
  'vectorWeight',
  'bm25Weight',
  'queryExpansion',
  'minScore',
  'rerank',
  'candidatePoolSize',
  'recencyHalfLifeDays',
  'recencyWeight',
  'filterNoise',
  'rerankApiKey',
  'rerankApiKeyEnv',
  'rerankModel',
  'rerankEndpoint',
  'rerankProvider',
  'rerankTimeoutMs',
  'lengthNormAnchor',
  'hardMinScore',
  'timeDecayHalfLifeDays',
  'reinforcementFactor',
  'maxHalfLifeMultiplier',
  'tagPrefixes',
  'neighborEnrichment',
  'disableNativeCosine',
] as const

/** Numeric overrides accepted by upstream createTierManager(). */
export const TIER_KEYS = [
  'coreAccessThreshold',
  'coreCompositeThreshold',
  'coreImportanceThreshold',
  'peripheralCompositeThreshold',
  'peripheralAgeDays',
  'workingAccessThreshold',
  'workingCompositeThreshold',
] as const

export function normalizeTier(raw: unknown): Record<string, number> {
  const value = isObject(raw) ? raw : {}
  const out: Record<string, number> = {}
  for (const key of TIER_KEYS) {
    if (value[key] === undefined) continue
    const number = Number(value[key])
    if (Number.isFinite(number)) out[key] = number
  }
  return out
}

export function normalizeRetrieval(raw: unknown): Record<string, any> {
  const value = isObject(raw) ? raw : {}
  const out: Record<string, any> = {}
  for (const key of RETRIEVAL_KEYS) {
    if (value[key] !== undefined) out[key] = value[key]
  }
  return out
}

const ADMISSION_PRESETS = ['conservative', 'balanced', 'aggressive']
const EXTRACTION_MODES = ['full', 'episodic-only', 'none']

export function normalizeAdmissionControl(raw: unknown): Record<string, any> {
  const value = isObject(raw) ? raw : {}
  const out: Record<string, any> = {}
  if (typeof value.enabled === 'boolean') out.enabled = value.enabled
  if (ADMISSION_PRESETS.includes(value.preset)) out.preset = value.preset
  if (['standalone', 'off', 'batch'].includes(value.utilityMode)) out.utilityMode = value.utilityMode
  if (isObject(value.weights)) out.weights = { ...value.weights }
  for (const key of ['rejectThreshold', 'admitThreshold', 'utilityVetoThreshold']) {
    if (value[key] !== undefined && Number.isFinite(Number(value[key]))) out[key] = Number(value[key])
  }
  if (value.noveltyCandidatePoolSize !== undefined && Number.isFinite(Number(value.noveltyCandidatePoolSize))) {
    out.noveltyCandidatePoolSize = Number(value.noveltyCandidatePoolSize)
  }
  if (isObject(value.recency)) out.recency = { ...value.recency }
  if (isObject(value.typePriors)) out.typePriors = { ...value.typePriors }
  if (typeof value.auditMetadata === 'boolean') out.auditMetadata = value.auditMetadata
  if (typeof value.persistRejectedAudits === 'boolean') out.persistRejectedAudits = value.persistRejectedAudits
  if (typeof value.rejectedAuditFilePath === 'string' && value.rejectedAuditFilePath.trim() !== '') {
    out.rejectedAuditFilePath = value.rejectedAuditFilePath.trim()
  }
  if (typeof value.model === 'string' && value.model.trim() !== '') out.model = value.model.trim()
  return out
}

export function normalizeExtractionPolicy(raw: unknown): Record<string, string> {
  const value = isObject(raw) ? raw : {}
  const out: Record<string, string> = {}
  for (const [glob, mode] of Object.entries(value)) {
    if (typeof glob === 'string' && glob.trim() !== '' && EXTRACTION_MODES.includes(mode)) {
      out[glob.trim()] = mode
    }
  }
  return out
}

export function normalizeExtractionThrottle(raw: unknown): { maxExtractionsPerHour: number } {
  const value = isObject(raw) ? raw : {}
  return {
    maxExtractionsPerHour: asInt(value.maxExtractionsPerHour, 30, 1, 10000),
  }
}

export function normalizeWorkspaceBoundary(raw: unknown): Record<string, any> {
  const value = isObject(raw) ? raw : {}
  const out: Record<string, any> = {}
  if (isObject(value.userMdExclusive)) out.userMdExclusive = { ...value.userMdExclusive }
  return out
}

export function normalizeCanonicalCorpus(raw: unknown) {
  const value = isObject(raw) ? raw : {}
  return {
    enabled: value.enabled === true,
    workspaces: pickStringArray(value.workspaces),
    syncOnSearch: asBool(value.syncOnSearch, true),
    syncIntervalMs: asInt(value.syncIntervalMs, 60000, 0, 86400000),
    includeMemoryDir: asBool(value.includeMemoryDir, true),
    includeSessionTranscripts: false,
    includeDreamingArtifacts: asBool(value.includeDreamingArtifacts, false),
    maxFileBytes: asInt(value.maxFileBytes, 512 * 1024, 1024, 32 * 1024 * 1024),
  }
}

export function normalizeSessionMemory(raw: unknown): { enabled: boolean } {
  const value = isObject(raw) ? raw : {}
  return { enabled: value.enabled === true }
}

export function normalizeMemoryReflection(raw: unknown) {
  const value = isObject(raw) ? raw : {}
  return {
    enabled: value.enabled === true,
    onSessionEnd: asBool(value.onSessionEnd, true),
    maxInputChars: asInt(value.maxInputChars, 8000, 500, 200000),
  }
}

export function normalizeDreaming(raw: unknown): Record<string, any> & { enabled: boolean; autoIntervalMinutes: number } {
  const value = isObject(raw) ? raw : {}
  const out: Record<string, any> = { ...value }
  out.enabled = value.enabled === true
  out.autoIntervalMinutes = asInt(value.autoIntervalMinutes, 0, 0, 10080)
  if (isObject(value.phases)) {
    out.phases = { ...value.phases }
    for (const phase of ['light', 'deep', 'rem']) {
      if (isObject(value.phases[phase])) out.phases[phase] = { ...value.phases[phase] }
    }
  }
  return out as Record<string, any> & { enabled: boolean; autoIntervalMinutes: number }
}

export function normalizeSelfImprovement(raw: unknown): { enabled: boolean; maxEntries: number } {
  const value = isObject(raw) ? raw : {}
  return {
    enabled: asBool(value.enabled, true),
    maxEntries: asInt(value.maxEntries, 500, 10, 5000),
  }
}

export function resolveSettings(rawConfig?: unknown) {
  const raw = isObject(rawConfig) ? rawConfig : {}
  const embedding = normalizeEmbedding(raw.embedding)
  const llm = normalizeLlm(raw.llm)
  const retrieval = normalizeRetrieval(raw.retrieval)

  return {
    dbPath: asString(raw.dbPath) || DEFAULT_SETTINGS.dbPath,
    scope: asString(raw.scope) || DEFAULT_SETTINGS.scope,
    scopeMode: (raw.scopeMode === 'agent' ? 'agent' : 'global') as 'global' | 'agent',
    allowedScopes: pickStringArray(raw.allowedScopes),
    autoCapture: asBool(raw.autoCapture, true),
    autoRecall: asBool(raw.autoRecall, true),
    smartExtraction: asBool(raw.smartExtraction, true),
    extractMinMessages: asInt(raw.extractMinMessages, 2, 1, 50),
    extractMaxChars: asInt(raw.extractMaxChars, 8000, 500, 100000),
    captureAssistant: asBool(raw.captureAssistant, false),
    captureMaxChars: asInt(raw.captureMaxChars, 4000, 100, 100000),
    autoRecallMaxItems: asInt(raw.autoRecallMaxItems, 3, 1, 20),
    autoRecallMaxChars: asInt(raw.autoRecallMaxChars, 2000, 200, 20000),
    autoRecallPerItemMaxChars: asInt(raw.autoRecallPerItemMaxChars, 500, 60, 4000),
    autoRecallTimeoutMs: asInt(raw.autoRecallTimeoutMs, 5000, 200, 60000),
    autoRecallMinLength: asInt(raw.autoRecallMinLength, 0, 0, 200),
    enableManagementTools: asBool(raw.enableManagementTools, true),
    defaultImportance: asNumber(raw.defaultImportance, 0.6),
    tierMaintenance: asBool(raw.tierMaintenance, true),
    tierMaintenanceOnAutoRecall: asBool(raw.tierMaintenanceOnAutoRecall, false),
    noisePrototypes: asBool(raw.noisePrototypes, true),
    manualEchoGuard: asBool(raw.manualEchoGuard, true),
    admissionControl: normalizeAdmissionControl(raw.admissionControl),
    extractionPolicy: normalizeExtractionPolicy(raw.extractionPolicy),
    extractionThrottle: normalizeExtractionThrottle(raw.extractionThrottle),
    workspaceBoundary: normalizeWorkspaceBoundary(raw.workspaceBoundary),
    canonicalCorpus: normalizeCanonicalCorpus(raw.canonicalCorpus),
    sessionMemory: normalizeSessionMemory(raw.sessionMemory),
    memoryReflection: normalizeMemoryReflection(raw.memoryReflection),
    dreaming: normalizeDreaming(raw.dreaming),
    selfImprovement: normalizeSelfImprovement(raw.selfImprovement),
    embedding,
    retrieval,
    explicitRetrievalKeys: Object.keys(retrieval),
    llm,
    decay: isObject(raw.decay) ? { ...raw.decay } : {},
    tier: normalizeTier(raw.tier),
  }
}

export type ResolvedSettings = ReturnType<typeof resolveSettings>

export function resolveDbPath(dbPath?: string): string {
  let value = String(dbPath || DEFAULT_SETTINGS.dbPath).trim()
  if (value === '~') value = os.homedir()
  else if (value.startsWith('~/') || value.startsWith('~\\')) value = path.join(os.homedir(), value.slice(2))
  return path.resolve(value)
}

export function expandEnvVars<T>(value: T, env: NodeJS.ProcessEnv = process.env): T {
  if (typeof value !== 'string') return value
  return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (match, name) => {
    const resolved = env[name]
    return typeof resolved === 'string' ? resolved : match
  }) as unknown as T
}

export function clampLimit(value: unknown, fallback = 5): number {
  return asInt(value, fallback, 1, 20)
}

export function clampImportance01(value: unknown, fallback = 0.6): number {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(1, Math.max(0, number))
}
