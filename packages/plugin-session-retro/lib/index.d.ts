import type { Context } from '@deepseek-ai/cordis';
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools';
import { type SessionQuery } from './evidence.js';
import { type Command } from './publisher.js';
/**
 * Session-retro plugin: registers the opt-in `session-retro` skill, the
 * on-demand evidence tool, and the bundled publisher tool. Registration starts
 * no scan, timer, GitHub call, or always-on prompt contribution. Both tools act
 * only when invoked.
 */
/** Cordis plugin name, equal to the package name. */
export declare const name = "@dsh-studio/plugin-session-retro";
/** Services the registrations depend on. */
export declare const inject: string[];
/** Evidence tool the skill invokes once per window. */
export declare const EVIDENCE_TOOL = "session_retro_evidence";
/** The bundled publisher's one entry point: preflight, inventory, or publish. */
export declare const PUBLISH_TOOL = "session_retro_publish";
/**
 * Build the one evidence tool. It is a thin wrapper over `collectEvidence`, so
 * the tool schema and the digest fields stay the documented contract.
 */
export declare function buildEvidenceTool(query: () => SessionQuery): ToolDefinition;
export interface PublishToolDeps {
    readonly resolveRoot: (exec: ToolRunContext) => string;
    /** Test seam for the `gh`/`openspec` process launcher; production spawns in the root. */
    readonly command?: Command;
    readonly now?: () => number;
    /**
     * Mint the GitHub App installation token for one call. An automatic
     * publication is refused when this is absent or throws, so the owner's
     * stored login can never author a retro write.
     */
    readonly token?: (root: string) => Promise<string>;
}
/**
 * Build the bundled publisher tool. It carries the checked publisher into the
 * bundle, so a checkout outside this repository never needs a copied script;
 * `gh` and `openspec` run in the target checkout.
 */
export declare function buildPublishTool(deps: PublishToolDeps): ToolDefinition;
/** Register the on-demand skill and the two tools; no scan runs at registration. */
export declare function apply(ctx: Context): void;
