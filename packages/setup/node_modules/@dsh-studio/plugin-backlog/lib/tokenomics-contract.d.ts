/**
 * The frozen tokenomics vocabulary shared by evidence, accounting, ranking,
 * window ownership, publication, the bundled skill, and synthetic fixtures.
 * It carries no transcript, raw event, credential, or commercial value.
 */
export declare const TOKENOMICS_JOB = "tokenomics";
export declare const TOKENOMICS_LABEL = "tokenomics";
export declare const TOKENOMICS_SKILL = "backlog-tokenomics";
export declare const TOKENOMICS_TARIFF_RELATIVE_PATH = ".dsh/tokenomics.json";
export declare const TOKENOMICS_WINDOW_LABELS: readonly ["current", "previous", "recent", "historical"];
export type TokenomicsWindowLabel = (typeof TOKENOMICS_WINDOW_LABELS)[number];
export declare const TOKENOMICS_DAY_MS: number;
export type MeasurementMode = 'billed' | 'estimated' | 'resource';
export type FindingType = 'optimization' | 'measurement-gap';
export type EvidenceLevel = 'signal' | 'measured' | 'verified';
export type ClaimKind = 'direct' | 'comparative' | 'statistical';
export type BaselineSource = 'controlled' | 'comparable' | 'historical' | 'budget';
/** The single tested initial policy; calibration edits this location only. */
export declare const TOKENOMICS_POLICY: {
    readonly currentObservations: 1;
    readonly directSamples: 3;
    readonly comparativePerSide: 10;
    readonly statisticalPerSide: 20;
    readonly coverage: 0.8;
    readonly uncertainty: 0.25;
    readonly horizonDaysMin: 7;
    readonly horizonDaysMax: 30;
    readonly investigationBudgetMinutes: 30;
    readonly maxExperiments: 1;
    readonly maxRepetitions: 3;
    readonly experimentBudgetMinutes: 5;
};
export type Observed<T> = {
    readonly status: 'absent';
} | {
    readonly status: 'invalid';
    readonly reason: string;
} | {
    readonly status: 'value';
    readonly value: T;
};
export interface UsageComponents {
    readonly inputTokens: Observed<number>;
    readonly cacheReadTokens: Observed<number>;
    readonly cacheWriteTokens: Observed<number>;
    readonly outputTokens: Observed<number>;
    readonly totalTokens?: Observed<number>;
}
export interface TokenomicsUsageTotals {
    readonly inputTokens: number;
    readonly cacheReadTokens: number;
    readonly cacheWriteTokens: number;
    readonly outputTokens: number;
    readonly totalTokens: number;
    readonly messages: number;
    readonly messagesWithUsage: number;
    readonly completeMessages: number;
}
export interface SupportedRange {
    readonly lower: number;
    readonly upper: number;
}
export interface TokenomicsBaseline {
    readonly cost: number;
    readonly unit: string;
    readonly source: BaselineSource;
    readonly attainable?: boolean;
    readonly samples?: number;
    readonly conditions?: readonly string[];
    readonly provenance?: string;
}
export type GuardrailName = 'verified-completion' | 'overall-completion' | 'failures-and-cuts' | 'active-time-p50' | 'active-time-p90' | 'verification' | 'owner-autonomy' | 'process-effort' | 'cost-per-verified-result' | 'workload' | 'route' | 'tariff' | 'cache';
export interface GuardrailCheck {
    readonly name: GuardrailName;
    readonly status: 'preserved' | 'regressed' | 'unknown';
    readonly before?: number;
    readonly after?: number;
    readonly detail?: string;
}
export interface MeasurementGap {
    readonly id: string;
    readonly component: string;
    readonly missingMeasurement: string;
    readonly blockedDecision: string;
    readonly observedExposure: number;
    /** Exposure confirmed in the current observation window; historical-only gaps never qualify. */
    readonly currentExposure?: number;
    readonly unit: string;
    readonly coverage?: number;
    readonly checkedSources: readonly string[];
    readonly acceptance: readonly string[];
    readonly savings: 'unknown';
}
export interface TokenomicsCandidate {
    readonly id: string;
    readonly type: FindingType;
    readonly component: string;
    readonly mechanism: string;
    readonly missingMeasurement?: string;
    readonly mode: MeasurementMode;
    readonly unit: string;
    readonly currency?: string;
    readonly claim: ClaimKind;
    readonly occurrences: number;
    readonly independentSamples: number;
    readonly baselineSamples?: number;
    readonly currentExposure: number;
    readonly observedCost: number;
    readonly baseline?: TokenomicsBaseline;
    readonly supportedRange?: SupportedRange;
    readonly coverage: number;
    readonly mechanismEvidence?: string;
    readonly guardrails: readonly GuardrailCheck[];
    readonly verification?: string;
    readonly persistence?: number;
    readonly cacheCondition?: string;
    readonly population?: string;
    readonly sharedMechanism?: string;
    readonly material?: boolean;
    readonly covered?: boolean;
    readonly refs?: readonly string[];
    readonly acceptance?: readonly string[];
    readonly gap?: MeasurementGap;
}
export interface QualifiedCandidate extends TokenomicsCandidate {
    readonly level: EvidenceLevel;
    readonly gates: readonly string[];
    readonly estimatedSaving?: number;
    readonly uncertainty?: number;
}
export interface FindingIdentity {
    readonly type: FindingType;
    readonly component: string;
    readonly mechanism: string;
    readonly missingMeasurement?: string;
}
export interface PrivateReport {
    readonly runId: string;
    readonly job: typeof TOKENOMICS_JOB;
    readonly window: {
        readonly instant: number;
        readonly from: number;
        readonly to: number;
        readonly label: TokenomicsWindowLabel;
    };
    readonly mode: MeasurementMode | 'unknown';
    readonly candidates: readonly QualifiedCandidate[];
    readonly selected?: FindingIdentity;
    readonly rejected: readonly {
        readonly id: string;
        readonly reason: string;
    }[];
    readonly limitations: readonly string[];
    readonly coverage: Readonly<Record<string, number | undefined>>;
    readonly experiments?: readonly {
        readonly candidateId: string;
        readonly repetitions: number;
        readonly minutes: number;
        readonly outcome: string;
    }[];
    readonly followUp?: TokenomicsFollowUp;
    readonly research?: {
        readonly usage: TokenomicsUsageTotals;
        readonly cost?: number;
        readonly cutoff: number;
        readonly partial: boolean;
        readonly coverage?: number;
    };
    readonly diagnostics: readonly string[];
}
export interface TokenomicsWindowRecord {
    readonly instant: number;
    readonly state: 'claimed' | 'pending' | 'published' | 'quiet' | 'withheld';
    readonly outcome?: 'published' | 'quiet' | 'withheld' | 'pending';
    readonly report?: string;
    /** Private follow-up verdicts produced while investigating this occurrence. */
    readonly followUps?: readonly TokenomicsFollowUpRecord[];
    readonly owner?: {
        readonly runId: string;
        readonly attempt: string;
        readonly sessionId?: string;
    };
    readonly leaseExpiresAt?: number;
    readonly selection?: TokenomicsFrozenIntent;
    readonly frozenAt?: string;
    readonly updatedAt?: string;
    readonly rejection?: string;
    readonly rejectionDiagnostics?: readonly string[];
    readonly researchSessions?: readonly string[];
    readonly schedule?: {
        readonly first: number;
        readonly intervalMs: number;
    };
}
export interface TokenomicsFrozenIntent {
    readonly window: {
        readonly instant: number;
        readonly from: number;
        readonly to: number;
        readonly label: TokenomicsWindowLabel;
    };
    readonly mode: MeasurementMode;
    readonly type: FindingType;
    readonly candidateId: string;
    readonly title: string;
    readonly fingerprint: string;
    readonly occurrence: string;
    readonly runId: string;
    readonly intent: 'create' | 'comment' | 'reopen';
    readonly bodyDigest: string;
    readonly metadataDigest: string;
    readonly body: string;
    readonly labels: readonly string[];
}
export interface TokenomicsWindowSuccess {
    readonly ok: true;
    readonly action: 'claim' | 'freeze' | 'complete' | 'recover' | 'read';
    readonly record?: TokenomicsWindowRecord;
    readonly records: readonly TokenomicsWindowRecord[];
    readonly replayed?: boolean;
    readonly discarded?: readonly number[];
}
export interface TokenomicsWindowFailure {
    readonly ok: false;
    readonly reason: string;
    readonly remedy: string;
}
export type TokenomicsWindowResult = TokenomicsWindowSuccess | TokenomicsWindowFailure;
export type WindowOutcome = 'published' | 'quiet' | 'withheld';
export interface TokenomicsFollowUpTarget {
    readonly candidateId: string;
    readonly baselineCost: number;
    readonly targetCost: number;
    readonly unit: string;
    readonly mode: MeasurementMode;
    readonly guardrails?: readonly GuardrailCheck[];
    readonly acceptance?: readonly string[];
}
export interface TokenomicsFollowUpObservation {
    readonly windowFrom?: number;
    readonly windowTo?: number;
    readonly comparable: boolean;
    readonly inactive?: boolean;
    readonly observedCost?: number;
    readonly samples: number;
    readonly unit?: string;
    readonly mode?: MeasurementMode;
    readonly guardrails?: readonly GuardrailCheck[];
    readonly mergedWithoutMeasurement?: boolean;
}
export interface TokenomicsFollowUp {
    readonly status: 'improved' | 'missed-target' | 'regressed' | 'pending';
    readonly remainingLoss?: number;
    readonly improvement?: number;
    readonly reason: string;
    readonly stopRecurrence: boolean;
    readonly autoClose: false;
    readonly ownerApproval: false;
}
/** A private follow-up verdict associated with one canonical finding or issue. */
export interface TokenomicsFollowUpRecord {
    readonly candidateId?: string;
    readonly type?: FindingType;
    readonly component: string;
    readonly mechanism: string;
    readonly issue?: number;
    readonly followUp: TokenomicsFollowUp;
}
