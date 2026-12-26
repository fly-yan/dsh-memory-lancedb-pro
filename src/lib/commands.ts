/**
 * DSH human-command registration for memory maintenance (P1).
 */

import type { DshAgent, DshLogger } from '../types/dsh-host.js'
import { runMemoryProCommand } from './maintenance.js'
import type { MemoryService } from './service.js'

export const MEMORY_COMMAND_NAME = 'memory-pro'

export interface CommandInvocation {
  rawInput?: string
  agent?: DshAgent
  signal?: AbortSignal
}

export function buildMemoryCommand({ service, log }: { service: MemoryService; log: DshLogger }) {
  return {
    name: MEMORY_COMMAND_NAME,
    description:
      'Manage the LanceDB long-term memory store: list/search/stats, export/import, delete/delete-bulk, upgrade legacy metadata, reembed into a new dbPath.',
    input: {
      hint: 'list | search <query> | stats | export | import <file> | delete <id> | delete-bulk | upgrade | reembed --source-db <old-db>   — run /memory-pro help',
    },
    recordInput: true,
    async handler(invocation?: CommandInvocation) {
      const agentId = invocation?.agent?.id === undefined ? undefined : String(invocation.agent.id)
      return runMemoryProCommand(invocation?.rawInput ?? '', {
        service,
        agentId,
        signal: invocation?.signal,
        log,
        getMessages: () => {
          try {
            const session = invocation?.agent?.session
            return session && typeof session.deriveMessages === 'function' ? session.deriveMessages() : []
          } catch {
            return []
          }
        },
      })
    },
  }
}
