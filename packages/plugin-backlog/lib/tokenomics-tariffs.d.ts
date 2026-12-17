/**
 * Optional owner-managed machine-local tariffs. No built-in prices, currency
 * conversion, or inference from model names exists here; diagnostics identify
 * fields without echoing private values.
 */
export type TariffBillingMode = 'metered' | 'subscription' | 'quota' | 'unknown';
export interface TariffEntry {
    readonly provider: string;
    readonly model: string;
    readonly billingMode: TariffBillingMode;
    readonly currency?: string;
    readonly effectiveFrom: string;
    readonly effectiveTo?: string;
    readonly inputPerMillion?: number;
    readonly cacheReadPerMillion?: number;
    readonly cacheWritePerMillion?: number;
    readonly outputPerMillion?: number;
    readonly subscriptionAmount?: number;
    readonly quotaUnit?: string;
    readonly allocationBasis?: string;
    readonly billingPeriodFrom?: string;
    readonly billingPeriodTo?: string;
    readonly billingPeriodQuotaUnits?: number;
}
export interface TariffDiagnostic {
    readonly path: string;
    readonly message: string;
}
export interface TokenomicsConfigParse {
    readonly ok: boolean;
    readonly present: boolean;
    readonly entries: readonly TariffEntry[];
    readonly diagnostics: readonly TariffDiagnostic[];
}
export interface TariffRoute {
    readonly provider: string;
    readonly model: string;
}
export type TariffResolution = {
    readonly ok: true;
    readonly tariff: TariffEntry;
} | {
    readonly ok: false;
    readonly reason: 'absent' | 'unmatched' | 'ambiguous' | 'invalid';
    readonly diagnostic?: string;
};
/** Strict ISO timestamp with a real calendar date (rejects 2026-02-31 and invalid clock fields). */
export declare function parseIsoTimestamp(value: unknown): number | undefined;
/** Parse optional `.dsh/tokenomics.json`; invalid entries never hide valid unrelated ones. */
export declare function parseTokenomicsConfig(text: string | undefined): TokenomicsConfigParse;
/** Resolve one tariff by explicit provider, model, and consumption time. */
export declare function resolveTariff(entries: readonly TariffEntry[], route: TariffRoute, at: number): TariffResolution;
/** Read optional owner configuration from `<bound main checkout>/.dsh/tokenomics.json`. */
export declare function loadTokenomicsConfig(root: string): Promise<TokenomicsConfigParse>;
