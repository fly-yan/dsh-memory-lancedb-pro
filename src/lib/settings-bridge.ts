/**
 * P4-UI: Host-side JSON bridge for the memory settings page.
 *
 * Uses the single-source CONFIG_SCHEMA from src/config/schema.ts for defaults,
 * strict patch validation, and nested-object merging.
 */

import type { IncomingMessage, ServerResponse } from 'node:http'

import {
  CONFIG_SCHEMA,
  buildDefaultSettings,
  validateConfigPatch as schemaValidateConfigPatch,
  type SchemaNode,
} from '../config/schema.js'
import type { DshContext, DshLogger, DshProfileEntry, DshWebRoute } from '../types/dsh-host.js'
import type { ResolvedSettings } from './config.js'
import { listEmbeddingPresets } from './embedding-presets.js'
import type { MemoryService } from './service.js'

const BRIDGE_PREFIX = '/api/memory-lancedb-pro-settings'
const MAX_BODY_BYTES = 256 * 1024

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function validateConfigPatch(patch: unknown): { ok: true } | { ok: false; error: string } {
  return schemaValidateConfigPatch(patch)
}

/** Merge a validated patch into the entry's current raw config. Nested objects merge by key; arrays replace. */
export function mergeConfig(
  current: Record<string, unknown> | undefined,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  const base = isPlainObject(current) ? current : {}
  const result: Record<string, unknown> = { ...base }
  const schema = CONFIG_SCHEMA as Record<string, SchemaNode>
  for (const [key, value] of Object.entries(patch)) {
    const spec = schema[key]
    if (spec && spec.type === 'object' && isPlainObject(value)) {
      const existing = isPlainObject(base[key]) ? (base[key] as Record<string, unknown>) : {}
      const merged: Record<string, unknown> = { ...existing }
      for (const [childKey, childValue] of Object.entries(value)) {
        if (childValue === undefined) continue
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

function redactSettings(settings: ResolvedSettings): Record<string, unknown> {
  const copy = JSON.parse(JSON.stringify(settings))
  copy.embedding.apiKey = ''
  copy.embedding.apiKeySet = Boolean(settings.embedding?.apiKey)
  copy.llm.apiKey = ''
  copy.llm.apiKeySet = Boolean(settings.llm?.apiKey)
  if (copy.retrieval) {
    copy.retrieval.rerankApiKey = ''
    copy.retrieval.rerankApiKeySet = Boolean(settings.retrieval?.rerankApiKey)
  }
  delete copy.explicitRetrievalKeys
  return copy
}

export interface DescribeSettingsOptions {
  service: MemoryService
  settings: ResolvedSettings
  writable?: boolean
  writableReason?: string
}

/** Shape the value sent to the page: editable effective settings + runtime status. */
export async function describeSettings({ service, settings, writable, writableReason }: DescribeSettingsOptions) {
  let status: Record<string, unknown> | null = null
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
    defaults: buildDefaultSettings(),
    embeddingPresets: listEmbeddingPresets(),
    status,
  }
}

function writeJson(res: ServerResponse, statusCode: number, body: Record<string, unknown>): void {
  try {
    res.writeHead(statusCode, { 'content-type': 'application/json; charset=utf-8', 'referrer-policy': 'no-referrer' })
    res.end(JSON.stringify(body))
  } catch {
    /* response already gone */
  }
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buf.length
    if (size > MAX_BODY_BYTES) return undefined
    chunks.push(buf)
  }
  if (size === 0) return {}
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    return undefined
  }
}

function isLoopbackAddress(address: string | undefined): boolean {
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'
}

function guard(req: IncomingMessage, res: ServerResponse, ctx: DshContext): boolean {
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

export interface BuildSettingsRoutesOptions {
  ctx: DshContext
  service: MemoryService
  settings: ResolvedSettings
  entry?: DshProfileEntry
  log?: DshLogger
  prefix?: string
}

export function buildSettingsRoutes({
  ctx,
  service,
  settings,
  entry,
  log,
  prefix = BRIDGE_PREFIX,
}: BuildSettingsRoutesOptions): DshWebRoute[] {
  const describe = {
    path: `${prefix}/describe`,
    handler: async (req: IncomingMessage, res: ServerResponse) => {
      if (!guard(req, res, ctx)) return
      try {
        let editor
        let writableReason = ''
        try {
          editor = typeof ctx.get === 'function' ? ctx.get('configEditor') : undefined
        } catch {
          editor = undefined
        }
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
    },
  }

  const save = {
    path: `${prefix}/save`,
    handler: async (req: IncomingMessage, res: ServerResponse) => {
      if (!guard(req, res, ctx)) return
      let editor
      try {
        editor = typeof ctx.get === 'function' ? ctx.get('configEditor') : undefined
      } catch {
        editor = undefined
      }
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
        await editor.edit(entry, (current) => mergeConfig(current, patch as Record<string, unknown>))
        writeJson(res, 200, { ok: true, value: { saved: true } })
      } catch (error) {
        log?.warn?.(`[memory-lancedb-pro] settings save failed: ${errorMessage(error)}`)
        writeJson(res, 500, { ok: false, code: 'save-failed', error: errorMessage(error) })
      }
    },
  }

  return [
    { kind: 'exact', path: describe.path, handler: describe.handler },
    { kind: 'exact', path: save.path, handler: save.handler },
  ]
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function registerSettingsBridge(
  ctx: DshContext,
  options: Omit<BuildSettingsRoutesOptions, 'ctx'>,
): boolean {
  if (typeof ctx.inject !== 'function') return false
  try {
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
