import type { RowAggregate } from './aggregate.js';
import { type ClassifiedFailure } from './groups.js';
import type { TraceRecord } from './records.js';
import type { PluginListStatus, PluginRow } from './report.js';
import type { Row } from './rows.js';
import { type ReadinessSources } from './status.js';
/** The note an installed plugin without a configured row carries. */
export declare const NOT_INSTRUMENTED_NOTE = "No configured signal row maps this plugin, so its work cannot be observed here.";
/** One installed plugin bundle the Host could enumerate. */
export interface InstalledPlugin {
    readonly packageName: string;
    readonly id: string;
    readonly label: string;
}
/** The installed list, or the honest fact that the Host could not read it. */
export type InstalledPluginRead = {
    readonly status: 'available';
    readonly plugins: readonly InstalledPlugin[];
} | {
    readonly status: 'unavailable';
};
/**
 * Read the installed plugin set through whatever shape the optional service
 * offers. A missing, throwing, or partly unreadable service is unavailable,
 * never an empty set: one entry whose package cannot be determined would mark
 * a possibly installed plugin as absent. Entries whose shape is recognized but
 * which name a foreign package are non-matching, so an intentionally empty
 * shipped list stays available.
 */
export declare function installedPlugins(service: unknown): InstalledPluginRead;
/** The handles a signal row observes: tools, commands, event types, sources. */
export declare function observedHandles(row: Row): string[];
/**
 * Join the configured rows to the installed plugin set and to the classified
 * failures. Each failure belongs to at most one row, so overlapping rows never
 * double-count; a configured row without an entry stays, and an entry without a
 * row is `not instrumented`.
 */
export declare function buildPluginRows(options: {
    readonly configured: readonly Row[];
    readonly installed: InstalledPluginRead;
    readonly records: readonly TraceRecord[];
    readonly inWindow: (record: TraceRecord) => boolean;
    readonly aggregates: ReadonlyMap<string, RowAggregate>;
    readonly registry: ReadonlySet<string>;
    readonly readiness: ReadinessSources;
    readonly failures: readonly ClassifiedFailure[];
}): PluginRow[];
/** The list status a read reports, for the report contract. */
export declare function pluginListStatus(read: InstalledPluginRead): PluginListStatus;
