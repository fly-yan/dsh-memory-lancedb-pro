/**
 * Auto-recall suppression policy (P0-2, minimal tier-1 substitute).
 */

interface SessionStreakState {
  queryKey: string
  injectedIds: Set<string>
  lastTurn: number | undefined
}

export interface RecallCandidate {
  id: string
  [key: string]: unknown
}

export interface RecallSelection<T extends RecallCandidate = RecallCandidate> {
  items: T[]
  suppressedCount: number
  repeated: boolean
}

export function normalizeQueryKey(query: unknown): string {
  return String(query ?? '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
}

function turnGapExceeded(state: SessionStreakState, turn: number | undefined): boolean {
  if (typeof turn !== 'number' || typeof state.lastTurn !== 'number') return false
  return turn - state.lastTurn > 1
}

export class AutoRecallPolicy {
  readonly maxTrackedIds: number
  private readonly sessions: Map<string, SessionStreakState>

  constructor({ maxTrackedIds = 100 }: { maxTrackedIds?: number } = {}) {
    this.maxTrackedIds = Number.isFinite(maxTrackedIds) && maxTrackedIds > 0 ? Math.trunc(maxTrackedIds) : 100
    this.sessions = new Map()
  }

  select<T extends RecallCandidate>(
    sessionId: string,
    query: unknown,
    candidates: T[] | unknown,
    limit: number,
    turn?: number,
  ): RecallSelection<T> {
    const key = normalizeQueryKey(query)
    const state = this.sessions.get(sessionId)
    const repeated = Boolean(state && state.queryKey === key && !turnGapExceeded(state, turn))
    const suppressed = repeated && state ? state.injectedIds : null
    const max = Number.isFinite(limit) && limit > 0 ? Math.trunc(limit) : 3
    const items: T[] = []
    let suppressedCount = 0
    for (const item of Array.isArray(candidates) ? (candidates as T[]) : []) {
      if (!item || typeof item.id !== 'string' || item.id === '') continue
      if (suppressed && suppressed.has(item.id)) {
        suppressedCount += 1
        continue
      }
      if (items.length < max) items.push(item)
    }
    return { items, suppressedCount, repeated }
  }

  record(sessionId: string, query: unknown, items: Array<{ id?: string }> | unknown, turn?: number): void {
    const key = normalizeQueryKey(query)
    const existing = this.sessions.get(sessionId)
    const streakContinues =
      existing !== undefined && existing.queryKey === key && !turnGapExceeded(existing, turn)
    const state: SessionStreakState = streakContinues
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

  release(sessionId: string): void {
    this.sessions.delete(sessionId)
  }

  reset(): void {
    this.sessions.clear()
  }
}
