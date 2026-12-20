/**
 * Pure prepared-decision cache. This module imports nothing so it stays inside
 * the host-handler import boundary.
 */

export interface DecisionRevision {
  readonly generation: number
  readonly revision: string
}

export type PreparedDecisionStatus = 'ready' | 'preparing' | 'stale' | 'behind'

export interface PreparedDecisionLookup<V> {
  readonly status: PreparedDecisionStatus
  readonly value?: V
}

interface Entry<V> extends DecisionRevision {
  readonly value: V
}

const MAX_PREPARED_DECISIONS = 256

/**
 * Background evaluations publish against the exact inputs they read. A lookup
 * at newer inputs never sees an older value: a moved revision is stale, an
 * older lifecycle generation is behind, and an in-flight or absent evaluation
 * is preparing/behind so handlers fail closed and retry.
 */
export class PreparedDecisionCache<V> {
  private readonly entries = new Map<string, Entry<V>>()
  private readonly preparing = new Map<string, DecisionRevision>()

  lookup(key: string, current: DecisionRevision): PreparedDecisionLookup<V> {
    const entry = this.entries.get(key)
    if (entry !== undefined) {
      if (entry.generation !== current.generation) {
        return entry.generation < current.generation ? { status: 'behind' } : { status: 'stale' }
      }
      if (entry.revision !== current.revision) return { status: 'stale' }
      return { status: 'ready', value: entry.value }
    }
    const pending = this.preparing.get(key)
    if (
      pending !== undefined &&
      pending.generation === current.generation &&
      pending.revision === current.revision
    ) {
      return { status: 'preparing' }
    }
    return { status: 'behind' }
  }

  /** Start one preparation per key; a different revision cannot start while one runs. */
  begin(key: string, revision: DecisionRevision): boolean {
    if (this.preparing.has(key)) return false
    this.preparing.set(key, revision)
    return true
  }

  /** Publish only if the evaluation is for the current lifecycle of this key. */
  publish(key: string, revision: DecisionRevision, value: V): boolean {
    const existing = this.entries.get(key)
    if (existing !== undefined && existing.generation > revision.generation) return false
    if (this.entries.size >= MAX_PREPARED_DECISIONS && !this.entries.has(key)) {
      const oldest = this.entries.keys().next().value
      if (oldest !== undefined) this.entries.delete(oldest)
    }
    this.entries.set(key, { ...revision, value })
    return true
  }

  finish(key: string): void {
    this.preparing.delete(key)
  }

  delete(key: string): void {
    this.entries.delete(key)
  }

  clear(): void {
    this.entries.clear()
    this.preparing.clear()
  }
}
