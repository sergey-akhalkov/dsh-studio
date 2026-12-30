/**
 * Preserve every non-connection preference while forcing all connection layers
 * (top level, harnesses.dsh, paths and banks) to the loopback gateway. This is
 * pure so tests and callers can inspect the exact effective file contents.
 */
export declare function buildEffectiveHindsightConfig(raw: unknown, gatewayUrl: string): Record<string, unknown>;
export interface WriteEffectiveConfigOptions {
    readonly gatewayUrl: string;
    readonly outputPath: string;
    /** Existing legacy file to read before replacing HINDSIGHT_CONFIG. */
    readonly sourcePath?: string;
    readonly raw?: unknown;
    readonly env?: NodeJS.ProcessEnv;
}
export interface EffectiveConfigResult {
    readonly path: string;
    readonly config: Record<string, unknown>;
}
/**
 * Write the effective config atomically and point HINDSIGHT_CONFIG at it before
 * the upstream module is dynamically imported.
 */
export declare function writeEffectiveHindsightConfig(options: WriteEffectiveConfigOptions): EffectiveConfigResult;
/** Default path of the plugin-generated config; machine-local and never replicated. */
export declare function effectiveConfigPath(dataRoot: string): string;
