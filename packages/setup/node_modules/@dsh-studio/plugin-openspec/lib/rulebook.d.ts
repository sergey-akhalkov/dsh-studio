import type { RuntimeStatus } from './runtime.js';
export type RulebookWorkflowId = 'explore' | 'propose' | 'apply' | 'archive';
export interface RulebookWorkflow {
    readonly id: RulebookWorkflowId;
    readonly label: string;
    readonly skill: string;
    readonly draft: string | null;
    readonly custom: boolean;
    readonly source: 'managed-project-context' | 'none';
    readonly target?: string;
    readonly instructions: string;
    readonly notes: readonly string[];
}
export interface OpenSpecRulebook {
    readonly policyRevision: number;
    readonly sync: {
        readonly trigger: string;
        readonly timeoutSeconds: number;
        readonly successRecheck: string;
        readonly failureBackoff: string;
    };
    readonly runtime: {
        readonly phase: RuntimeStatus['phase'];
        readonly selection: RuntimeStatus['selection'] | null;
        readonly autoInstall: boolean;
        readonly updateIntervalHours: number;
        readonly cacheDir: string | null;
        readonly exposure: RuntimeStatus['exposure'];
        readonly lastError: string | null;
    } | null;
    readonly workflows: readonly RulebookWorkflow[];
}
/**
 * The single read-only description of every business rule the plugin applies
 * to each OpenSpec workflow. The Explore instructions are the exact managed
 * block written to project context; propose and apply use the official skills
 * with the plugin-owned delivery guidance appended, while archive uses the
 * official skill unchanged.
 */
export declare function buildOpenSpecRulebook(guidance: string, runtime: RuntimeStatus | undefined): OpenSpecRulebook;
