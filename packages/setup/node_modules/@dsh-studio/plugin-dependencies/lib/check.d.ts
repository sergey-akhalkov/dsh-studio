/**
 * One read-only update check: evaluate every inventory row by its own shape
 * inside the request budget. A failed source makes the row it decides
 * `could-not-check`; a state decided by a local fact stands and its unavailable
 * upstream information is reported separately.
 *
 * The dashboard route calls `runCheck` with the installed bundle's inventory.
 * `checkInventory` is the same check as a reusable contract for any checkout:
 * it takes the checkout root and the inventory read from that root, so a
 * fetched target tree is checked against its own pins and never the installed
 * bundle's. Both entries write nothing, install nothing, and keep the request,
 * redirect, and deadline bounds.
 */
import type { Inventory } from './inventory.js';
import { type PresenceEnvironment, type PresenceResult } from './presence.js';
import { type CheckBudget } from './sources.js';
/** Every state a row may report. */
export type RowState = 'current' | 'update' | 'decision' | 'unpinned' | 'installed' | 'not-installed' | 'needs-attention' | 'could-not-check';
/** Machine presence, reported separately from a versioned row's state. */
export type PresenceFact = PresenceResult;
/** One evaluated row. */
export interface CheckRow {
    readonly id: string;
    readonly state: RowState;
    /** The installed pin, the running runtime, or the fork version. */
    readonly current: string | null;
    /** The update target when one exists. */
    readonly target: string | null;
    /**
     * The newest upstream value the source reported for this check, even when it
     * is outside the admissible range or older than the pin. Separate from
     * `target`, which is only what the plan may install. Stable-first: a stable
     * release wins over any newer prerelease.
     */
    readonly latest: string | null;
    /** True when `latest` is a prerelease chosen because no stable release exists. */
    readonly latestPrerelease: boolean;
    readonly detail: string;
    /** False when the row's upstream source failed, even if its local state stands. */
    readonly releaseAvailable: boolean;
    readonly releaseUrl: string | null;
    /** Release tag for a commit row's target. */
    readonly tag?: string;
    readonly presence: PresenceFact | null;
    /**
     * The newest admissible release inside a range row's declared window that is
     * newer than the running value. Automation-only; the dashboard ignores it.
     */
    readonly candidate?: string | null;
}
/** The result of one complete check. */
export interface CheckOutcome {
    readonly checkedAt: string;
    readonly rows: readonly CheckRow[];
    /** True when every source-backed row failed, so only a retry can help. */
    readonly degraded: boolean;
    /** True when every source-backed row answered, so this snapshot can stand as the last good one. */
    readonly complete: boolean;
}
/** What a check needs from its caller. */
export interface CheckOptions {
    readonly inventory: Inventory;
    readonly budget: CheckBudget;
    readonly runtimes: {
        readonly dsh?: string;
        readonly node: string;
    };
    readonly presence: PresenceEnvironment;
    /** Observe the selected OpenSpec runtime service; never infer it from PATH. */
    readonly managedRuntime?: () => Promise<PresenceResult> | PresenceResult;
    readonly now?: () => Date;
}
/** What a shared checkout check needs: its root, the inventory it carries, and the budget. */
export interface InventoryCheckOptions extends Omit<CheckOptions, 'inventory'> {
    /** Root of the checkout whose inventory is checked; named in the failure remedy. */
    readonly root: string;
    /** The inventory read from that root, or undefined when the checkout has none. */
    readonly inventory: Inventory | undefined;
}
/**
 * Run one complete check. Every row resolves to exactly one state; the
 * operation itself only throws when the inventory is unreadable.
 */
export declare function runCheck(options: CheckOptions): Promise<CheckOutcome>;
/**
 * The shared read-only check contract: evaluate one checkout's inventory and
 * return the dashboard's per-row outcome. The caller reads the inventory from
 * `root` (this package ships no YAML parser); passing none, or an empty
 * document, fails the check with one remedy instead of reporting empty rows. No
 * installed-bundle rows are ever a fallback.
 * @param options - the checkout root, its inventory, and the check inputs.
 * @returns the same outcome `runCheck` serves the dashboard.
 */
export declare function checkInventory(options: InventoryCheckOptions): Promise<CheckOutcome>;
