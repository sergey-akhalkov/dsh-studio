/**
 * Pure turn-close decision helpers. This module imports nothing so it stays
 * inside the host-handler import boundary: no filesystem, Git, admission,
 * storage, verification or review-preparation dependency can reach it.
 */

export interface TurnCloseBoundaries {
  readonly sessionGeneration: number
  readonly externalActivityEpoch: number
  readonly workspaceActivityEpoch: number
  readonly turn: number
  readonly currentTurn: number
  readonly definitionsRevision: number | string
  readonly definitionsFailed: boolean
}

/** Stable external revision binding one prepared close decision to its inputs. */
export function turnCloseRevision(boundaries: TurnCloseBoundaries): string {
  return [
    boundaries.sessionGeneration,
    boundaries.externalActivityEpoch,
    boundaries.workspaceActivityEpoch,
    boundaries.turn,
    boundaries.currentTurn,
    boundaries.definitionsRevision,
    boundaries.definitionsFailed ? 1 : 0,
  ].join('|')
}

export interface PreparedClose {
  readonly externalRevision: string
  readonly steers: readonly string[]
}

export interface PreparedCloseGate {
  readonly externalRevision: string
  readonly cancelled: boolean
  readonly currentGeneration: boolean
  readonly disposed: boolean
}

/** Only an exact, current, live prepared close may deliver its steers. */
export function preparedCloseSteers(
  prepared: PreparedClose | undefined,
  gate: PreparedCloseGate,
): readonly string[] | undefined {
  if (prepared === undefined) return undefined
  if (gate.disposed || gate.cancelled || !gate.currentGeneration) return undefined
  if (prepared.externalRevision !== gate.externalRevision) return undefined
  return prepared.steers
}
