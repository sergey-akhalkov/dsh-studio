import type { Context } from '@deepseek-ai/cordis';
import type { ContextFormed } from '@deepseek-ai/dsh-llm';
import z from '@deepseek-ai/schemastery';
declare module '@deepseek-ai/dsh-llm' {
    interface MessageSourceMap {
        'goal-continuity': {
            kind: 'goal-continuity';
        } & ContextFormed;
    }
}
/** Cordis plugin name, equal to the package name. */
export declare const name = "@dsh-studio/plugin-goal-continuity";
/** Services the supervisor and the checkpoint tool need. */
export declare const inject: string[];
/**
 * Optional Workflows service used for managed checkpoint coverage, capacity
 * deferrals, remedy lineage, standalone start bindings and the independent
 * completion guard. The service is absent unless Workflows provides it; absence
 * preserves legacy checkpoint behavior.
 */
export declare const MANAGED_EXECUTION_SERVICE = "workflowsExecution";
export interface ManagedCheckpointHostBinding {
    readonly coverage?: unknown;
    readonly deferral?: unknown;
    readonly remedyLineage?: unknown;
    /** Verified non-inline pending identities, deduplicated into derivedRemaining. */
    readonly pending?: {
        readonly queuedLaneIds?: readonly string[];
        readonly overflowLaneIds?: readonly string[];
        readonly obligationIds?: readonly string[];
        readonly queuedCount?: number;
        readonly overflowCount?: number;
        readonly obligationCount?: number;
    };
}
export interface ManagedCheckpointPrepareRequest {
    readonly workspace: string;
    readonly sessionId: string;
    readonly turn: number;
    readonly checkpointId: string;
    readonly callId: string;
    readonly sequence?: number;
    readonly outcome: 'done' | 'continue';
    readonly arguments: Readonly<Record<string, unknown>>;
    readonly previousRecord?: Readonly<Record<string, unknown>>;
    readonly legacyAutomation: boolean;
    readonly now: number;
}
export interface ManagedCompletionGuardRequest {
    readonly workspace: string;
    readonly sessionId: string;
    readonly turn: number;
    readonly checkpointId: string;
    readonly callId: string;
    readonly sequence?: number;
    readonly outcome: 'done';
    readonly arguments: Readonly<Record<string, unknown>>;
    readonly legacyAutomation: boolean;
}
export interface ManagedLaneStartRequest {
    readonly workspace: string;
    readonly sessionId: string;
    readonly turn?: number;
    readonly checkpointId: string;
    readonly laneId: string;
    readonly kind: 'plan' | 'checkpoint';
    readonly change?: string;
    readonly n?: number;
    readonly arguments: Readonly<Record<string, unknown>>;
    readonly cwd?: string;
}
export interface ManagedLaneStartResolution {
    readonly laneKey: string;
    readonly fingerprint: string;
    readonly mode: 'read' | 'write';
    readonly scope?: readonly string[];
    readonly root?: string;
    readonly store?: string;
    readonly cwd?: string;
    readonly owner?: string;
    readonly assignmentId?: string;
    readonly checkpointId?: string;
    readonly confirmed?: boolean;
    readonly exited?: boolean;
    readonly childId?: string;
    readonly planKey?: string;
    readonly rootSessionId?: string;
    readonly executionId?: string;
    readonly scopeRevision?: number;
    readonly generation?: number;
    readonly originTurn?: number;
}
export interface ManagedCheckpointHost {
    prepareCheckpoint?(request: ManagedCheckpointPrepareRequest): Promise<ManagedCheckpointHostBinding | undefined> | ManagedCheckpointHostBinding | undefined;
    completionRefusal?(request: ManagedCompletionGuardRequest): Promise<string | undefined> | string | undefined;
    resolveLaneStart?(request: ManagedLaneStartRequest): Promise<ManagedLaneStartResolution | undefined> | ManagedLaneStartResolution | undefined;
}
/** Independent user-decision review policy nested under `blockReview`. */
export interface BlockReviewConfig {
    /** Review proposed blocks at all (default true); the supervisor keeps running when false. */
    enabled?: boolean;
    /** Review a goal-round `ask_user_question` call too (default true). */
    reviewQuestions?: boolean;
    /** Registered subagent provider that starts the reviewer (default `spawn`). */
    provider?: string;
    /** Reviewer model; omitted provider options fall back to the provider defaults. */
    model?: string;
    /** Reviewer reasoning effort; same fallback as `model`. */
    reasoningEffort?: string;
    /** Read-only preset the reviewer child joins (default `goal-reviewer`). */
    reviewerPreset?: string;
    /** The goal tool's `blockedAfterConsecutiveRounds`; the gate reviews at this round (default 3). */
    blockedAfterConsecutiveRounds?: number;
    /** One review's wall-clock bound in milliseconds (default 300000). */
    timeoutMs?: number;
    /** Reviews a single goal may start (default 3); a reused verdict is free. */
    maxReviewsPerGoal?: number;
    /** Policy for a target error, timeout, or malformed verdict (default `deny`). */
    onReviewError?: 'deny' | 'allow';
    /** Policy for a missing provider, preset, or child-scope restriction (default `allow`). */
    onUnavailable?: 'deny' | 'allow';
    /** Policy once `maxReviewsPerGoal` is reached (default `deny`). */
    onExhausted?: 'deny' | 'allow';
}
/** Compaction-recovery policy nested under `recovery`. */
export interface RecoveryConfig {
    /** Recover a terminal agent stop with one compaction and resume (default true). */
    enabled?: boolean;
    /** Changed-route retries before a block (0-10, default 3; 0 blocks as before). */
    maxContinuityStops?: number;
}
/** Work-checkpoint policy nested under `checkpoint`. */
export interface CheckpointConfig {
    /** Gate-only retirement switch: false keeps the tool and record, disables every checkpoint gate (default true). */
    automation?: boolean;
    /** Steer the bounded request at `stepInterval` without enabling any gate (default false). */
    periodic?: boolean;
    /** Require a checkpoint at a substantial pause (default true). */
    enabled?: boolean;
    /** A turn needs at least this many tool calls before the checkpoint is required (default 4). */
    minToolCalls?: number;
    /** Also require a successful write or worker start (default true). */
    requireWrite?: boolean;
    /** Refusals allowed per turn before the close is allowed UNCHECKED (default 3). */
    maxBlocks?: number;
    /** Require a tagged worker start after a parallel checkpoint (default true). */
    enforceParallel?: boolean;
    /** Bound for the injected checkpoint request (default 1200 characters). */
    maxMessageChars?: number;
    /** Model steps between mid-turn checkpoint requests (default 40). */
    stepInterval?: number;
    /** Consecutive checkpoints a bottleneck may persist before a route change (default 2). */
    bottleneckAge?: number;
    /** Checkpoints a lane's state may stay unchanged before the request names it (default 2). */
    laneStaleCheckpoints?: number;
}
/** Row configuration. Every field is optional; omission selects the documented default. */
export interface Config {
    /** Supervise goals at all (default true). */
    enabled?: boolean;
    /**
     * Run the legacy continuity supervisor (default true). When false, the
     * supervisor, assumptions, and blocker review are retired while the
     * work_checkpoint tool and checkpoint close gates remain available for the
     * Goal Controller.
     */
    supervise?: boolean;
    /**
     * Resume an active goal observed after process start (default `unattended`):
     * `false` never resumes, `true` and `unattended` resume under the restart table.
     */
    resumeAfterRestart?: boolean | 'unattended';
    /** Re-arm after a user abort of a turn that is not a goal round (default `never`). */
    resumeAfterUserStop?: 'non-goal' | 'never';
    /** Create a goal for an eligible turn that has none (default `substantial`). */
    autoGoal?: 'checkpoint' | 'substantial' | 'off';
    /** Tool calls a substantial auto-goal turn needs (default 20). */
    autoGoalMinToolCalls?: number;
    /** Idle watchdog period in seconds; 0 disables it (default 30). */
    watchdogSeconds?: number;
    /** Idle time after a settled round before the watchdog may resume (default 60). */
    watchdogGraceSeconds?: number;
    /** Allow an authenticated assumed default on a timed `pending` result (default true). */
    defaultOnPending?: boolean;
    /**
     * Which declared defaults an assumption may take (default `operational`):
     * `operational` admits a workspace means only, `reversible` also admits a
     * reversible restore-after change to a resource a covering grant names.
     */
    assumptionPolicy?: 'operational' | 'reversible';
    /** Compaction recovery of terminal agent stops (default enabled). */
    recovery?: RecoveryConfig;
    /** Automatic resumes allowed per session (default 20). */
    maxSessionResumes?: number;
    /** Rounds added by one cap extension (default 1000). */
    roundExtension?: number;
    /** Cap extensions allowed per goal (default 2). */
    maxRoundExtensions?: number;
    /** Upper bound for a goal's round cap (default 5000). */
    hardMaxGoalRounds?: number;
    /** Independent review of a proposed goal block (enabled by default). */
    blockReview?: BlockReviewConfig;
    /** Structured work checkpoint at a substantial pause (enabled by default). */
    checkpoint?: CheckpointConfig;
    /** Deprecated and ignored: accepted so an older profile still loads. */
    speedReview?: Record<string, unknown>;
}
/** Fully resolved block-review policy; the plugin never runs on partial values. */
export interface ResolvedBlockReviewConfig {
    readonly enabled: boolean;
    readonly reviewQuestions: boolean;
    readonly provider: string;
    readonly model: string;
    readonly reasoningEffort: string;
    readonly reviewerPreset: string;
    readonly blockedAfterConsecutiveRounds: number;
    readonly timeoutMs: number;
    readonly maxReviewsPerGoal: number;
    readonly onReviewError: 'deny' | 'allow';
    readonly onUnavailable: 'deny' | 'allow';
    readonly onExhausted: 'deny' | 'allow';
}
/** Fully resolved work-checkpoint policy; the plugin never runs on partial values. */
export interface ResolvedCheckpointConfig {
    /** Retained for tool/record availability; false means the gates are silent. */
    readonly automation: boolean;
    /** Whether the periodic notice runs while `automation` stays false. */
    readonly periodic: boolean;
    readonly enabled: boolean;
    readonly minToolCalls: number;
    readonly requireWrite: boolean;
    readonly maxBlocks: number;
    readonly enforceParallel: boolean;
    readonly maxMessageChars: number;
    readonly stepInterval: number;
    readonly bottleneckAge: number;
    readonly laneStaleCheckpoints: number;
}
/** Fully resolved compaction-recovery policy. */
export interface ResolvedRecoveryConfig {
    readonly enabled: boolean;
    readonly maxContinuityStops: number;
}
/** Fully resolved configuration; the plugin never runs on partial values. */
export interface ResolvedConfig {
    readonly enabled: boolean;
    readonly supervise: boolean;
    readonly resumeAfterRestart: boolean | 'unattended';
    readonly resumeAfterUserStop: 'non-goal' | 'never';
    readonly autoGoal: 'checkpoint' | 'substantial' | 'off';
    readonly autoGoalMinToolCalls: number;
    readonly watchdogSeconds: number;
    readonly watchdogGraceSeconds: number;
    readonly defaultOnPending: boolean;
    readonly assumptionPolicy: 'operational' | 'reversible';
    readonly recovery: ResolvedRecoveryConfig;
    readonly maxSessionResumes: number;
    readonly roundExtension: number;
    readonly maxRoundExtensions: number;
    readonly hardMaxGoalRounds: number;
    readonly blockReview: ResolvedBlockReviewConfig;
    readonly checkpoint: ResolvedCheckpointConfig;
}
/** Documented block-review defaults; the composition fragment repeats them. */
export declare const DEFAULT_BLOCK_REVIEW_CONFIG: ResolvedBlockReviewConfig;
/** Documented work-checkpoint defaults; the composition fragment repeats them. */
export declare const DEFAULT_CHECKPOINT_CONFIG: ResolvedCheckpointConfig;
/** Documented defaults; the composition fragment repeats them for the generated patch. */
export declare const DEFAULT_CONFIG: ResolvedConfig;
/**
 * Validate the row configuration fail-loud and apply the documented defaults.
 * @param raw - the loader-supplied config object, or undefined when the row has none.
 * @returns an immutable complete configuration.
 * @throws when a field is unknown, mistyped, or outside its allowed range.
 */
export declare function resolveConfig(raw: unknown): ResolvedConfig;
/**
 * Cordis's schema hook. Three decision-time fields are volatile, so a settings
 * write updates them in place: `defaultOnPending` is read per ask answer, and
 * `checkpoint.maxMessageChars` and `laneStaleCheckpoints` are read per
 * checkpoint close and request. `checkpoint.maxBlocks` stays ordinary: the
 * shipped composition sets `checkpoint.automation: false`, so the active close
 * is the workflows `retro` run, whose cached `settings.maxBlocks` owns the
 * refusal budget, and a goal-continuity live edit would reach no consumer. The
 * remaining fields stay ordinary because changing them at runtime cannot be
 * honored (registration-bound switches, mirrored thresholds, timers), and
 * `resolveConfig` still validates every value fail-loud at load. The wrapper
 * refuses an explicit null that a schema default would otherwise turn into the
 * default value.
 */
export declare const Config: ReturnType<typeof z.object>;
/** Lane states a checkpoint plan can carry. */
declare const LANE_STATES: readonly string[];
type LaneState = (typeof LANE_STATES)[number];
/** One lane of the plan: its owner, its owned scope, its mode, and its state. */
export interface LanePlan {
    readonly id: string;
    readonly owner: string;
    readonly scope: readonly string[];
    readonly state: LaneState;
    readonly blockedBy: readonly string[];
    /** `write` (default) needs its own worktree root; `read` may share the lead's. */
    readonly mode: 'read' | 'write';
    /** Whether the call omitted `mode`; a plan-bound lane then inherits the heading's. */
    readonly modeOmitted?: boolean;
    /** Digest of the unredacted lane id, for a bounded record id. */
    readonly idDigest?: string;
}
/**
 * Whether the plan holds work a worker must take: a runnable lane whose owner is
 * not the lead and that is not part of a shared-resource serial group. One such
 * lane is enough; the gate trigger is the lane, not a pair.
 */
export declare function computesParallel(lanes: readonly LanePlan[], _workspace: string): boolean;
/** The one state directory for a session under the workspace. */
export declare function goalContinuityStateDirectory(workspace: string, sessionId: string): string;
/**
 * Install the continuity supervisor, the block-review gate, and the work
 * checkpoint. The configuration is validated at load, so a bad profile fails
 * loudly; supervision itself fails open and both gates fail open.
 */
export declare function apply(ctx: Context, config?: Config): void;
export {};
