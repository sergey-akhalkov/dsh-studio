import type { WorkflowsObservers } from '../src/host/index.ts'

export type CloseState = 'started' | 'ready' | 'failed' | 'consumed' | 'superseded' | 'cancelled'

export interface CloseTracker {
  readonly observe: (workspace: string, session: string, turn: number, state: CloseState) => void
  readonly history: (session: string, turn: number) => readonly CloseState[]
  readonly wait: (
    session: string,
    turn: number,
    states: readonly CloseState[],
    fromIndex?: number,
  ) => Promise<CloseState | undefined>
}

/** Deterministic close-preparation state for test hosts that retry pending steers. */
export function createCloseTracker(): CloseTracker {
  const histories = new Map<string, CloseState[]>()
  const waiters = new Map<string, Array<() => void>>()
  const keyOf = (session: string, turn: number): string => `${session}\u0000${String(turn)}`
  const history = (session: string, turn: number): readonly CloseState[] =>
    histories.get(keyOf(session, turn)) ?? []
  const observe: CloseTracker['observe'] = (_workspace, session, turn, state) => {
    const key = keyOf(session, turn)
    const list = histories.get(key) ?? []
    list.push(state)
    histories.set(key, list)
    for (const resolve of waiters.get(key) ?? []) resolve()
    waiters.delete(key)
  }
  const wait: CloseTracker['wait'] = (session, turn, states, fromIndex = 0) => {
    const key = keyOf(session, turn)
    const seen = history(session, turn)
      .slice(fromIndex)
      .find((state) => states.includes(state))
    if (seen !== undefined) return Promise.resolve(seen)
    return new Promise<CloseState | undefined>((resolve) => {
      let settled = false
      const finish = (event: CloseState | undefined): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        const list = waiters.get(key)
        if (list !== undefined) {
          const index = list.indexOf(check)
          if (index >= 0) list.splice(index, 1)
        }
        resolve(event)
      }
      const check = (): void => {
        const event = history(session, turn)
          .slice(fromIndex)
          .find((state) => states.includes(state))
        if (event !== undefined) finish(event)
      }
      const timer = setTimeout(() => finish(undefined), 45_000)
      timer.unref?.()
      const list = waiters.get(key) ?? []
      list.push(check)
      waiters.set(key, list)
      check()
    })
  }
  return { observe, history, wait }
}

export function withCloseTracker(
  observers: WorkflowsObservers,
  tracker: CloseTracker,
): WorkflowsObservers {
  return {
    ...observers,
    turnClosePrepared: (workspace, session, turn, state) =>
      tracker.observe(workspace, session, turn, state),
  }
}

/** Retry a pending close steer only after the matching preparation settles. */
export async function emitWithCloseRetry<T>(input: {
  readonly name: string
  readonly args: readonly unknown[]
  readonly dispatch: () => Promise<unknown>
  readonly steers: T[]
  readonly tracker: CloseTracker
  readonly transient: (outcome: unknown) => boolean
  readonly isPending: (text: T) => boolean
}): Promise<unknown> {
  const { name, args, dispatch, steers, tracker, transient, isPending } = input
  let outcome: unknown
  for (let attempt = 0; attempt < 6000; attempt += 1) {
    const payload =
      name === 'agent/turn-stopping'
        ? (args[0] as { agent?: { session?: { id?: unknown } }; turn?: unknown } | undefined)
        : undefined
    const session = String(payload?.agent?.session?.id ?? '')
    const turn = Number(payload?.turn ?? 0)
    const historyStart = tracker.history(session, turn).length
    const steerStart = steers.length
    outcome = await dispatch()
    const added = steers.slice(steerStart)
    const addedPending = added.some(isPending)
    for (let index = steers.length - 1; index >= steerStart; index -= 1) {
      const value = steers[index]
      if (value !== undefined && isPending(value)) steers.splice(index, 1)
    }
    if (name === 'agent/turn-stopping') {
      const events = tracker.history(session, turn).slice(historyStart)
      if (addedPending) {
        const settled = await tracker.wait(
          session,
          turn,
          ['ready', 'failed', 'superseded', 'cancelled'],
          historyStart,
        )
        if (settled === 'cancelled') return outcome
        continue
      }
      if (events.includes('started') && !events.includes('consumed')) {
        const settled = await tracker.wait(
          session,
          turn,
          ['ready', 'failed', 'superseded', 'cancelled'],
          historyStart,
        )
        if (settled === 'failed' || settled === 'cancelled') return outcome
        continue
      }
      if (!transient(outcome)) return outcome
    } else if (!addedPending && !transient(outcome)) {
      return outcome
    }
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  return outcome
}
