/**
 * P3-3 Reflection: turn a finished session's conversation into structured
 * Markdown that upstream `storeReflectionToLanceDB()` slices into invariant
 * and derived reflection memories.
 */

import { storeReflectionToLanceDB } from '../../vendor/upstream/reflection-store.js'
import { textOfContent } from './conversation.js'

export function transcriptFromMessages(messages: unknown, maxChars = 8000): string {
  if (!Array.isArray(messages)) return ''
  const lines: string[] = []
  for (const message of messages) {
    if (!message || (message.role !== 'user' && message.role !== 'assistant')) continue
    if (message.role === 'user' && message.source?.kind === 'user') {
      const text = textOfContent(message.content)
      if (text !== '') lines.push(`User: ${text}`)
    } else if (message.role === 'assistant' && message.source?.kind === 'model') {
      const text = textOfContent(message.content)
      if (text !== '') lines.push(`Assistant: ${text}`)
    }
  }
  let transcript = lines.join('\n')
  if (transcript.length > maxChars) {
    const head = transcript.slice(0, Math.floor(maxChars * 0.15))
    const tail = transcript.slice(-Math.max(0, maxChars - head.length - 20))
    transcript = `${head}\n...[older middle omitted]...\n${tail}`
  }
  return transcript
}

const REFLECTION_SYSTEM = [
  "You write a structured reflection for an AI assistant's long-term memory. Read the recent conversation and return ONLY the Markdown below, with every heading written exactly once, in order:",
  '',
  '## Context (session background)',
  '## Decisions (durable)',
  '## User model deltas (about the human)',
  '## Agent model deltas (about the assistant/system)',
  '## Lessons & pitfalls (symptom / cause / fix / prevention)',
  '## Open loops / next actions',
  '## Retrieval tags / keywords',
  '## Invariants',
  '## Derived',
  '',
  'Hard rules:',
  '- Do not rename, translate, merge, reorder, or omit headings.',
  '- Bullet sections use one item per line starting with "- ".',
  '- If a section has nothing, write exactly "- (none captured)".',
  '- Do not paste raw transcript. Do not invent file paths, commit hashes, ids, or timestamps.',
  '- Secrets/tokens/passwords stay as [REDACTED].',
  '',
  'Invariants = stable cross-session rules only; prefer bullets starting with Always / Never / When / If / Before / After / Prefer / Avoid / Require.',
  'Derived = recent-run distilled learnings and next-run heuristics that may decay over time.',
  'Lessons & pitfalls = one single-line bullet per item: "- Symptom: ... Cause: ... Fix: ... Prevention: ...".',
].join('\n')

export function buildReflectionPrompt(conversation: string): { system: string; user: string } {
  return {
    system: REFLECTION_SYSTEM,
    user: ['INPUT:', conversation].join('\n'),
  }
}

export async function reflectConversation(
  service: any,
  { agentId, sessionId, messages, scope }: { agentId?: string; sessionId?: string; messages?: unknown; scope?: string },
) {
  await service.init()
  if (!service.llmClient) return { status: 'no-llm' }
  const conversation = transcriptFromMessages(messages, service.settings.memoryReflection?.maxInputChars || 8000)
  if (conversation.trim() === '') return { status: 'empty' }
  const targetScope = service.resolveScope(scope, agentId)
  const prompt = buildReflectionPrompt(conversation)
  let reflectionText: string | null = null
  try {
    reflectionText = await service.llmClient.completeText(prompt.user, 'memory-reflection', prompt.system, 0.3)
  } catch (error) {
    service.log.debug?.(`[memory-lancedb-pro] reflection model call failed: ${errorMessage(error)}`)
    return { status: 'llm-error' }
  }
  if (typeof reflectionText !== 'string' || reflectionText.trim() === '') {
    return { status: 'empty-reflection' }
  }
  try {
    const result = await storeReflectionToLanceDB({
      reflectionText,
      sessionKey: `dsh:${agentId || sessionId || 'unknown'}`,
      sessionId: String(sessionId ?? agentId ?? 'unknown'),
      agentId: String(agentId ?? sessionId ?? 'unknown'),
      command: 'reflect',
      scope: targetScope,
      toolErrorSignals: [],
      runAt: Date.now(),
      usedFallback: false,
      embedPassage: (text: string) => service.embedder.embedPassage(text),
      vectorSearch: (vector: number[], limit?: number, minScore?: number, scopeFilter?: string[]) =>
        service.store.vectorSearch(vector, limit ?? 5, minScore ?? 0.1, scopeFilter),
      store: (entry: Record<string, unknown>) => service.store.store(entry),
    })
    return { status: result.stored ? 'stored' : 'deduped', eventId: result.eventId, slices: result.slices, storedKinds: result.storedKinds }
  } catch (error) {
    service.log.warn?.(`[memory-lancedb-pro] reflection persistence failed: ${errorMessage(error)}`)
    return { status: 'persist-error', error: errorMessage(error) }
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
