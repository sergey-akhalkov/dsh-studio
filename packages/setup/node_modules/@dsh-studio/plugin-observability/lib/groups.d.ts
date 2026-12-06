import { type TraceRecord } from './records.js';
import type { FailureGroup, FailureGroupTotals, FailureSeverity } from './report.js';
import type { Row } from './rows.js';
/** How many groups the report carries; the totals stay whole-window. */
export declare const FAILURE_GROUP_LIMIT = 100;
/** How many recorded events one failure trace carries. */
export declare const FAILURE_TRACE_LIMIT = 8;
/** How many sessions one group's occurrence list carries. */
export declare const FAILURE_SESSION_LIMIT = 20;
/** How many occurrence times the bounded strip carries, newest kept. */
export declare const FAILURE_RECENT_LIMIT = 60;
/** The severity a record earns by the log's own reason, if it is a failure at all. */
export declare function failureSeverity(record: TraceRecord): FailureSeverity | undefined;
/** The last closer per session and turn, over the full record set. */
export declare function turnClosers(records: readonly TraceRecord[]): Map<string, Map<number, string>>;
/** A tool failure is recovered when its turn completed; nothing else can be. */
export declare function isRecovered(record: TraceRecord, severity: FailureSeverity, closers: ReadonlyMap<string, ReadonlyMap<number, string>>): boolean;
/**
 * The configured signal row that owns a failed tool result: the first row whose
 * predicate names the tool (and configured argument). A turn failure or cut has
 * no owner, so one row owns each failure and overlapping rows never double-count.
 */
export declare function failureOwner(record: TraceRecord, configured: readonly Row[]): Row | undefined;
/** One in-window failure with its severity, recovery, and single owning row. */
export interface ClassifiedFailure {
    readonly record: TraceRecord;
    readonly severity: FailureSeverity;
    readonly recovered: boolean;
    readonly ownerId?: string;
    readonly ownerLabel?: string;
}
/** Classify every failure the window holds; the owner is computed exactly once. */
export declare function classifyFailures(records: readonly TraceRecord[], configured: readonly Row[], inWindow: (record: TraceRecord) => boolean): ClassifiedFailure[];
/**
 * The group identity: one owner, one severity, one recorded error identity.
 * When the log recorded no identity at all, the tool name keeps different tools
 * apart instead of merging them into one opaque unowned group.
 */
export declare function failureGroupKey(failure: ClassifiedFailure): string;
export interface FailureGroupResult {
    readonly groups: readonly FailureGroup[];
    readonly totals: FailureGroupTotals;
}
/**
 * Group the window's failures by owner, severity, and error identity. The
 * whole-window totals are computed here; only the rendered list is bounded.
 */
export declare function buildFailureGroups(failures: readonly ClassifiedFailure[], records: readonly TraceRecord[], options?: {
    readonly titles?: ReadonlyMap<string, string>;
    readonly limit?: number;
}): FailureGroupResult;
