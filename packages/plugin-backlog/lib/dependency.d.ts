import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools';
import { type CommandRunner } from './command.js';
import type { BacklogConfig } from './config.js';
/** One row state as the shared check reports it. */
export type DependencyRowState = 'current' | 'update' | 'decision' | 'unpinned' | 'installed' | 'not-installed' | 'needs-attention' | 'could-not-check';
/** What this module reads of the shared check's per-row outcome. */
export interface CheckedRow {
    readonly id: string;
    readonly state: DependencyRowState;
    readonly current: string | null;
    readonly target: string | null;
    readonly latest: string | null;
    readonly detail: string;
    readonly releaseAvailable: boolean;
    readonly candidate?: string | null;
}
/** What this module reads of the shared check's outcome. */
export interface CheckedInventory {
    readonly checkedAt: string;
    readonly complete: boolean;
    readonly rows: readonly CheckedRow[];
}
/** The inventory fields a procedure reads; the shared check validates the rest. */
export interface InventoryRowDocument {
    readonly id: string;
    readonly pinned: string | null;
    readonly shape: string;
    readonly range?: string | null;
    readonly runtime?: string;
    readonly covers?: Readonly<Record<string, string>>;
    readonly owner: {
        readonly document: string;
    };
}
/** The parsed inventory document, narrowed to what this module reads. */
export interface InventoryDocument {
    readonly rows: readonly InventoryRowDocument[];
}
/** The Host seams this tool needs; tests replace them. */
export interface DependencySeams {
    readonly resolveRoot: (exec: ToolRunContext) => string;
    readonly git: CommandRunner;
    readonly gh: CommandRunner;
    readonly run: CommandRunner;
    readonly readConfig: (root: string) => BacklogConfig;
    readonly token: (root: string, signal?: AbortSignal) => Promise<string>;
    /**
     * The shared read-only check: `checkInventory({ root, inventory, ... })` with
     * its own budget, runtimes, and presence environment. `inventory` is the
     * parsed document from the checkout; the registration wires the real contract.
     */
    readonly check: (input: {
        readonly root: string;
        readonly inventory: unknown;
        readonly signal?: AbortSignal;
    }) => Promise<CheckedInventory>;
    readonly now: () => number;
}
/** Every inventory row id that has one Host-owned procedure. */
export declare function dependencyProcedureRows(): readonly string[];
/** The report file of one checkout. */
export declare function dependencyReportFile(root: string): string;
/**
 * The monitor's merge gate: saved assessments must belong to this pull
 * request, its source revision, its published head, and every applied and
 * selected routine row. Missing, incomplete, or stale evidence blocks merge.
 */
export declare function dependencyMergeGate(root: string, pullRequest: {
    readonly number: number;
    readonly headRefOid: string;
}): Promise<{
    readonly ok: true;
} | {
    readonly ok: false;
    readonly reason: string;
}>;
/**
 * Bind a refreshed dependency pull-request head to the saved report after the
 * monitor updated or observed the branch under the checkout lock. The saved
 * applied documents, assessments, and pull request must still match; otherwise
 * fresh research and publication are required. The write is authorized by the
 * writer's live lease attempt and compare-and-set under that lease's state
 * lock; the report records the owning pair and attempt that wrote it.
 */
export declare function confirmDependencyHead(root: string, input: {
    readonly git: CommandRunner;
    readonly number: number;
    readonly branch: string;
    readonly head: string;
    readonly ownership: {
        readonly job: string;
        readonly runId: string;
        readonly attempt: string;
    };
    readonly now?: () => number;
}): Promise<{
    readonly ok: true;
} | {
    readonly ok: false;
    readonly reason: string;
}>;
/**
 * Build the `backlog_dependency` tool. Every action holds the dependency lease
 * and the one checkout lock; nothing runs at registration.
 */
export declare function buildDependencyTool(seams: DependencySeams): ToolDefinition;
