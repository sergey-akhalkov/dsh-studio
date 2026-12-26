import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools';
import type { BacklogConfig } from './config.js';
import { type BilledCharge } from './tokenomics-accounting.js';
import { type TokenomicsCandidate, type TokenomicsWindowRecord } from './tokenomics-contract.js';
import { type TokenomicsConfigParse } from './tokenomics-tariffs.js';
/**
 * The bounded read-only tokenomics evidence boundary. Authorization, the bound
 * main project, and the derived scheduled window are validated before any
 * project or tariff read; the response contains aggregates only.
 */
type ObservedNumber = {
    readonly status: 'absent';
} | {
    readonly status: 'invalid';
    readonly reason: string;
} | {
    readonly status: 'value';
    readonly value: number;
};
export interface UsageTotalShape {
    readonly inputTokens: number;
    readonly cacheReadTokens: number;
    readonly cacheWriteTokens: number;
    readonly outputTokens: number;
    readonly totalTokens: number;
    readonly messages: number;
    readonly messagesWithUsage: number;
    readonly completeMessages: number;
}
export interface RouteUsageShape {
    readonly provider?: string;
    readonly model?: string;
    readonly resolved: boolean;
    readonly usage: UsageTotalShape;
    readonly attempts: number;
    readonly consumption?: readonly RouteConsumptionShape[];
}
export interface RouteConsumptionShape {
    readonly time: number;
    readonly usage: {
        readonly present?: boolean;
        readonly inputTokens: ObservedNumber;
        readonly cacheReadTokens: ObservedNumber;
        readonly cacheWriteTokens: ObservedNumber;
        readonly outputTokens: ObservedNumber;
        readonly totalTokens?: ObservedNumber;
    };
}
export interface EpisodeShape {
    readonly id: string;
    readonly sessionId: string;
    readonly start: number;
    readonly end: number;
    readonly durationMs: number;
    readonly activeMs: number;
    readonly steps: number;
    readonly toolCalls: number;
    readonly outcome: string;
    readonly verified: boolean;
    readonly verifiedResult: boolean;
    readonly finalOutcome?: string;
    readonly finalVerifiedResult?: boolean;
    readonly checkpoints: readonly {
        readonly at: number;
        readonly outcome: string;
        readonly verifiedCount: number;
    }[];
    readonly humanMessages: number;
    readonly failures: number;
    readonly children: readonly string[];
    readonly usage: UsageTotalShape;
}
export interface ProjectUsageEvidenceShape {
    readonly root: string;
    readonly window: {
        readonly from: number;
        readonly to: number;
    };
    readonly sessions: number;
    readonly excluded: number;
    readonly unlinkedChildren: number;
    readonly episodes: readonly EpisodeShape[];
    readonly omittedEpisodes: number;
    readonly usage: {
        readonly attributed: UsageTotalShape;
        readonly own: UsageTotalShape;
        readonly children: UsageTotalShape;
        readonly outsideEpisodes: UsageTotalShape;
        readonly unlinked: UsageTotalShape;
        readonly attempts: {
            readonly attributed: UsageTotalShape;
            readonly unresolved: UsageTotalShape;
            readonly independentDeltas: number;
            readonly cumulativeSnapshots: number;
            readonly alreadyRepresented: number;
            readonly ambiguous: number;
        };
    };
    readonly routes: readonly RouteUsageShape[];
    readonly comparisons?: readonly ComparisonShape[];
    readonly omittedComparisons?: number;
    readonly outcomes?: OutcomeAggregateShape;
    readonly cohort?: {
        readonly usage: UsageTotalShape;
        readonly routes: readonly RouteUsageShape[];
        readonly componentCoverage?: number;
        readonly attempts: {
            readonly attributed: UsageTotalShape;
            readonly unresolved: UsageTotalShape;
            readonly independentDeltas: number;
            readonly cumulativeSnapshots: number;
            readonly alreadyRepresented: number;
            readonly ambiguous: number;
        };
    };
    readonly attempts: readonly {
        readonly id: string;
        readonly sessionId: string;
        readonly seq: number;
        readonly time: number;
        readonly kind: string;
        readonly usage?: unknown;
    }[];
    readonly unlinked: readonly {
        readonly sessionId: string;
        readonly parentSession: string;
        readonly usage: UsageTotalShape;
        readonly attempts: readonly unknown[];
    }[];
    readonly outsideEpisodes: readonly {
        readonly sessionId: string;
        readonly usage: UsageTotalShape;
    }[];
    readonly coverage: {
        readonly steps: number;
        readonly stepsWithUsage: number;
        readonly messages: number;
        readonly messagesWithUsage: number;
        readonly stepCoverage: number;
        readonly messageCoverage: number;
        readonly componentCoverage: number;
        readonly routeCoverage: number;
        readonly attemptCoverage: number;
        readonly outcomeCoverage: number;
        readonly coverage: number;
    };
}
export interface ComparisonShape {
    readonly rowId: string;
    readonly label: string;
    readonly matched: boolean;
    readonly weekRelaxed?: boolean;
    readonly insufficient?: boolean;
    /** Eligible episodes where the signal fired in this observation window. */
    readonly fired?: number;
    readonly deltas?: {
        readonly verifiedShare?: number;
        readonly tokensP50?: number;
        readonly activeMinutesP50?: number;
        readonly activeMinutesP90?: number;
        readonly stepsPerHumanMessageP50?: number;
    };
    readonly treated?: {
        readonly n?: number;
        readonly verifiedShare?: number;
        readonly tokens?: {
            readonly n?: number;
            readonly p50?: number;
            readonly p90?: number;
        };
        readonly activeMinutes?: {
            readonly n?: number;
            readonly p50?: number;
            readonly p90?: number;
        };
    };
    readonly control?: {
        readonly n?: number;
        readonly verifiedShare?: number;
        readonly tokens?: {
            readonly n?: number;
            readonly p50?: number;
            readonly p90?: number;
        };
        readonly activeMinutes?: {
            readonly n?: number;
            readonly p50?: number;
            readonly p90?: number;
        };
    };
    readonly cohorts?: {
        readonly treated?: {
            readonly completed?: number;
            readonly verifiedResults?: number;
            readonly verifiedShare?: number;
            readonly overallCompletion?: number;
            readonly failureRate?: number;
            readonly cutRate?: number;
            readonly humanMessagesPerEpisode?: number;
            readonly tokensTotal?: number;
            readonly tokensPerVerifiedResult?: number;
        };
        readonly control?: {
            readonly completed?: number;
            readonly verifiedResults?: number;
            readonly verifiedShare?: number;
            readonly overallCompletion?: number;
            readonly failureRate?: number;
            readonly cutRate?: number;
            readonly humanMessagesPerEpisode?: number;
            readonly tokensTotal?: number;
            readonly tokensPerVerifiedResult?: number;
        };
    };
    readonly association?: string;
}
export interface OutcomeAggregateShape {
    readonly completed: number;
    readonly verified: number;
    readonly verifiedResult: number;
    readonly unverifiedCompleted: number;
    readonly failed: number;
    readonly cut: number;
    readonly blocked: number;
    readonly other: number;
    readonly open: number;
    readonly total: number;
    readonly outsideWindow?: number;
    readonly activeMinutes: {
        readonly n: number;
        readonly p50?: number;
        readonly p90?: number;
        readonly p95?: number;
    };
    readonly durationMinutes: {
        readonly n: number;
        readonly p50?: number;
        readonly p90?: number;
        readonly p95?: number;
    };
    readonly tokensPerEpisode: {
        readonly n: number;
        readonly p50?: number;
        readonly p90?: number;
        readonly p95?: number;
    };
    readonly cohortTokens?: number;
}
export interface ProjectUsageQueryShape {
    readonly root: string;
    readonly from: number;
    readonly to: number;
    readonly exclude?: readonly string[];
    readonly include?: readonly string[];
    readonly kind?: 'workload' | 'research';
}
export type ProjectUsageResultShape = {
    readonly ok: true;
    readonly evidence: ProjectUsageEvidenceShape;
} | {
    readonly ok: false;
    readonly reason: string;
    readonly remedy: string;
};
export interface TokenomicsEvidenceSource {
    collectProjectUsageEvidence(query: ProjectUsageQueryShape): Promise<ProjectUsageResultShape>;
}
export interface TokenomicsEvidenceRequest {
    readonly window?: string;
    readonly root?: string;
    readonly exclude?: readonly string[];
}
export interface TokenomicsEvidenceDeps {
    readonly boundRoot: string;
    readonly automationCheckout: string;
    readonly config: BacklogConfig;
    readonly callerPrompt: string;
    readonly callerSessionId?: string;
    readonly now: number;
    readonly runStart?: number;
    readonly source?: TokenomicsEvidenceSource;
    readonly loadRecords?: () => Promise<readonly TokenomicsWindowRecord[]>;
    readonly records?: readonly TokenomicsWindowRecord[];
    readonly loadTariffs?: (root: string) => Promise<TokenomicsConfigParse>;
    readonly researchSessions?: readonly string[];
    readonly loadResearchSessions?: () => Promise<readonly string[]>;
    readonly billedCharges?: readonly BilledCharge[];
    readonly candidates?: readonly TokenomicsCandidate[];
    readonly maxBytes?: number;
    readonly isDirectory?: (path: string) => boolean;
}
export type TokenomicsEvidenceFailure = {
    readonly ok: false;
    readonly reason: string;
    readonly remedy: string;
};
export type TokenomicsEvidenceResult = ({
    readonly ok: true;
} & Record<string, unknown>) | TokenomicsEvidenceFailure;
export declare function renderTokenomicsEvidence(value: unknown): string;
/** Collect the bounded tokenomics evidence bundle for one authorized scheduled window. */
export declare function collectTokenomicsEvidence(request: TokenomicsEvidenceRequest, deps: TokenomicsEvidenceDeps): Promise<TokenomicsEvidenceResult>;
export interface TokenomicsEvidenceSeams {
    readonly resolveRoot: (exec: ToolRunContext) => string;
    readonly readConfig: (root: string) => BacklogConfig;
    readonly mainRoot: (exec: ToolRunContext) => string | undefined;
    readonly callerPrompt: (exec: ToolRunContext) => string | undefined | Promise<string | undefined>;
    readonly callerSessionId?: (exec: ToolRunContext) => string | undefined;
    readonly now: () => number;
    readonly runStart?: (exec: ToolRunContext) => number;
    readonly evidenceService?: () => TokenomicsEvidenceSource | undefined;
    readonly readWindows?: (checkoutPath: string) => Promise<readonly TokenomicsWindowRecord[]>;
    readonly loadTariffs?: (root: string) => Promise<TokenomicsConfigParse>;
    readonly candidates?: readonly TokenomicsCandidate[];
    readonly billedCharges?: readonly BilledCharge[];
    readonly maxBytes?: number;
    readonly isDirectory?: (path: string) => boolean;
}
export declare function buildTokenomicsEvidenceTool(seams: TokenomicsEvidenceSeams): ToolDefinition;
export {};
