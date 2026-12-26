import type { Context } from '@deepseek-ai/cordis';
/** Row configuration. `repository` is machine-local and lives only in the profile patch. */
export interface Config {
    /** Absolute path of the local dsh-studio checkout whose remote receives the snapshot. */
    repository?: string;
    /** Git remote name in that checkout. Defaults to `origin`. */
    remote?: string;
    /** Target branch. Defaults to `main`. */
    branch?: string;
    /** Repository-relative snapshot path. Defaults to `profiles/<profile>.plugins.json`. */
    stateFile?: string;
    /** Profile to sync. Defaults to `desktop`; other profiles such as `dev` stay inert. */
    profile?: string;
}
export declare const name = "@dsh-studio/plugin-selection-sync";
/** The manager supplies change events; the profile supplies its directory and identity. */
export declare const inject: string[];
/**
 * Watch plugin-manager changes in the desktop profile and push its saved
 * enablement to the configured Git branch. The plugin is inert until a
 * machine-local `repository` is configured, and never runs for the `dev`
 * profile that mirrors the desktop patch.
 * @param ctx - Host context carrying the plugin manager and profile facts.
 * @param config - row configuration from the profile.
 */
export declare function apply(ctx: Context, config?: Config): void;
