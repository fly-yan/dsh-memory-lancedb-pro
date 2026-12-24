/**
 * DSH human-command registration for memory maintenance (P1).
 *
 * One global command `/memory-pro` with subcommands; the handler delegates to
 * lib/maintenance.js. Registered only when the profile composes a commands
 * service, so profiles without it keep working unchanged.
 */

import { runMemoryProCommand } from './maintenance.js'

export const MEMORY_COMMAND_NAME = 'memory-pro'

/**
 * @param {{ service: import('./service.js').MemoryService, log: any }} deps
 * @returns {{ name: string, description: string, input: { hint: string }, recordInput: boolean, handler: Function }}
 */
export function buildMemoryCommand({ service, log }) {
  return {
    name: MEMORY_COMMAND_NAME,
    description:
      'Manage the LanceDB long-term memory store: list/search/stats, export/import, delete/delete-bulk, upgrade legacy metadata, reembed into a new dbPath.',
    input: {
      hint: 'list | search <query> | stats | export | import <file> | delete <id> | delete-bulk | upgrade | reembed --source-db <old-db>   — run /memory-pro help',
    },
    recordInput: true,
    async handler(invocation) {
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
