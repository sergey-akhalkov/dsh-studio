import type { ReviewerSettingsView } from './reviewers.js';
import type { RuntimeStatus } from './runtime.js';
export type RulebookWorkflowId = 'explore' | 'propose' | 'update' | 'apply' | 'archive';
export interface RulebookWorkflow {
    readonly id: RulebookWorkflowId;
    readonly label: string;
    readonly skill: string;
    readonly draft: string | null;
    readonly custom: boolean;
    readonly instructions: string;
    readonly notes: readonly string[];
}
export interface OpenSpecRulebook {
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
    readonly reviewers?: ReviewerSettingsView;
}
/**
 * The single read-only description of every business rule the plugin applies
 * to each OpenSpec workflow. Explore, propose, update and apply use the
 * official skills with plugin-owned guidance appended at load time; archive
 * uses the official skill unchanged.
 */
export declare function buildOpenSpecRulebook(guidance: string, runtime: RuntimeStatus | undefined, reviewers?: ReviewerSettingsView): OpenSpecRulebook;
