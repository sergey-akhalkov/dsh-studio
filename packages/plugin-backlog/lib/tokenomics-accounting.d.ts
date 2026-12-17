import { type MeasurementMode, type Observed, type SupportedRange, type TokenomicsUsageTotals, type UsageComponents } from './tokenomics-contract.js';
import { type TariffEntry } from './tokenomics-tariffs.js';
/**
 * Deterministic tokenomics arithmetic. Missing, invalid, and explicit zero
 * quantities stay distinct; incompatible units or currencies are preserved
 * separately and never blended into one total.
 */
export type ComponentCostResult = {
    readonly ok: true;
    readonly cost: number;
    readonly currency?: string;
    readonly contributions: {
        readonly input: number;
        readonly cacheRead: number;
        readonly cacheWrite: number;
        readonly output: number;
    };
} | {
    readonly ok: false;
    readonly reason: string;
    readonly missing?: readonly string[];
};
type TariffRateFields = Pick<TariffEntry, 'inputPerMillion' | 'cacheReadPerMillion' | 'cacheWritePerMillion' | 'outputPerMillion' | 'currency'>;
/**
 * `(I*Pi + R*Pr + W*Pw + O*Po) / 1e6`. `totalTokens` is never an input; a zero
 * component contributes zero even without a price, while an absent/invalid
 * component or a positive component without a valid price makes the whole
 * estimate unknown.
 */
export declare function estimateComponentCost(usage: UsageComponents, tariff: TariffRateFields): ComponentCostResult;
export interface BilledCharge {
    readonly amount: number;
    readonly currency: string;
    readonly population?: string;
    readonly unit?: string;
    readonly attributable?: boolean;
    readonly confirmed?: boolean;
    readonly additional?: boolean;
    readonly subscription?: boolean;
    readonly refs?: readonly string[];
}
export interface EstimatedAmount {
    readonly amount?: number;
    readonly currency?: string;
    readonly population?: string;
    readonly complete?: boolean;
    readonly reason?: string;
    readonly calculation?: ComponentCostResult;
}
export interface ResourceAmount {
    readonly amount: number;
    readonly unit: string;
    readonly population?: string;
    readonly currency?: string;
    readonly quotaUnit?: string;
    readonly kind?: 'resource' | 'quota' | 'tokens';
    readonly additional?: boolean;
}
export interface AccountingEntry {
    readonly mode: MeasurementMode;
    readonly unit: string;
    readonly currency?: string;
    readonly population: string;
    readonly amount?: number;
    readonly status: 'supported' | 'unknown';
    readonly reason?: string;
    readonly additional?: boolean;
    readonly allocation?: boolean;
    readonly quotaUnit?: string;
}
export interface AccountModesResult {
    readonly mode: MeasurementMode | 'unknown';
    readonly entries: readonly AccountingEntry[];
    readonly totals: readonly {
        readonly population: string;
        readonly mode: MeasurementMode;
        readonly unit: string;
        readonly currency?: string;
        readonly amount: number;
        readonly quotaUnit?: string;
    }[];
    readonly unknown: readonly string[];
    readonly compatible: boolean;
}
/**
 * Apply `billed > estimated`, keep native resource consumption beside monetary
 * values, and preserve incompatible currencies, populations, and quota units
 * as separate totals with no fabricated global sum.
 */
export declare function accountModes(input: {
    readonly billed?: readonly BilledCharge[];
    readonly estimated?: readonly EstimatedAmount[];
    readonly resource?: readonly ResourceAmount[];
}): AccountModesResult;
export interface SubscriptionAllocationInput {
    readonly subscriptionAmount?: number;
    readonly currency?: string;
    readonly allocationBasis?: string;
    readonly billingPeriodFrom?: string;
    readonly billingPeriodTo?: string;
    readonly billingPeriodQuotaUnits?: number;
    readonly taskQuotaUnits?: number;
    /** Basis of the task quota observation; must equal allocationBasis. */
    readonly taskBasis?: string;
    /** Unit of the task quota observation; must equal quotaUnit when both are supplied. */
    readonly taskUnit?: string;
    readonly quotaUnit?: string;
    /** Period over which the task and full billing-period consumption were confirmed. */
    readonly observedPeriodFrom?: string;
    readonly observedPeriodTo?: string;
    /** Optional explicit period completeness flag; the interval must still cover the billing period. */
    readonly billingPeriodComplete?: boolean;
}
export type SubscriptionAllocationResult = {
    readonly ok: true;
    readonly allocatedCost: number;
    readonly currency?: string;
    readonly basis: string;
    readonly isAllocation: true;
    readonly confirmedPaymentSaving: false;
    readonly formula: 'SubscriptionAmount*TaskQuotaUnits/BillingPeriodQuotaUnits';
} | {
    readonly ok: false;
    readonly reason: string;
};
/**
 * Allocate a share of a fixed subscription expense. Requires the amount, basis,
 * complete billing period, positive period denominator, and compatible task
 * basis. Never represents quota reduction as a confirmed payment saving.
 */
export declare function allocateSubscription(input: SubscriptionAllocationInput): SubscriptionAllocationResult;
export interface ContributionUsage {
    readonly inputTokens?: number | Observed<number>;
    readonly cacheReadTokens?: number | Observed<number>;
    readonly cacheWriteTokens?: number | Observed<number>;
    readonly outputTokens?: number | Observed<number>;
}
export interface ExactlyOnceAttempt {
    readonly id: string;
    readonly kind?: 'independent-delta' | 'cumulative' | 'already-represented' | 'ambiguous';
    readonly usage?: ContributionUsage;
    readonly cost?: number;
    readonly currency?: string;
    readonly unit?: string;
    readonly episodeId?: string;
    readonly sessionId?: string;
    readonly outsideEpisode?: boolean;
    readonly unlinked?: boolean;
    readonly representedBy?: string;
}
export interface ExactlyOnceChild {
    readonly sessionId: string;
    readonly parentSession?: string;
    readonly episodeId?: string;
    readonly attributed?: boolean;
    readonly alreadyIncluded?: boolean;
    readonly cost?: number;
    readonly currency?: string;
    readonly unit?: string;
    readonly usage?: ContributionUsage;
    readonly inheritedUsage?: ContributionUsage;
    readonly inheritedEventCount?: number;
    readonly attempts?: readonly ExactlyOnceAttempt[];
}
export interface AccountingBucket {
    readonly count: number;
    readonly usage: {
        readonly inputTokens: number;
        readonly cacheReadTokens: number;
        readonly cacheWriteTokens: number;
        readonly outputTokens: number;
    };
    readonly costByUnit: Readonly<Record<string, number>>;
    readonly ids: readonly string[];
}
export interface ExactlyOnceResult {
    readonly attributed: AccountingBucket;
    readonly unresolved: AccountingBucket;
    readonly outside: AccountingBucket;
    readonly unlinked: AccountingBucket;
    readonly alreadyRepresented: AccountingBucket;
    readonly copiedPrefixesIgnored: number;
    readonly compatible: boolean;
    readonly incompatibleUnits: readonly string[];
}
/**
 * Include each supported attempt and attributed child contribution once.
 * Copied inheritable prefixes, represented observations, ambiguous attempts,
 * outside-episode work, and unlinked child consumption stay separate.
 */
export declare function accountExactlyOnce(input: {
    readonly attempts?: readonly ExactlyOnceAttempt[];
    readonly children?: readonly ExactlyOnceChild[];
    readonly copiedPrefixes?: readonly {
        readonly sessionId: string;
        readonly id?: string;
        readonly cost?: number;
        readonly usage?: ContributionUsage;
    }[];
}): ExactlyOnceResult;
export interface EffectivenessEpisode {
    readonly id: string;
    readonly start: number;
    readonly end?: number;
    readonly completedAt?: number;
    readonly outcome: string;
    readonly verifiedResult?: boolean;
    readonly verified?: boolean;
    readonly checkpoints?: readonly {
        readonly outcome: string;
        readonly verifiedCount: number;
    }[];
    readonly cost?: number;
}
export interface EffectivenessAttempt {
    readonly id?: string;
    readonly episodeId: string;
    readonly cost?: number;
    readonly mode?: MeasurementMode;
    readonly unit?: string;
    readonly cutoff?: number;
}
export interface EffectivenessCohort {
    readonly from: number;
    readonly to: number;
    readonly mode: MeasurementMode;
    readonly unit: string;
    readonly horizonDays?: number;
    readonly minimumVerified?: number;
    readonly minimumAttempts?: number;
}
export type CostPerVerifiedResult = {
    readonly ok: true;
    readonly value: number;
    readonly verifiedResults: number;
    readonly totalCost: number;
    readonly attempts: number;
    readonly verifiedEpisodeIds: readonly string[];
    readonly unverifiedCompleted: readonly string[];
    readonly openEpisodes: readonly string[];
    readonly mode: MeasurementMode;
    readonly unit: string;
    readonly horizonDays: number;
    readonly cutoff: number;
    readonly cohort: {
        readonly from: number;
        readonly to: number;
    };
} | {
    readonly ok: false;
    readonly reason: string;
};
/**
 * `Sum(attributed cost of all attempts in C) / verified results in C` over one
 * comparable cohort, mode, unit, horizon, and cutoff. Work in progress and
 * completions after the cutoff stay visible but never enter that cutoff's denominator.
 */
export declare function costPerVerifiedResult(input: {
    readonly episodes: readonly EffectivenessEpisode[];
    readonly attempts?: readonly EffectivenessAttempt[];
    readonly cohort?: EffectivenessCohort;
    readonly from?: number;
    readonly to?: number;
    readonly mode?: MeasurementMode;
    readonly unit?: string;
    readonly horizonDays?: number;
    readonly minimumVerified?: number;
    readonly minimumAttempts?: number;
}): CostPerVerifiedResult;
export interface CohortEffectiveness {
    readonly improved: boolean;
    readonly status: 'improved' | 'not-improved' | 'incompatible-or-insufficient';
    readonly reason: string;
    readonly guardrailsPreserved?: boolean;
}
/** Lower expenditure alone is not an economic improvement; CPVR must fall on a compatible basis. */
export declare function assessCohortEffectiveness(input: {
    readonly baseline: CostPerVerifiedResult;
    readonly alternative: CostPerVerifiedResult;
    readonly guardrailsPreserved?: boolean;
    readonly lowerExpenditure?: boolean;
}): CohortEffectiveness;
/** Presence-aware sum of observed usage into the bounded summary shape. */
export declare function summarizeObservedUsage(observations: readonly (UsageComponents | undefined)[]): TokenomicsUsageTotals;
/** Validate supported saving bounds; returns midpoint and relative uncertainty when usable. */
export declare function savingEstimate(range: SupportedRange): {
    readonly midpoint: number;
    readonly uncertainty: number;
} | undefined;
export {};
