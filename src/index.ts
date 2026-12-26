import type { Disposer, DshContext, DshLogger } from './types/dsh-host.js'
/**
 * dsh-memory-lancedb-pro — DSH host adapter for memory-lancedb-pro.
 *
 * The upstream npm package is an OpenClaw plugin (openclaw.extensions). This
 * bundle reuses its LanceDB store, hybrid retriever, smart extractor and
 * lifecycle decay engine, and replaces the OpenClaw host layer with DSH's
 * plugin extension points:
 *
 *   auto-recall   agent/pre-step       (waterfall, injects <relevant-memories>)
 *   auto-capture  agent/turn-stopping  (turn transcript -> smart extraction)
 *   cleanup       agent/disposed
 *   tools         ctx.tools.register   memory_recall/store/update/forget/
 *                                      stats/list
 *
 * It intentionally does not import any DSH package; every extension point is
 * reached through the `ctx` passed to apply().
 */

import { randomUUID } from 'node:crypto'

import { resolveSettings } from './lib/config.js'
import { MemoryService } from './lib/service.js'
import { buildTools } from './lib/tools.js'
import { buildMemoryCommand, MEMORY_COMMAND_NAME } from './lib/commands.js'
import { registerSettingsBridge } from './lib/settings-bridge.js'
import {
  MEMORY_SOURCE_KIND,
  formatRecallBlock,
  recallQueryFrom,
} from './lib/conversation.js'
import { AutoRecallPolicy } from './lib/recall-policy.js'
import { shouldSkipRetrieval } from '../vendor/upstream/adaptive-retrieval.js'

export const name = 'memory-lancedb-pro'
export const inject = ['tools']

export function apply(ctx: DshContext, config?: unknown): Disposer {
  const settings = resolveSettings(config)
  const log = createLogger(ctx)
  const service = new MemoryService({ ctx, settings, log })
  const entry = ctx?.fiber?.entry

  /** @type {Array<() => void>} */
  const disposers: Disposer[] = []
  /** @type {Map<string, unknown>} */
  const injectedTurns = new Map()
  const recallPolicy = new AutoRecallPolicy()

  const own = (register: () => Disposer | void) => {
    try {
      const dispose = register()
      if (typeof dispose === 'function') disposers.push(dispose)
    } catch (error) {
      log.warn(`[memory-lancedb-pro] registration failed: ${errorMessage(error)}`)
    }
  }

  // ---- cleanup when an agent leaves the registry -------------------------
  own(() =>
    ctx.on('agent/disposed', (payload: any) => {
      const agent = payload?.agent
      const agentId = agent?.id
      if (agentId === undefined) return
      const id = String(agentId)
      // P3-3: distill the finished session into reflection memories (fire-and-forget).
      if (settings.memoryReflection?.enabled === true && settings.memoryReflection.onSessionEnd !== false) {
        try {
          if (agent?.session && typeof agent.session.deriveMessages === 'function') {
            const messages = agent.session.deriveMessages()
            void service.reflect({ agentId: id, sessionId: id, messages }).catch((error: unknown) => {
              log.debug?.(`[memory-lancedb-pro] reflection on dispose failed: ${errorMessage(error)}`)
            })
          }
        } catch (error) {
          log.debug?.(`[memory-lancedb-pro] reflection on dispose skipped: ${errorMessage(error)}`)
        }
      }
      service.releaseAgent(id)
      recallPolicy.release(id)
      injectedTurns.delete(id)
    }),
  )

  // ---- P3-2 session memory: one summary memory per compaction -------------
  if (settings.sessionMemory?.enabled === true) {
    own(() =>
      ctx.on('session/event', (session: any, event: any) => {
        try {
          if (!event || event.type !== 'compaction/summary') return
          const summary = event.data?.summary
          if (typeof summary !== 'string' || summary.trim() === '') return
          const sessionId = session?.id === undefined ? '' : String(session.id)
          const agentId = sessionId || 'unknown'
          void service
            .captureSessionSummary({
              sessionId,
              agentId,
              summary,
              compactionId: event.data?.compactionId,
            })
            .then((result) => {
              if (result?.status === 'stored') {
                log.info?.(`[memory-lancedb-pro] session memory: stored compaction summary (${result.id?.slice?.(0, 8)})`)
              }
            })
            .catch((error: unknown) => log.debug?.(`[memory-lancedb-pro] session memory failed: ${errorMessage(error)}`))
        } catch (error) {
          log.debug?.(`[memory-lancedb-pro] session memory hook failed: ${errorMessage(error)}`)
        }
      }),
    )
  }

  // ---- auto-recall -------------------------------------------------------
  if (settings.autoRecall) {
    own(() =>
      ctx.on('agent/pre-step', async (payload: any, next: any) => {
        const decision = await next()
        if (!decision || decision.kind !== 'enter') return decision

        const agent = payload?.agent
        const sessionId = agent?.id === undefined ? '' : String(agent.id)
        const turn = payload?.turn
        try {
          if (sessionId && turn !== undefined && injectedTurns.get(sessionId) === turn) return decision

          const query = recallQueryFrom(decision.messages)
          if (query === '') return decision
          if (
            shouldSkipRetrieval(
              query,
              settings.autoRecallMinLength > 0 ? settings.autoRecallMinLength : undefined,
            )
          ) {
            return decision
          }

          // Fetch a few extra candidates so the repeat-suppression policy can
          // backfill a suppressed memory with the next-best fresh one.
          const candidateLimit = Math.min(20, Math.max(settings.autoRecallMaxItems * 3, settings.autoRecallMaxItems))
          const candidates = await service.recall(query, {
            limit: candidateLimit,
            agentId: sessionId || undefined,
            source: 'auto-recall',
            touch: false,
            signal: payload?.signal,
            timeoutMs: settings.autoRecallTimeoutMs,
          })
          if (candidates.length === 0) return decision

          const selection = recallPolicy.select(
            sessionId || 'default',
            query,
            candidates,
            settings.autoRecallMaxItems,
            turn,
          )
          if (selection.items.length === 0) {
            // Keep the streak alive: advance its turn without adding ids.
            recallPolicy.record(sessionId || 'default', query, [], turn)
            if (sessionId && turn !== undefined) injectedTurns.set(sessionId, turn)
            log.debug?.(
              `[memory-lancedb-pro] auto-recall skipped: ${selection.suppressedCount} repeated memories suppressed (turn=${turn})`,
            )
            return decision
          }
          const items = selection.items

          const block = formatRecallBlock(items, {
            limit: settings.autoRecallMaxItems,
            maxChars: settings.autoRecallMaxChars,
            perItemMaxChars: settings.autoRecallPerItemMaxChars,
          })
          if (block === '') return decision

          recallPolicy.record(sessionId || 'default', query, items, turn)
          if (sessionId && turn !== undefined) injectedTurns.set(sessionId, turn)

          if (settings.tierMaintenanceOnAutoRecall) {
            void service.recordAutoRecall(items, { agentId: sessionId || undefined }).catch((error: unknown) => {
              log.debug?.(`[memory-lancedb-pro] auto-recall lifecycle update failed: ${errorMessage(error)}`)
            })
          }

          log.debug?.(
            `[memory-lancedb-pro] auto-recall injected ${items.length}/${candidates.length} memories (${items.map((item) => item.id.slice(0, 8)).join(',')}) turn=${turn} suppressed=${selection.suppressedCount} elapsedMs=${service.lastRecallDiagnostics?.elapsedMs ?? '?'}`,
          )

          return {
            ...decision,
            messages: [
              {
                id: randomUUID(),
                role: 'user',
                content: [{ type: 'text', text: block }],
                source: { kind: MEMORY_SOURCE_KIND, form: 'recall' },
              },
              ...decision.messages,
            ],
          }
        } catch (error) {
          const diag = service.lastRecallDiagnostics
          log.debug?.(
            `[memory-lancedb-pro] auto-recall skipped: ${errorMessage(error)}${diag?.failureStage ? ` stage=${diag.failureStage}` : ''} elapsedMs=${diag?.elapsedMs ?? '?'}`,
          )
          return decision
        }
      }),
    )
  }

  // ---- auto-capture ------------------------------------------------------
  if (settings.autoCapture) {
    own(() =>
      ctx.on('agent/turn-stopping', (payload: any) => {
        try {
          const agent = payload?.agent
          const session = agent?.session
          if (!session || typeof session.deriveMessages !== 'function') return
          const messages = session.deriveMessages()
          void service.captureTurn(agent?.id, messages).catch((error: unknown) => {
            log.debug?.(`[memory-lancedb-pro] auto-capture failed: ${errorMessage(error)}`)
          })
        } catch (error) {
          log.warn(`[memory-lancedb-pro] auto-capture hook failed: ${errorMessage(error)}`)
        }
      }),
    )
  }

  // ---- model-facing tools -------------------------------------------------
  const tools = buildTools({ service, settings })
  for (const definition of tools) {
    own(() => ctx.tools.register(definition))
  }

  // ---- human-facing maintenance command (optional commands service) -------
  let commandsService
  try {
    commandsService = typeof ctx.get === 'function' ? ctx.get('commands') : ctx.commands
  } catch {
    commandsService = undefined
  }
  const commandRegistered = Boolean(commandsService && typeof commandsService.register === 'function')
  if (commandRegistered) {
    own(() => {
      const dispose = commandsService!.register(buildMemoryCommand({ service, log }))
      service.commandRegistered = true
      return () => {
        service.commandRegistered = false
        if (typeof dispose === 'function') dispose()
      }
    })
  }

  // ---- P4 settings UI bridge (web page → host config editor) --------------
  const settingsBridgeRegistered = registerSettingsBridge(ctx, { service, settings, entry, log })

  // Warm the store in the background; failures are reported but do not break
  // plugin activation (tools will return ok:false and hooks silently skip).
  void service.init()?.catch((error: unknown) => {
    log.warn(`[memory-lancedb-pro] initialization failed: ${errorMessage(error)}`)
  })

  // ---- P3-4 optional dreaming interval (explicit opt-in) ------------------
  if (settings.dreaming?.enabled === true && settings.dreaming.autoIntervalMinutes > 0) {
    own(() => {
      const intervalMs = settings.dreaming.autoIntervalMinutes * 60 * 1000
      const timer = setInterval(() => {
        void service.dream().catch((error: unknown) => {
          log.warn(`[memory-lancedb-pro] dreaming sweep failed: ${errorMessage(error)}`)
        })
      }, intervalMs)
      if (typeof timer.unref === 'function') timer.unref()
      log.info(`[memory-lancedb-pro] dreaming auto sweep every ${settings.dreaming.autoIntervalMinutes} min`)
      return () => clearInterval(timer)
    })
  }

  log.info(
    `[memory-lancedb-pro] registered ${tools.length} memory tools${commandRegistered ? ` and /${MEMORY_COMMAND_NAME}` : ''}${settingsBridgeRegistered ? ' and the settings bridge' : ''}; autoCapture=${settings.autoCapture} autoRecall=${settings.autoRecall} smartExtraction=${settings.smartExtraction} embeddingMode=${settings.embedding.mode} scope=${settings.scope} dbPath=${settings.dbPath} tierMaintenance=${settings.tierMaintenance} tierOnAutoRecall=${settings.tierMaintenanceOnAutoRecall}`,
  )

  return () => {
    injectedTurns.clear()
    recallPolicy.reset()
    for (const dispose of disposers.splice(0).reverse()) {
      try {
        dispose()
      } catch (error) {
        log.warn(`[memory-lancedb-pro] unload failed: ${errorMessage(error)}`)
      }
    }
    void service.close()
  }
}

function createLogger(ctx: DshContext | undefined): Required<Pick<DshLogger, "info" | "warn" | "debug">> {
  const logger = ctx?.logger
  const call = (level: "info" | "warn" | "debug", args: unknown[]) => {
    try {
      if (typeof logger?.[level] === 'function') logger[level](...args)
    } catch {
      /* logging failure must not affect memory flows */
    }
  }
  return {
    info: (...args: unknown[]) => call('info', args),
    warn: (...args: unknown[]) => call('warn', args),
    debug: (...args: unknown[]) => call('debug', args),
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
