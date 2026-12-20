/**
 * Pure turn-close decision helpers. This module imports nothing so it stays
 * inside the host-handler import boundary: no filesystem, Git, admission,
 * storage, verification or review-preparation dependency can reach it.
 */
/** Stable external revision binding one prepared close decision to its inputs. */
export function turnCloseRevision(boundaries) {
    return [
        boundaries.sessionGeneration,
        boundaries.externalActivityEpoch,
        boundaries.workspaceActivityEpoch,
        boundaries.turn,
        boundaries.currentTurn,
        boundaries.definitionsRevision,
        boundaries.definitionsFailed ? 1 : 0,
    ].join('|');
}
/** Only an exact, current, live prepared close may deliver its steers. */
export function preparedCloseSteers(prepared, gate) {
    if (prepared === undefined)
        return undefined;
    if (gate.disposed || gate.cancelled || !gate.currentGeneration)
        return undefined;
    if (prepared.externalRevision !== gate.externalRevision)
        return undefined;
    return prepared.steers;
}
