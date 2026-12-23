/**
 * Auto-recall suppression policy (P0-2, minimal tier-1 substitute).
 *
 * Upstream tracks per-session recall history and suppresses memories that a
 * model kept ignoring / that repeat on consecutive turns. v0.1.1 implements
 * the first guard: when the same normalized query repeats on consecutive
 * turns of one session, memories already injected in that streak are not
 * injected again. A different query starts a fresh streak, so a new topic
 * is never suppressed just because a memory was surfaced earlier.
 */

/** Normalize a query for streak comparison. */
export function normalizeQueryKey(query) {
  return String(query ?? '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
}

function turnGapExceeded(state, turn) {
  if (typeof turn !== 'number' || typeof state.lastTurn !== 'number') return false
  return turn - state.lastTurn > 1
}

export class AutoRecallPolicy {
  constructor({ maxTrackedIds = 100 } = {}) {
    this.maxTrackedIds = Number.isFinite(maxTrackedIds) && maxTrackedIds > 0 ? Math.trunc(maxTrackedIds) : 100
    /** @type {Map<string, { queryKey: string, injectedIds: Set<string>, lastTurn: number | undefined }>} */
    this.sessions = new Map()
  }

  /**
   * Pick candidates to inject for this recall. Does not mutate state.
   * @returns {{ items: any[], suppressedCount: number, repeated: boolean }}
   */
  select(sessionId, query, candidates, limit, turn) {
    const key = normalizeQueryKey(query)
    const state = this.sessions.get(sessionId)
    const repeated = Boolean(state && state.queryKey === key && !turnGapExceeded(state, turn))
    const suppressed = repeated ? state.injectedIds : null
    const max = Number.isFinite(limit) && limit > 0 ? Math.trunc(limit) : 3
    const items = []
    let suppressedCount = 0
    for (const item of Array.isArray(candidates) ? candidates : []) {
      if (!item || typeof item.id !== 'string' || item.id === '') continue
      if (suppressed && suppressed.has(item.id)) {
        suppressedCount += 1
        continue
      }
      if (items.length < max) items.push(item)
    }
    return { items, suppressedCount, repeated }
  }

  /** Record what was actually injected so the next consecutive turn can suppress it. */
  record(sessionId, query, items, turn) {
    const key = normalizeQueryKey(query)
    const existing = this.sessions.get(sessionId)
    const streakContinues =
      existing !== undefined && existing.queryKey === key && !turnGapExceeded(existing, turn)
    const state = streakContinues
      ? existing
      : { queryKey: key, injectedIds: new Set(), lastTurn: turn }
    state.lastTurn = turn
    for (const item of Array.isArray(items) ? items : []) {
      if (item && typeof item.id === 'string' && item.id !== '') state.injectedIds.add(item.id)
    }
    if (state.injectedIds.size > this.maxTrackedIds) {
      state.injectedIds = new Set([...state.injectedIds].slice(-this.maxTrackedIds))
    }
    this.sessions.set(sessionId, state)
  }

  release(sessionId) {
    this.sessions.delete(sessionId)
  }

  reset() {
    this.sessions.clear()
  }
}
