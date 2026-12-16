/**
 * Dependency dashboard Host half: one read-only Fetch route serving the bundled
 * inventory and the once-per-run update check. The page needs no session and no
 * workspace, and this module never writes a pin, installs a package, or runs a
 * process at render time.
 *
 * The check is also exposed as the shared `checkInventory` contract, which takes
 * a checkout root and the inventory read from it, so another plugin can check a
 * fetched target tree against its own pins instead of this bundle's.
 */
import type { Context } from '@deepseek-ai/cordis';
import { type CheckOutcome } from './check.js';
import { DEPENDENCIES_ROUTE, type DependenciesRouteOptions } from './routes.js';
import { type Fetcher } from './sources.js';
/** Cordis plugin name, equal to the package name. */
export declare const name = "@dsh-studio/plugin-dependencies";
export type { CheckOutcome, CheckRow, InventoryCheckOptions } from './check.js';
/** The shared read-only check contract and its per-row outcome types. */
export { checkInventory } from './check.js';
/** The shared inventory structure validation and normalization. */
export { readInventory } from './inventory.js';
/** One target-checkout check over a parsed inventory document. */
export interface CheckCheckoutInput {
    readonly root: string;
    readonly inventory: unknown;
    readonly signal?: AbortSignal;
    readonly fetcher?: Fetcher;
    readonly now?: () => number;
}
/**
 * Run the shared check over a parsed target-checkout inventory with the real
 * request budget, runtime versions, and machine presence environment.
 */
export declare function checkCheckout(input: CheckCheckoutInput): Promise<CheckOutcome>;
/** The one read-only route the Client reads and refreshes. */
export { DEPENDENCIES_ROUTE };
/**
 * Resolve the running DSH version best-effort. The client also sends the boot
 * graph's release version; this fallback keeps the range row local when the
 * Host can read the app-boot manifest (the dev checkout), and reports
 * could-not-check when it cannot.
 */
export declare function resolveRuntimeVersion(): string | undefined;
/**
 * Register the list route once the Host Connection service exists. A CLI, TUI,
 * or ACP host keeps the row inert; a Web host waits through cordis `inject`.
 * @param ctx - the Host plugin context.
 * @param options - test seams forwarded to the route factory.
 */
export declare function apply(ctx: Context, options?: DependenciesRouteOptions): void;
