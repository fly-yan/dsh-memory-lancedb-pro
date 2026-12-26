import type { DshToolDefinition } from '../types/dsh-host.js'
import type { ResolvedSettings } from './config.js'
/**
 * Tool definitions registered with ctx.tools.register().
 *
 * The model-facing surface mirrors upstream memory-lancedb-pro:
 *   memory_recall / memory_store / memory_update / memory_forget
 *   memory_stats / memory_list (management tools, enabled by default here)
 */

const MAX_RENDER_CHARS = 12000
import { buildSelfImprovementTools } from './self-improvement.js'

function envelope(properties: Record<string, unknown>) {
  return {
    type: 'object',
    additionalProperties: true,
    properties: {
      ok: { type: 'boolean' },
      error: { type: 'string' },
      ...properties,
    },
  }
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…\n(truncated ${text.length - max} chars)` : text
}

function boundedJsonText(value: unknown): string {
  if (typeof value === 'string') return clip(value, MAX_RENDER_CHARS)
  let text
  try {
    text = JSON.stringify(value, null, 2)
  } catch {
    text = String(value)
  }
  if (text === undefined) text = String(value)
  return clip(text, MAX_RENDER_CHARS)
}

function renderJson(_args: unknown, value: unknown) {
  return [{ type: 'text', text: boundedJsonText(value) }]
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function scopeParam() {
  return {
    type: 'string',
    description: 'Memory scope. Omit for the default scope; other values must be listed in allowedScopes.',
  }
}

const memoryItemSchema = {
  type: 'object',
  additionalProperties: true,
  properties: {
    id: { type: 'string' },
    text: { type: 'string' },
    content: { type: 'string' },
    category: { type: 'string' },
    memoryCategory: { type: 'string' },
    scope: { type: 'string' },
    importance: { type: 'number' },
    timestamp: { type: 'number' },
    tier: { type: 'string' },
    score: { type: 'number' },
  },
}

/**
 * @param {{ service: import('./service.js').MemoryService, settings: any }} deps
 */
export function buildTools({ service, settings }: { service: any; settings: ResolvedSettings }): DshToolDefinition[] {
  const TOOL_TIMEOUT_MS = 120000
  const tools: DshToolDefinition[] = [
    {
      name: 'memory_recall',
      description:
        'Search long-term memory for facts, user preferences, decisions and project knowledge remembered in earlier sessions. Use before answering anything that depends on earlier conversations or on something the user asked you to remember. Returns the most relevant memories with their ids, scope and score, plus a compact retrieval diagnostics summary.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Natural-language search query (Chinese or English).' },
          limit: { type: 'integer', description: 'Maximum memories to return, 1-20 (default 5).', default: 5 },
          category: {
            type: 'string',
            description: 'Optional category filter, e.g. preferences, profile, entities, events, cases, patterns, or legacy preference/fact/decision/entity/other.',
          },
          scope: scopeParam(),
        },
        required: ['query'],
        additionalProperties: false,
      },
      output: {
        schema: envelope({
          count: { type: 'number' },
          items: { type: 'array', items: memoryItemSchema },
          diagnostics: { type: 'object', additionalProperties: true },
        }),
        render: renderJson,
      },
      timeoutMs: TOOL_TIMEOUT_MS,
      async execute(args: any, exec?: any) {
        const query = String(args?.query ?? '').trim()
        if (query === '') return { ok: false, error: 'query must not be empty' }
        try {
          const items = await service.recall(query, {
            limit: args?.limit ?? 5,
            category: args?.category,
            scope: args?.scope,
            agentId: exec?.agent?.id,
            source: 'manual',
            signal: exec?.signal,
            touch: true,
          })
          return { ok: true, count: items.length, items, diagnostics: service.lastRecallDiagnostics }
        } catch (error) {
          return { ok: false, error: errorMessage(error) }
        }
      },
    },
    {
      name: 'memory_store',
      description:
        'Store one durable fact, preference or decision in long-term memory so future sessions can recall it. Use when the user explicitly asks you to remember something, or when a stable fact about the user or project will matter later. Do not store secrets, ephemeral task progress or tool output. Returns the stored memory id.',
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string', description: 'Self-contained memory text to store.' },
          category: {
            type: 'string',
            description: 'Optional category: preferences, profile, entities, events, cases, patterns, or legacy preference/fact/decision/entity/other. Default fact.',
            default: 'fact',
          },
          importance: { type: 'number', description: 'Importance 0-1 (default 0.6).', default: 0.6 },
          scope: scopeParam(),
        },
        required: ['text'],
        additionalProperties: false,
      },
      output: {
        schema: envelope({ memory: memoryItemSchema }),
        render: renderJson,
      },
      timeoutMs: TOOL_TIMEOUT_MS,
      async execute(args: any, exec?: any) {
        const text = String(args?.text ?? '').trim()
        if (text === '') return { ok: false, error: 'text must not be empty' }
        try {
          const memory = await service.storeMemory({
            text,
            category: args?.category,
            importance: args?.importance,
            scope: args?.scope,
            agentId: exec?.agent?.id,
            source: 'manual',
          })
          return { ok: true, memory }
        } catch (error) {
          return { ok: false, error: errorMessage(error) }
        }
      },
    },
    {
      name: 'memory_update',
      description:
        'Correct or refine an existing long-term memory in place. Provide the memory id (full id or an 8+ character prefix) and any of text, importance or category to change. Updating text re-embeds the memory and keeps its original id and timestamp.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Memory id (or an 8+ character prefix) from memory_recall or memory_list.' },
          text: { type: 'string', description: 'Replacement text; re-embedding happens automatically.' },
          importance: { type: 'number', description: 'New importance 0-1.' },
          category: {
            type: 'string',
            description: 'New category: preferences, profile, entities, events, cases, patterns, or legacy preference/fact/decision/entity/other.',
          },
          scope: scopeParam(),
        },
        required: ['id'],
        additionalProperties: false,
      },
      output: {
        schema: envelope({ memory: memoryItemSchema }),
        render: renderJson,
      },
      timeoutMs: TOOL_TIMEOUT_MS,
      async execute(args: any, exec?: any) {
        try {
          const memory = await service.updateMemory({
            id: args?.id,
            text: args?.text,
            importance: args?.importance,
            category: args?.category,
            scope: args?.scope,
            agentId: exec?.agent?.id,
          })
          return { ok: true, memory }
        } catch (error) {
          return { ok: false, error: errorMessage(error) }
        }
      },
    },
    {
      name: 'memory_forget',
      description:
        'Delete one long-term memory permanently. Use only when the user asks to forget something or when a stored memory is clearly wrong and should not be corrected with memory_update. Provide the memory id or an 8+ character prefix.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Memory id (or an 8+ character prefix) to delete.' },
          scope: scopeParam(),
        },
        required: ['id'],
        additionalProperties: false,
      },
      output: {
        schema: envelope({ id: { type: 'string' }, deleted: { type: 'boolean' } }),
        render: renderJson,
      },
      timeoutMs: TOOL_TIMEOUT_MS,
      async execute(args: any, exec?: any) {
        try {
          const result = await service.forgetMemory({
            id: args?.id,
            scope: args?.scope,
            agentId: exec?.agent?.id,
          })
          return { ok: true, ...result }
        } catch (error) {
          return { ok: false, error: errorMessage(error) }
        }
      },
    },
  ]

  if (settings.enableManagementTools) {
    tools.push(
      {
        name: 'memory_stats',
        description:
          'Show long-term memory statistics for a scope: total and live counts, counts by scope and category, storage path, embedding mode, retrieval configuration and the last recall diagnostics.',
        parameters: {
          type: 'object',
          properties: { scope: scopeParam() },
          additionalProperties: false,
        },
        output: { schema: envelope({}), render: renderJson },
        timeoutMs: TOOL_TIMEOUT_MS,
        async execute(args: any, exec?: any) {
          try {
            const stats = await service.stats({ scope: args?.scope, agentId: exec?.agent?.id })
            return { ok: true, ...stats }
          } catch (error) {
            return { ok: false, error: errorMessage(error) }
          }
        },
      },
      {
        name: 'memory_list',
        description:
          'List recent long-term memories in a scope, newest first. Use this to review what is remembered or to find a memory id; prefer memory_recall for relevance search.',
        parameters: {
          type: 'object',
          properties: {
            limit: { type: 'integer', description: 'Maximum memories to list, 1-20 (default 20).', default: 20 },
            category: { type: 'string', description: 'Optional category filter.' },
            scope: scopeParam(),
          },
          additionalProperties: false,
        },
        output: {
          schema: envelope({ count: { type: 'number' }, items: { type: 'array', items: memoryItemSchema } }),
          render: renderJson,
        },
        timeoutMs: TOOL_TIMEOUT_MS,
        async execute(args: any, exec?: any) {
          try {
            const items = await service.listMemories({
              limit: args?.limit ?? 20,
              category: args?.category,
              scope: args?.scope,
              agentId: exec?.agent?.id,
            })
            return { ok: true, count: items.length, items }
          } catch (error) {
            return { ok: false, error: errorMessage(error) }
          }
        },
      },
    )
  }

  if (settings.selfImprovement?.enabled !== false) {
    tools.push(...buildSelfImprovementTools({ service, settings }))
  }

  return tools
}
