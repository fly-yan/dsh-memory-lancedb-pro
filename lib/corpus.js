/**
 * P3-1 Canonical corpus for DSH.
 *
 * Wraps upstream CanonicalCorpusIndexer but only enables the workspace-markdown
 * source (MEMORY.md and memory/**.md). OpenClaw session JSONL transcripts are
 * not part of DSH, so includeSessionTranscripts is forced off. Workspaces come
 * from `canonicalCorpus.workspaces` (absolute directories; default: process cwd)
 * mapped to agent "main" (scope "global").
 */

import { CanonicalCorpusIndexer, parseCanonicalCorpusConfig } from '../vendor/upstream/corpus-indexer.js'
import { resolveDbPath } from './config.js'

const EMPTY_STATS = { documents: 0, chunks: 0, indexed: 0, skipped: 0, unchanged: 0, staleDeleted: 0, errors: [] }

export class CorpusService {
  constructor({ service, settings, log }) {
    this.service = service
    this.settings = settings
    this.log = log
    const raw = settings.canonicalCorpus || {}
    this.enabled = raw.enabled === true
    this.workspaces = (Array.isArray(raw.workspaces) && raw.workspaces.length > 0
      ? raw.workspaces
      : (this.enabled ? [process.cwd()] : [])
    ).map((workspace) => resolveDbPath(String(workspace)))
    this.config = parseCanonicalCorpusConfig({
      ...raw,
      enabled: this.enabled,
      includeSessionTranscripts: false,
    })
    this.lastSyncAt = 0
    this.indexer = new CanonicalCorpusIndexer({
      store: service.store,
      embedder: { embedPassage: (text) => service.embedder.embedPassage(text) },
      getConfig: () => this.config,
      // Synthetic OpenClaw-shaped workspace list consumed by the upstream
      // resolveCanonicalCorpusWorkspaces() (never read from disk).
      getOpenClawConfig: () => ({
        agents: {
          defaults: { workspace: this.workspaces[0] },
          list: this.workspaces.map((workspace) => ({ id: 'main', workspace })),
        },
      }),
      log: (message) => this.log?.info?.(`[memory-lancedb-pro] corpus: ${message}`),
      warn: (message) => this.log?.warn?.(`[memory-lancedb-pro] corpus: ${message}`),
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

  async sync(options = {}) {
    if (!this.enabled) return { ...EMPTY_STATS }
    const result = await this.indexer.sync({ reason: options.reason || 'manual', force: options.force === true })
    if (result.documents > 0 || result.chunks > 0) this.lastSyncAt = Date.now()
    return result
  }

  async readFile(relPath, { from, lines, workspaceDir } = {}) {
    return this.indexer.readFile(relPath, from, lines, workspaceDir)
  }
}