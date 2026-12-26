import type { Context } from '@deepseek-ai/cordis';
/**
 * RTK token workflow: manages a verified, automatically refreshed RTK CLI in
 * the user's cache and compresses clean successful shell stdout before it
 * enters model context. Commands always run natively; only their output is
 * reduced. The old always-on prefix rule is opt-in.
 */
/** Cordis plugin name, equal to the package name. */
export declare const name = "@dsh-studio/plugin-rtk";
/** Services the guidance registrations and post-execute listener depend on. */
export declare const inject: string[];
/** Row configuration. Output compression and managed installation are on by default. */
interface BundleConfig {
    /** Opt into the legacy always-on instruction to prefix commands with `rtk`. */
    alwaysOn?: boolean;
    /** Download and refresh the private RTK CLI (default true). */
    autoInstall?: boolean;
    /** Compress clean successful shell stdout before it enters context (default true). */
    compressOutput?: boolean;
    /** Override the user cache directory, mainly for controlled deployments/tests. */
    cacheDir?: string;
    /** Use an explicit RTK executable instead of the managed copy. */
    executable?: string;
}
/**
 * Register the skill, optional legacy guidance, the managed runtime updater,
 * and the post-execute output compressor. Any runtime/filter failure preserves
 * the original output.
 */
export declare function apply(ctx: Context, config?: BundleConfig): void;
export {};
