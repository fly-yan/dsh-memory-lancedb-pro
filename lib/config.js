/**
 * Plugin configuration for the DSH port of memory-lancedb-pro.
 *
 * Upstream config (openclaw.plugin.json) is much broader than what the DSH
 * adapter implements. This module keeps the same field names for the parts
 * that are actually wired, validates every value, and documents the v0.1
 * subset in README.md.
 */

import os from 'node:os'
import path from 'node:path'

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function asString(value, fallback = '') {
  return typeof value === 'string' ? value.trim() : fallback
}

function asBool(value, fallback) {
  return typeof value === 'boolean' ? value : fallback
}

function asNumber(value, fallback) {
  const number = Number(value)
  return Number.isFinite(number) ? number : fallback
}

function asInt(value, fallback, min, max) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(number)))
}

function pickStringArray(value) {
  if (!Array.isArray(value)) return []
  const out = []
  for (const item of value) {
    if (typeof item === 'string' && item.trim() !== '' && !out.includes(item.trim())) out.push(item.trim())
  }
  return out
}

export const DEFAULT_EMBEDDING = {
  mode: 'auto', // 'auto' | 'openai-compatible' | 'local'
  provider: 'openai-compatible',
  apiKey: '',
  apiKeyEnv: '',
  baseURL: '',
  model: 'text-embedding-3-small',
  dimensions: 0,
  requestDimensions: 0,
  taskQuery: '',
  taskPassage: '',
  normalized: undefined,
  maxInputChars: 0,
  omitDimensions: false,
  chunking: true,
  clientTimeoutMs: 30000,
}

export const DEFAULT_LLM = {
  mode: 'dsh', // 'dsh' (ctx.llm.stream) | 'openai' (direct OpenAI-compatible)
  provider: '',
  model: '',
  reasoningEffort: '',
  temperature: 0.2,
  maxOutputTokens: 2000,
  timeoutMs: 60000,
  apiKey: '',
  apiKeyEnv: '',
  baseURL: '',
}

export const DEFAULT_SETTINGS = {
  dbPath: '~/.dsh/memory-lancedb-pro',
  scope: 'global',
  scopeMode: 'global', // 'global' | 'agent'
  allowedScopes: [],
  autoCapture: true,
  autoRecall: true,
  smartExtraction: true,
  extractMinMessages: 2,
  extractMaxChars: 8000,
  captureAssistant: false,
  captureMaxChars: 4000,
  autoRecallMaxItems: 3,
  autoRecallMaxChars: 2000,
  autoRecallPerItemMaxChars: 500,
  autoRecallTimeoutMs: 5000,
  autoRecallMinLength: 0,
  enableManagementTools: true,
  defaultImportance: 0.6,
  tierMaintenance: true,
  tierMaintenanceOnAutoRecall: false,
  // P2 write governance
  noisePrototypes: true,
  manualEchoGuard: true,
  admissionControl: {},
  extractionPolicy: {},
  extractionThrottle: { maxExtractionsPerHour: 30 },
  workspaceBoundary: {},
  embedding: DEFAULT_EMBEDDING,
  retrieval: {},
  llm: DEFAULT_LLM,
  decay: {},
  tier: {},
}

export function normalizeEmbedding(raw) {
  const value = isObject(raw) ? raw : {}
  const mode = ['auto', 'openai-compatible', 'local'].includes(value.mode) ? value.mode : 'auto'
  return {
    mode,
    provider: asString(value.provider, 'openai-compatible'),
    apiKey: asString(value.apiKey),
    apiKeyEnv: asString(value.apiKeyEnv),
    baseURL: asString(value.baseURL),
    model: asString(value.model, 'text-embedding-3-small'),
    dimensions: value.dimensions === undefined || value.dimensions === null || value.dimensions === ''
      ? 0
      : asInt(value.dimensions, 0, 1, 65536),
    requestDimensions: value.requestDimensions === undefined || value.requestDimensions === null || value.requestDimensions === ''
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

export function normalizeLlm(raw) {
  const value = isObject(raw) ? raw : {}
  const mode = value.mode === 'openai' ? 'openai' : 'dsh'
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
]

/** Numeric overrides accepted by upstream createTierManager(). */
export const TIER_KEYS = [
  'coreAccessThreshold',
  'coreCompositeThreshold',
  'coreImportanceThreshold',
  'peripheralCompositeThreshold',
  'peripheralAgeDays',
  'workingAccessThreshold',
  'workingCompositeThreshold',
]

export function normalizeTier(raw) {
  const value = isObject(raw) ? raw : {}
  const out = {}
  for (const key of TIER_KEYS) {
    if (value[key] === undefined) continue
    const number = Number(value[key])
    if (Number.isFinite(number)) out[key] = number
  }
  return out
}

export function normalizeRetrieval(raw) {
  const value = isObject(raw) ? raw : {}
  const out = {}
  for (const key of RETRIEVAL_KEYS) {
    if (value[key] !== undefined) out[key] = value[key]
  }
  return out
}

const ADMISSION_PRESETS = ['conservative', 'balanced', 'aggressive']
const EXTRACTION_MODES = ['full', 'episodic-only', 'none']

/** Keep only admissionControl keys that upstream understands; defaults apply there. */
export function normalizeAdmissionControl(raw) {
  const value = isObject(raw) ? raw : {}
  const out = {}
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

/** scope/glob -> 'full' | 'episodic-only' | 'none' */
export function normalizeExtractionPolicy(raw) {
  const value = isObject(raw) ? raw : {}
  const out = {}
  for (const [glob, mode] of Object.entries(value)) {
    if (typeof glob === 'string' && glob.trim() !== '' && EXTRACTION_MODES.includes(mode)) {
      out[glob.trim()] = mode
    }
  }
  return out
}

export function normalizeExtractionThrottle(raw) {
  const value = isObject(raw) ? raw : {}
  return {
    maxExtractionsPerHour: asInt(value.maxExtractionsPerHour, 30, 1, 10000),
  }
}

/** Pass-through with a light shape check for workspaceBoundary.userMdExclusive. */
export function normalizeWorkspaceBoundary(raw) {
  const value = isObject(raw) ? raw : {}
  const out = {}
  if (isObject(value.userMdExclusive)) out.userMdExclusive = { ...value.userMdExclusive }
  return out
}

export function resolveSettings(rawConfig) {
  const raw = isObject(rawConfig) ? rawConfig : {}
  const embedding = normalizeEmbedding(raw.embedding)
  const llm = normalizeLlm(raw.llm)
  const retrieval = normalizeRetrieval(raw.retrieval)

  return {
    dbPath: asString(raw.dbPath) || DEFAULT_SETTINGS.dbPath,
    scope: asString(raw.scope) || DEFAULT_SETTINGS.scope,
    scopeMode: raw.scopeMode === 'agent' ? 'agent' : 'global',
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
    // P0: tier promotion/demotion after manual recall, and whether the
    // auto-recall path also records access + evaluates tiers (off by default).
    tierMaintenance: asBool(raw.tierMaintenance, true),
    tierMaintenanceOnAutoRecall: asBool(raw.tierMaintenanceOnAutoRecall, false),
    noisePrototypes: asBool(raw.noisePrototypes, true),
    manualEchoGuard: asBool(raw.manualEchoGuard, true),
    admissionControl: normalizeAdmissionControl(raw.admissionControl),
    extractionPolicy: normalizeExtractionPolicy(raw.extractionPolicy),
    extractionThrottle: normalizeExtractionThrottle(raw.extractionThrottle),
    workspaceBoundary: normalizeWorkspaceBoundary(raw.workspaceBoundary),
    embedding,
    retrieval,
    explicitRetrievalKeys: Object.keys(retrieval),
    llm,
    decay: isObject(raw.decay) ? { ...raw.decay } : {},
    tier: normalizeTier(raw.tier),
  }
}

/**
 * Resolve a configured path: `~` expands to the user's home; relative paths
 * are resolved against the current working directory.
 */
export function resolveDbPath(dbPath) {
  let value = String(dbPath || DEFAULT_SETTINGS.dbPath).trim()
  if (value === '~') value = os.homedir()
  else if (value.startsWith('~/') || value.startsWith('~\\')) value = path.join(os.homedir(), value.slice(2))
  return path.resolve(value)
}

/** Expand ${ENV_VAR} placeholders inside a config string. */
export function expandEnvVars(value, env = process.env) {
  if (typeof value !== 'string') return value
  return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (match, name) => {
    const resolved = env[name]
    return typeof resolved === 'string' ? resolved : match
  })
}

export function clampLimit(value, fallback = 5) {
  return asInt(value, fallback, 1, 20)
}

export function clampImportance01(value, fallback = 0.6) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(1, Math.max(0, number))
}
