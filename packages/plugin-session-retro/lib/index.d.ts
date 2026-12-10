import type { Context } from '@deepseek-ai/cordis';
import type { ToolDefinition } from '@deepseek-ai/dsh-tools';
import { type SessionQuery } from './evidence.js';
/**
 * Session-retro plugin: registers the opt-in `session-retro` skill and one
 * on-demand evidence tool. Registration starts no scan, timer, GitHub call, or
 * always-on prompt contribution. The tool reads only when it is invoked.
 */
/** Cordis plugin name, equal to the package name. */
export declare const name = "@dsh-studio/plugin-session-retro";
/** Services the registrations depend on. */
export declare const inject: string[];
/** Evidence tool the skill invokes once per window. */
export declare const EVIDENCE_TOOL = "session_retro_evidence";
/**
 * Build the one evidence tool. It is a thin wrapper over `collectEvidence`, so
 * the tool schema and the digest fields stay the documented contract.
 */
export declare function buildEvidenceTool(query: () => SessionQuery): ToolDefinition;
/** Register the on-demand skill and evidence tool; no scan runs at registration. */
export declare function apply(ctx: Context): void;
