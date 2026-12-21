/**
 * The OpenSpec spec/delta block parser shared with the archive transition, and
 * the expected integration conformance IDs derived from a change's delta specs.
 */
/** One requirement block: its name and its normalized complete text. */
export interface SpecBlock {
    readonly name: string;
    readonly text: string;
}
export interface ParsedSpec {
    readonly preamble: string;
    readonly blocks: readonly SpecBlock[];
}
export declare function normalizeBlock(text: string): string;
/** Split one spec file at its `### Requirement:` headings. */
export declare function parseSpec(markdown: string): ParsedSpec;
export type DeltaKind = 'ADDED' | 'MODIFIED' | 'REMOVED';
export declare function parseDelta(markdown: string, options?: {
    readonly allowPreamble?: boolean;
}): Map<DeltaKind, SpecBlock[]> | undefined;
/** One expected conformance row: a requirement or scenario in a delta spec. */
export interface ExpectedConformanceRow {
    readonly id: string;
    readonly kind: 'requirement' | 'scenario';
    readonly capability: string;
    readonly requirement: string;
    readonly scenario?: string;
}
export interface ExpectedConformance {
    readonly rows: readonly ExpectedConformanceRow[];
    readonly ids: readonly string[];
}
export type ExpectedConformanceResult = {
    readonly ok: true;
    readonly expected: ExpectedConformance;
} | {
    readonly ok: false;
    readonly error: string;
};
/** A heading key: trimmed, whitespace-collapsed, case-folded. */
export declare function normalizeConformanceKey(heading: string): string;
/** Whether a stored or returned ID is free of redaction-triggering text. */
export declare function isSafeConformanceId(id: string): boolean;
/** Stable requirement ID: capability path plus normalized requirement key. */
export declare function conformanceRequirementId(capability: string, requirement: string): string;
/** Stable scenario ID: the requirement ID plus the normalized scenario key. */
export declare function conformanceScenarioId(capability: string, requirement: string, scenario: string): string;
/**
 * Derive the expected requirement and scenario rows from one spec file. Both a
 * full main-spec markdown and a delta-spec markdown are accepted; only a
 * duplicate full ID or an unparseable required heading fails closed.
 */
export declare function deriveExpectedConformanceFromSpec(capability: string, markdown: string): ExpectedConformanceResult;
/**
 * Whether the metadata text declares the boolean `skip_specs: true`. The YAML
 * document is parsed and resolved the way OpenSpec parses it: duplicate keys
 * (including a quoted or escaped spelling of the same key) are invalid metadata
 * and fail closed, quoted keys and aliases decode to the same field, and a
 * string `"true"` is not the boolean.
 */
export declare function declaresSkipSpecsText(text: string): boolean;
/**
 * Whether the change's `.openspec.yaml` declares `skip_specs: true`. The marker
 * only counts while the file resolves inside the change directory; a link out of
 * the workspace is not a declaration.
 */
export declare function declaresSkipSpecs(changeDir: string): Promise<boolean>;
/** Derive the expected set from every provided capability spec, in path order. */
export declare function deriveExpectedConformance(specs: readonly {
    readonly capability: string;
    readonly markdown: string;
}[]): ExpectedConformanceResult;
/**
 * Read and derive the expected conformance rows from a change directory's
 * frozen delta specs. A spec-less change (skip_specs or no specs directory)
 * yields the empty set; an unreadable spec directory or file fails closed.
 */
export declare function readExpectedConformance(changeDir: string, options?: {
    readonly skipSpecs?: boolean;
}): Promise<ExpectedConformanceResult>;
/**
 * One returned conformance row: the expected ID, its status, and non-empty
 * implementation plus test/check evidence.
 */
export interface ReviewConformanceRow {
    readonly id: string;
    readonly status: 'met' | 'gap';
    readonly evidence: string;
}
/** Shape check for one stored or returned conformance row. */
export declare function isConformanceRow(value: unknown): value is ReviewConformanceRow;
/** Validate a conformance ledger list shape and unique IDs. */
export declare function conformanceRowsError(value: unknown): string | undefined;
/**
 * Validate the ledger against its findings and verdict: every gap row links
 * exactly one finding through `conformanceId`, each `conformanceId` names a gap
 * row, and PASS carries neither a gap row nor a `spec-conformance` finding.
 */
export declare function conformanceLedgerError(value: unknown, findings: readonly {
    readonly class?: unknown;
    readonly conformanceId?: unknown;
}[], verdict: unknown): string | undefined;
/**
 * The archive and reuse gate's ledger-only refusal for one integration PASS:
 * the ledger must exist, be well formed, be all `met`, and cover the current
 * expected IDs exactly. Currency is checked separately by the caller.
 */
export declare function integrationConformanceLedgerDetail(record: Readonly<Record<string, unknown>>, expected: ExpectedConformance): string | undefined;
/**
 * Validate an integration PASS's complete conformance ledger against the
 * change's current frozen delta specs. Used before any reuse or archive.
 */
export declare function integrationConformanceRecordError(input: {
    readonly workspace: string;
    readonly change: string;
    readonly record: Readonly<Record<string, unknown>>;
}): Promise<string | undefined>;
