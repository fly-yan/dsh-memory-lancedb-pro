/**
 * P4-UI: Host-side JSON bridge for the memory settings page.
 *
 * The client UI (client.js) cannot read the profile entry config directly, so
 * this module exposes two authenticated POST endpoints on DSH's webServer:
 *
 *   POST /api/memory-lancedb-pro-settings/describe  -> { ok, value }
 *   POST /api/memory-lancedb-pro-settings/save      -> { ok, value|message }
 *
 * Auth mirrors dsh-free-search's bridge: same-origin check + DSH connection
 * admission. Writes go through ctx.configEditor.edit(entry, change), never by
 * rewriting the profile's cordis.patch.yml ourselves.
 */

import path from 'node:path'
import { listEmbeddingPresets } from './embedding-presets.js'

const BRIDGE_PREFIX = '/api/memory-lancedb-pro-settings'
const MAX_BODY_BYTES = 256 * 1024

const DEFAULTS = {
  dbPath: '~/.dsh/memory-lancedb-pro',
  scope: 'global',
  scopeMode: 'global',
  allowedScopes: [],
  autoCapture: true,
  autoRecall: true,
  smartExtraction: true,
  enableManagementTools: true,
  extractMinMessages: 2,
  extractMaxChars: 8000,
  captureAssistant: false,
  captureMaxChars: 4000,
  autoRecallMaxItems: 3,
  autoRecallMaxChars: 2000,
  autoRecallPerItemMaxChars: 500,
  autoRecallTimeoutMs: 5000,
  tierMaintenance: true,
  tierMaintenanceOnAutoRecall: false,
  noisePrototypes: true,
  manualEchoGuard: true,
  defaultImportance: 0.6,
  embedding: { mode: 'auto', baseURL: '', model: 'text-embedding-3-small', dimensions: 0, apiKeyEnv: '' },
  llm: { mode: 'dsh', provider: '', model: '', reasoningEffort: '' },
  retrieval: { rerank: 'lightweight' },
  admissionControl: { enabled: false, preset: 'balanced', utilityMode: 'standalone', persistRejectedAudits: false },
  extractionThrottle: { maxExtractionsPerHour: 30 },
  canonicalCorpus: { enabled: false, workspaces: [], syncIntervalMs: 60000, syncOnSearch: true, includeMemoryDir: true },
  sessionMemory: { enabled: false },
  memoryReflection: { enabled: false, onSessionEnd: true, maxInputChars: 8000 },
  dreaming: { enabled: false, autoIntervalMinutes: 0 },
  selfImprovement: { enabled: true, maxEntries: 500 },
}

// Patch validation schema. 'string[]' and enum lists are validated; nested
// objects only accept listed keys (unknown keys are rejected, not stripped,
// so a UI typo or an unknown field is reported instead of silently dropped).
const SCHEMA = {
  dbPath: { type: 'string' },
  scope: { type: 'string' },
  scopeMode: { type: 'enum', values: ['global', 'agent'] },
  allowedScopes: { type: 'string[]' },
  autoCapture: { type: 'boolean' },
  autoRecall: { type: 'boolean' },
  smartExtraction: { type: 'boolean' },
  enableManagementTools: { type: 'boolean' },
  extractMinMessages: { type: 'int' },
  extractMaxChars: { type: 'int' },
  captureAssistant: { type: 'boolean' },
  captureMaxChars: { type: 'int' },
  autoRecallMaxItems: { type: 'int' },
  autoRecallMaxChars: { type: 'int' },
  autoRecallPerItemMaxChars: { type: 'int' },
  autoRecallTimeoutMs: { type: 'int' },
  tierMaintenance: { type: 'boolean' },
  tierMaintenanceOnAutoRecall: { type: 'boolean' },
  noisePrototypes: { type: 'boolean' },
  manualEchoGuard: { type: 'boolean' },
  defaultImportance: { type: 'number' },
  embedding: { type: 'object', fields: {
    provider: { type: 'string' },
    mode: { type: 'enum', values: ['auto', 'openai-compatible', 'local'] },
    baseURL: { type: 'string' },
    model: { type: 'string' },
    dimensions: { type: 'int' },
    requestDimensions: { type: 'int' },
    apiKeyEnv: { type: 'string' },
    apiKey: { type: 'secret' },
    taskQuery: { type: 'string' },
    taskPassage: { type: 'string' },
  } },
  llm: { type: 'object', fields: {
    mode: { type: 'enum', values: ['dsh', 'openai'] },
    provider: { type: 'string' },
    model: { type: 'string' },
    reasoningEffort: { type: 'string' },
    baseURL: { type: 'string' },
    apiKeyEnv: { type: 'string' },
    apiKey: { type: 'secret' },
  } },
  retrieval: { type: 'object', fields: {
    mode: { type: 'enum', values: ['hybrid', 'vector'] },
    rerank: { type: 'enum', values: ['lightweight', 'cross-encoder', 'none'] },
    rerankProvider: { type: 'string' },
    rerankEndpoint: { type: 'string' },
    rerankModel: { type: 'string' },
    rerankApiKeyEnv: { type: 'string' },
    rerankApiKey: { type: 'secret' },
    vectorWeight: { type: 'number' },
    bm25Weight: { type: 'number' },
    minScore: { type: 'number' },
    hardMinScore: { type: 'number' },
    candidatePoolSize: { type: 'int' },
    recencyWeight: { type: 'number' },
    timeDecayHalfLifeDays: { type: 'number' },
  } },
  admissionControl: { type: 'object', fields: {
    enabled: { type: 'boolean' },
    preset: { type: 'enum', values: ['conservative', 'balanced', 'aggressive'] },
    utilityMode: { type: 'enum', values: ['standalone', 'off', 'batch'] },
    persistRejectedAudits: { type: 'boolean' },
    rejectThreshold: { type: 'number' },
    admitThreshold: { type: 'number' },
    utilityVetoThreshold: { type: 'number' },
  } },
  extractionThrottle: { type: 'object', fields: { maxExtractionsPerHour: { type: 'int' } } },
  canonicalCorpus: { type: 'object', fields: {
    enabled: { type: 'boolean' },
    workspaces: { type: 'string[]' },
    syncIntervalMs: { type: 'int' },
    syncOnSearch: { type: 'boolean' },
    includeMemoryDir: { type: 'boolean' },
  } },
  sessionMemory: { type: 'object', fields: { enabled: { type: 'boolean' } } },
  memoryReflection: { type: 'object', fields: {
    enabled: { type: 'boolean' },
    onSessionEnd: { type: 'boolean' },
    maxInputChars: { type: 'int' },
  } },
  dreaming: { type: 'object', fields: { enabled: { type: 'boolean' }, autoIntervalMinutes: { type: 'int' } } },
  selfImprovement: { type: 'object', fields: { enabled: { type: 'boolean' }, maxEntries: { type: 'int' } } },
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function checkValue(value, spec, fieldPath) {
  switch (spec.type) {
    case 'string':
      if (typeof value !== 'string') return `${fieldPath} must be a string`
      return null
    case 'secret':
      if (typeof value !== 'string') return `${fieldPath} must be a string`
      return null
    case 'boolean':
      if (typeof value !== 'boolean') return `${fieldPath} must be true or false`
      return null
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value)) return `${fieldPath} must be a finite number`
      return null
    case 'int':
      if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value) || value < 0) {
        return `${fieldPath} must be a non-negative integer`
      }
      return null
    case 'enum':
      if (!spec.values.includes(value)) return `${fieldPath} must be one of: ${spec.values.join(', ')}`
      return null
    case 'string[]':
      if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) return `${fieldPath} must be an array of strings`
      return null
    default:
      return `${fieldPath} has an unsupported schema type`
  }
}

/**
 * Validate a config patch (only listed keys allowed). Returns { ok, error? }.
 * Secrets may be provided as non-empty strings; empty secret means "leave as is".
 */
export function validateConfigPatch(patch) {
  if (!isPlainObject(patch)) return { ok: false, error: 'config patch must be a JSON object' }
  for (const [key, value] of Object.entries(patch)) {
    const spec = SCHEMA[key]
    if (!spec) return { ok: false, error: `unknown config field: ${key}` }
    if (spec.type === 'object') {
      if (!isPlainObject(value)) return { ok: false, error: `${key} must be an object` }
      for (const [childKey, childValue] of Object.entries(value)) {
        const childSpec = spec.fields[childKey]
        if (!childSpec) return { ok: false, error: `unknown config field: ${key}.${childKey}` }
        if (childSpec.type === 'secret' && childValue === '') continue
        const problem = checkValue(childValue, childSpec, `${key}.${childKey}`)
        if (problem) return { ok: false, error: problem }
      }
      continue
    }
    const problem = checkValue(value, spec, key)
    if (problem) return { ok: false, error: problem }
  }
  return { ok: true }
}

/** Merge a validated patch into the entry's current raw config. Nested objects merge by key; arrays replace. */
export function mergeConfig(current, patch) {
  const base = isPlainObject(current) ? current : {}
  const result = { ...base }
  for (const [key, value] of Object.entries(patch)) {
    const spec = SCHEMA[key]
    if (spec && spec.type === 'object' && isPlainObject(value)) {
      const existing = isPlainObject(base[key]) ? base[key] : {}
      const merged = { ...existing }
      for (const [childKey, childValue] of Object.entries(value)) {
        if (childValue === undefined) continue
        // An empty secret means the UI left the masked field blank.
        if (spec.fields[childKey]?.type === 'secret' && childValue === '') continue
        merged[childKey] = childValue
      }
      result[key] = merged
    } else if (value !== undefined) {
      result[key] = value
    }
  }
  return result
}

function redactSettings(settings) {
  const copy = JSON.parse(JSON.stringify(settings))
  copy.embedding.apiKey = ''
  copy.embedding.apiKeySet = Boolean(settings.embedding?.apiKey)
  copy.llm.apiKey = ''
  copy.llm.apiKeySet = Boolean(settings.llm?.apiKey)
  if (copy.retrieval) {
    copy.retrieval.rerankApiKey = ''
    copy.retrieval.rerankApiKeySet = Boolean(settings.retrieval?.rerankApiKey)
  }
  // Display-only flags / derived fields are not part of the editable config.
  delete copy.explicitRetrievalKeys
  return copy
}

/** Shape the value sent to the page: editable effective settings + runtime status. */
export async function describeSettings({ service, settings, writable, writableReason }) {
  let status = null
  try {
    if (service.store) {
      const stats = await service.stats()
      status = {
        dbPath: stats.dbPath,
        embedding: stats.embedding,
        embeddingModel: stats.embeddingModel,
        embeddingProvider: stats.embeddingProvider,
        vectorDim: stats.vectorDim,
        totalCount: stats.totalCount,
        liveCount: stats.liveCount,
        scopeCounts: stats.scopeCounts,
        ftsAvailable: stats.fts?.available === true,
        smartExtraction: stats.smartExtraction,
        commandRegistered: stats.commandRegistered,
        tierMaintenance: stats.tierMaintenance,
        tierMaintenanceOnAutoRecall: stats.tierMaintenanceOnAutoRecall,
        lastRecall: stats.lastRecall,
      }
    }
  } catch {
    status = null
  }
  return {
    writable: writable === true,
    writableReason: writableReason || '',
    config: redactSettings(settings),
    defaults: DEFAULTS,
    embeddingPresets: listEmbeddingPresets(),
    status,
  }
}

function writeJson(res, statusCode, body) {
  try {
    res.writeHead(statusCode, { 'content-type': 'application/json; charset=utf-8', 'referrer-policy': 'no-referrer' })
    res.end(JSON.stringify(body))
  } catch {
    /* response already gone */
  }
}

async function readJsonBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY_BYTES) return undefined
    chunks.push(chunk)
  }
  if (size === 0) return {}
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    return undefined
  }
}

function isLoopbackAddress(address) {
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'
}

function guard(req, res, ctx) {
  if (req.method !== 'POST') {
    writeJson(res, 405, { ok: false, error: 'method not allowed' })
    return false
  }
  const host = req.headers.host
  if (typeof host !== 'string') {
    writeJson(res, 403, { ok: false, error: 'missing host header' })
    return false
  }
  if (req.headers['sec-fetch-site'] === 'cross-site') {
    writeJson(res, 403, { ok: false, error: 'cross-site request refused' })
    return false
  }
  const origin = req.headers.origin
  if (origin !== undefined) {
    try {
      if (new URL(origin).host !== host) {
        writeJson(res, 403, { ok: false, error: 'origin does not match host' })
        return false
      }
    } catch {
      writeJson(res, 403, { ok: false, error: 'invalid origin' })
      return false
    }
  }
  // Loopback bindings only accept requests from loopback peers.
  if (/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(host) && !isLoopbackAddress(req.socket?.remoteAddress)) {
    writeJson(res, 403, { ok: false, error: 'loopback bridge requires a loopback peer' })
    return false
  }
  let connection
  try {
    connection = typeof ctx.get === 'function' ? ctx.get('connection') : ctx.connection
  } catch {
    connection = undefined
  }
  if (!connection) {
    writeJson(res, 503, { ok: false, error: 'host admission service is unavailable' })
    return false
  }
  // `admit` is a class method on DSH's Connection service — it MUST be called
  // with the service as `this` (calling it unbound throws and every page load
  // fails with "host admission check failed").
  if (typeof connection.admit === 'function') {
    let admission
    try {
      admission = connection.admit.call(connection, req)
    } catch (error) {
      writeJson(res, 503, { ok: false, error: `host admission check failed: ${errorMessage(error)}` })
      return false
    }
    if (admission && typeof admission === 'object' && 'rejection' in admission) {
      const rejection = admission.rejection
      if (rejection !== undefined && rejection !== null) {
        writeJson(res, rejection || 403, { ok: false, error: 'host authentication required' })
        return false
      }
      return true
    }
    if (admission && typeof admission === 'object' && 'peer' in admission) return true
    writeJson(res, 503, { ok: false, error: 'host admission returned no decision' })
    return false
  }
  if (typeof connection.requestRejection === 'function') {
    let rejection
    try {
      rejection = connection.requestRejection.call(connection, req)
    } catch (error) {
      writeJson(res, 503, { ok: false, error: `host admission check failed: ${errorMessage(error)}` })
      return false
    }
    if (rejection !== undefined && rejection !== null) {
      writeJson(res, rejection || 403, { ok: false, error: 'host authentication required' })
      return false
    }
    return true
  }
  writeJson(res, 503, { ok: false, error: 'host admission service is unavailable' })
  return false
}

/**
 * Build route definitions for ctx.webServer.register(). Exposed for tests.
 */
export function buildSettingsRoutes({ ctx, service, settings, entry, log, prefix = BRIDGE_PREFIX }) {
  const describe = { path: `${prefix}/describe`, handler: async (req, res) => {
    if (!guard(req, res, ctx)) return
    try {
      let editor, writableReason = ''
      try { editor = typeof ctx.get === 'function' ? ctx.get('configEditor') : undefined } catch { editor = undefined }
      const writable = Boolean(entry && editor && typeof editor.edit === 'function')
      if (!writable) {
        writableReason = !entry
          ? '当前插件上下文未携带 profile entry，无法写入配置（请在 desktop profile 中通过 bundle 安装）'
          : '当前 profile 没有可用的 configEditor 服务，无法写入配置'
      }
      const value = await describeSettings({ service, settings, writable, writableReason })
      writeJson(res, 200, { ok: true, value })
    } catch (error) {
      log?.warn?.(`[memory-lancedb-pro] settings describe failed: ${errorMessage(error)}`)
      writeJson(res, 500, { ok: false, error: errorMessage(error) })
    }
  } }

  const save = { path: `${prefix}/save`, handler: async (req, res) => {
    if (!guard(req, res, ctx)) return
    let editor
    try { editor = typeof ctx.get === 'function' ? ctx.get('configEditor') : undefined } catch { editor = undefined }
    if (!entry || !editor || typeof editor.edit !== 'function') {
      writeJson(res, 409, { ok: false, code: 'not-writable', error: '当前 profile 无法写入配置（缺少 configEditor 或 entry）' })
      return
    }
    const body = await readJsonBody(req)
    if (body === undefined || !isPlainObject(body)) {
      writeJson(res, 400, { ok: false, code: 'bad-json', error: '请求体不是合法 JSON 对象' })
      return
    }
    const patch = body.config
    const validation = validateConfigPatch(patch)
    if (!validation.ok) {
      writeJson(res, 400, { ok: false, code: 'invalid-config', error: validation.error })
      return
    }
    try {
      await editor.edit(entry, (current) => mergeConfig(current, patch))
      writeJson(res, 200, { ok: true, value: { saved: true } })
    } catch (error) {
      log?.warn?.(`[memory-lancedb-pro] settings save failed: ${errorMessage(error)}`)
      writeJson(res, 500, { ok: false, code: 'save-failed', error: errorMessage(error) })
    }
  } }

  return [
    { kind: 'exact', path: describe.path, handler: describe.handler },
    { kind: 'exact', path: save.path, handler: save.handler },
  ]
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Register the bridge routes on DSH's webServer when available. Routes are
 * owned by the plugin fiber via ctx.effect, so disabling/reloading cleans them up.
 */
export function registerSettingsBridge(ctx, options) {
  if (typeof ctx.inject !== 'function') return false
  try {
    // Inject the services the bridge touches so `sctx.get(...)` resolves them
    // on the route's owning context (same pattern as dsh-free-search's bridge).
    // `connection.authentication` must be injected too: connection.admit()
    // reads the nested authentication service, and Cordis throws
    // 'cannot get property "connection.authentication" without inject'
    // when the context that resolved `connection` did not declare it
    // (same pattern dsh-free-search uses).
    ctx.inject(['webServer', 'connection', 'connection.authentication', 'configEditor'], (sctx) => {
      const webServer = typeof sctx.get === 'function' ? sctx.get('webServer') : sctx.webServer
      if (!webServer || typeof webServer.register !== 'function') return
      const routes = buildSettingsRoutes({ ctx: sctx, ...options })
      for (const route of routes) {
        const register = () => webServer.register(route)
        if (typeof sctx.effect === 'function') sctx.effect(register, `memory-lancedb-pro: ${route.path}`)
        else register()
      }
      options.log?.info?.(`[memory-lancedb-pro] settings bridge registered under ${BRIDGE_PREFIX}`)
    })
    return true
  } catch (error) {
    options.log?.warn?.(`[memory-lancedb-pro] settings bridge registration skipped: ${errorMessage(error)}`)
    return false
  }
}
