/** Deterministic tracked document describing one profile's saved selection. */
export interface SelectionSnapshot {
    readonly schemaVersion: 1;
    readonly profile: string;
    readonly bundles: readonly string[];
    readonly plugins: Readonly<Record<string, boolean>>;
}
/**
 * Read the saved plugin selection from the profile files. The setup bundle's
 * own patch supplies every inserted row and its shipped disablement; literal
 * profile overrides are then applied in order, exactly as a restart would
 * compose them. Runtime state is deliberately not consulted: a paused HMR
 * recomposition must not make an older selection overwrite the saved one.
 * @param profileDir - absolute directory of the profile whose files are read.
 * @param profileName - profile identity recorded in the document.
 * @param setupPatch - optional override for the installed setup patch, used by tests.
 * @returns the profile's saved selection.
 */
export declare function readSelection(profileDir: string, profileName: string, setupPatch?: string): SelectionSnapshot;
/**
 * Serialize a selection as the stable tracked JSON document.
 * @param snapshot - selection to render.
 * @returns pretty-printed JSON with one trailing newline.
 */
export declare function formatSelection(snapshot: SelectionSnapshot): string;
