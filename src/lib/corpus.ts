/**
 * P3-1 Canonical corpus for DSH.
 */

import { CanonicalCorpusIndexer, parseCanonicalCorpusConfig } from '../../vendor/upstream/corpus-indexer.js'
import type { DshLogger } from '../types/dsh-host.js'
import { resolveDbPath } from './config.js'

const EMPTY_STATS = { documents: 0, chunks: 0, indexed: 0, skipped: 0, unchanged: 0, staleDeleted: 0, errors: [] as string[] }

export class CorpusService {
  readonly service: any
  readonly settings: any
  readonly log: DshLogger
  readonly enabled: boolean
  readonly workspaces: string[]
  readonly config: Record<string, any>
  lastSyncAt: number
  readonly indexer: any

  constructor({ service, settings, log }: { service: any; settings: any; log: DshLogger }) {
    this.service = service
    this.settings = settings
    this.log = log
    const raw = settings.canonicalCorpus || {}
    this.enabled = raw.enabled === true
    this.workspaces = (Array.isArray(raw.workspaces) && raw.workspaces.length > 0
      ? raw.workspaces
      : (this.enabled ? [process.cwd()] : [])
    ).map((workspace: unknown) => resolveDbPath(String(workspace)))
    this.config = parseCanonicalCorpusConfig({
      ...raw,
      enabled: this.enabled,
      includeSessionTranscripts: false,
    })
    this.lastSyncAt = 0
    this.indexer = new CanonicalCorpusIndexer({
      store: service.store,
      embedder: { embedPassage: (text: string) => service.embedder.embedPassage(text) },
      getConfig: () => this.config,
      getOpenClawConfig: () => ({
        agents: {
          defaults: { workspace: this.workspaces[0] },
          list: this.workspaces.map((workspace) => ({ id: 'main', workspace })),
        },
      }),
      log: (message: string) => this.log?.info?.(`[memory-lancedb-pro] corpus: ${message}`),
      warn: (message: string) => this.log?.warn?.(`[memory-lancedb-pro] corpus: ${message}`),
    })
  }

  status() {
    return {
      enabled: this.enabled,
      workspaces: this.workspaces,
      syncOnSearch: this.config.syncOnSearch,
      syncIntervalMs: this.config.syncIntervalMs,
      includeMemoryDir: this.config.includeMemoryDir,
      includeSessionTranscripts: false,
      lastSyncAt: this.lastSyncAt || null,
    }
  }

  async sync(options: { reason?: string; force?: boolean; signal?: AbortSignal } = {}) {
    if (!this.enabled) return { ...EMPTY_STATS }
    if (options.signal?.aborted) return { ...EMPTY_STATS }
    const result = await this.indexer.sync({
      reason: options.reason || 'manual',
      force: options.force === true,
      signal: options.signal,
    })
    if (result.documents > 0 || result.chunks > 0) this.lastSyncAt = Date.now()
    return result
  }

  async readFile(relPath: string, { from, lines, workspaceDir }: { from?: number; lines?: number; workspaceDir?: string } = {}) {
    return this.indexer.readFile(relPath, from, lines, workspaceDir)
  }
}
