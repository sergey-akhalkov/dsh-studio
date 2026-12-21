/**
 * Pure turn-close decision helpers. This module imports nothing so it stays
 * inside the host-handler import boundary: no filesystem, Git, admission,
 * storage, verification or review-preparation dependency can reach it.
 */
export interface TurnCloseBoundaries {
    readonly sessionGeneration: number;
    readonly externalActivityEpoch: number;
    readonly workspaceActivityEpoch: number;
    readonly turn: number;
    readonly currentTurn: number;
    readonly definitionsRevision: number | string;
    readonly definitionsFailed: boolean;
}
/** Stable external revision binding one prepared close decision to its inputs. */
export declare function turnCloseRevision(boundaries: TurnCloseBoundaries): string;
export interface PreparedClose {
    readonly externalRevision: string;
    readonly steers: readonly string[];
}
export interface PreparedCloseGate {
    readonly externalRevision: string;
    readonly cancelled: boolean;
    readonly currentGeneration: boolean;
    readonly disposed: boolean;
}
/** Only an exact, current, live prepared close may deliver its steers. */
export declare function preparedCloseSteers(prepared: PreparedClose | undefined, gate: PreparedCloseGate): readonly string[] | undefined;
