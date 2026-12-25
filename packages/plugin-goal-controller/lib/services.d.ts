import { type BlockerCategory, type BlockerCheck, type CompletionEvidence, type ExecutionRecord, type GoalLike, type ValidatedBlocker, type VerificationResult } from './core.js';
export interface EvaluatorPolicy {
    readonly provider: string;
    readonly preset: string;
    readonly model?: string;
    readonly reasoningEffort?: string;
}
/** Host config alias for the evaluator policy shape. */
export type ResolvedEvaluatorConfig = EvaluatorPolicy;
export interface OwnerDependencyProbe {
    readonly category: BlockerCategory;
    readonly command: string;
    readonly args?: readonly string[];
    readonly timeoutMs?: number;
}
export interface GoalEvaluatorOptions {
    readonly policy: EvaluatorPolicy;
    readonly timeoutMs: number;
    readonly probes?: readonly OwnerDependencyProbe[];
    readonly now?: () => number;
    readonly getAgent: (sessionId: string) => unknown;
    readonly getSubagents: () => unknown;
    readonly mechanicalVerify: (input: {
        readonly workspace: string;
        readonly goal: GoalLike;
        readonly criteria: readonly string[];
        readonly evidence: readonly CompletionEvidence[];
    }) => Promise<VerificationResult> | VerificationResult;
    readonly workspaceOf?: (agent: unknown) => string | undefined;
    readonly runProbe?: (command: string, args: readonly string[], options: {
        cwd: string;
        env: Record<string, string>;
        timeoutMs: number;
    }) => Promise<{
        status: number | null;
        error?: unknown;
    }> | {
        status: number | null;
        error?: unknown;
    };
}
export interface GoalEvaluatorServices {
    readonly verifier: {
        verify(input: {
            readonly goal: GoalLike & {
                readonly activation?: string;
            };
            readonly record: ExecutionRecord;
            readonly criteria: readonly string[];
            readonly evidence: readonly CompletionEvidence[];
            readonly source: 'model' | 'checkpoint' | 'semantic';
        }): Promise<VerificationResult>;
    };
    readonly blockerVerifier: {
        verify(input: {
            readonly agent: unknown;
            readonly proposal: Record<string, unknown>;
            readonly goal: GoalLike;
        }): Promise<BlockerCheck>;
    };
    readonly blockerResolver: {
        resolve(input: {
            readonly agent: unknown;
            readonly blocker: ValidatedBlocker;
            readonly event: unknown;
        }): Promise<'resolved' | 'unresolved' | 'unknown'>;
    };
    readonly independentWorkAssessor: {
        assess(input: {
            readonly agent: unknown;
            readonly goal: GoalLike;
            readonly blocker: ValidatedBlocker;
            readonly event: unknown;
        }): Promise<{
            readonly independentWork: true;
            readonly nextAction: string;
        } | {
            readonly independentWork: false;
            readonly reason: string;
        } | undefined>;
    };
}
export declare function createGoalEvaluatorServices(rawOptions: GoalEvaluatorOptions): GoalEvaluatorServices;
