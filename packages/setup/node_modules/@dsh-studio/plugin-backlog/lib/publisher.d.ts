import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools';
import type { CommandRunner } from './command.js';
import { type BacklogConfig } from './config.js';
import { type IdentityRecord } from './state.js';
/**
 * The Host-owned issue publisher. The job proposes one finding; the publisher
 * sanitizes it, deduplicates by a hidden stable fingerprint, creates or
 * comments as the app, applies the configured labels, keeps a deterministic
 * per-job cap, and reads every write back. It never edits a body, deletes an
 * issue, or sets the approval label.
 */
export type SanitizerRule = 'secret' | 'machine path' | 'session identifier' | 'session quote';
export declare class PublicationRejectedError extends Error {
    readonly rule: SanitizerRule;
    constructor(rule: SanitizerRule);
}
/** One public-content rule: its name, its matchers, and the corpus that proves it. */
export interface SanitizerRuleSpec {
    readonly name: SanitizerRule;
    readonly patterns: readonly RegExp[];
    /** Drafts this rule must refuse; the public-tool test publishes each one. */
    readonly refused: readonly string[];
    /** Public drafts this rule must not refuse. */
    readonly accepted: readonly string[];
}
/**
 * The public-content rules in refusal order. Every rule carries a corpus: the
 * suite refuses each `refused` draft by the rule's own name through the public
 * tool and accepts every `accepted` draft, so a lost matcher fails loudly.
 */
export declare const SANITIZER_RULES: readonly SanitizerRuleSpec[];
/** Reject a draft that would publish a secret, a machine path, or session material. */
export declare function sanitizePublicContent(text: string): {
    ok: true;
} | {
    ok: false;
    rule: SanitizerRule;
};
/** The dedicated public routing marker for one persistent issue session. */
export declare function issueSessionMarker(sessionId: string): string;
/**
 * Read the routing marker(s) from an issue description. Malformed or multiple
 * conflicting markers are reported as a conflict, never trusted as authority.
 */
export declare function readIssueSessionMarker(body: string): {
    readonly ok: true;
    readonly sessionId?: string;
} | {
    readonly ok: false;
    readonly reason: string;
};
export interface IssueSessionMarkerInput {
    readonly root: string;
    readonly issue: number;
    readonly sessionId: string;
    readonly token: string;
    readonly gh: CommandRunner;
    readonly signal?: AbortSignal;
    readonly now?: string;
}
/**
 * Host-only maintenance of the public issue routing marker. It reads the
 * latest description, preserves the owner's text and unrelated markers,
 * verifies the resulting description, and reconciles an interrupted write
 * without issuing another edit.
 */
export declare function writeIssueSessionMarker(input: IssueSessionMarkerInput): Promise<{
    readonly action: 'updated' | 'unchanged';
    readonly body: string;
}>;
/** The hidden marker that identifies one verified stage report comment. */
export declare function stageReportMarker(input: {
    readonly issue: number;
    readonly stage: string;
    readonly event: string;
}): string;
export interface StageReportInput {
    readonly root: string;
    readonly issue: number;
    readonly stage: string;
    readonly event: string;
    readonly ownerLogin: string;
    readonly body: string;
    readonly token: string;
    readonly gh: CommandRunner;
    readonly identity?: IdentityRecord;
    readonly signal?: AbortSignal;
    readonly now?: string;
}
/**
 * Publish one sanitized, owner-mentioning stage report comment, with durable
 * intent and read-back verification. A retry locates the existing report by
 * its marker instead of posting a duplicate.
 */
export declare function publishStageReport(input: StageReportInput): Promise<{
    readonly action: 'commented' | 'unchanged';
    readonly marker: string;
    readonly commentId?: number;
}>;
export interface LabelTransitionInput {
    readonly root: string;
    readonly issue: number;
    readonly add: readonly string[];
    readonly remove: readonly string[];
    readonly token: string;
    readonly gh: CommandRunner;
    readonly signal?: AbortSignal;
    readonly now?: string;
}
/**
 * Replace consumed labels while preserving unrelated ones: add and confirm the
 * destination labels first, then remove the consumed labels and verify the
 * result. A partial replacement resumes from the observed GitHub state.
 */
export declare function transitionIssueLabels(input: LabelTransitionInput): Promise<{
    readonly action: 'changed' | 'unchanged';
    readonly labels: readonly string[];
}>;
/** The stable fingerprint of one finding: the job plus its normalized title. */
export declare function fingerprintOf(job: string, title: string): string;
/**
 * One label argument GitHub may apply. `gh --label` parses its value as CSV, so
 * a comma or a quote can smuggle a second label (the approval included) past a
 * raw-string comparison; every label, the fallback included, goes through this
 * one check before any `gh` call. The owner's approval label is never applied.
 */
/** Whether a label value can be passed through the publisher's label validator. */
export declare function publishableLabelConflict(raw: string, approval: string): string | undefined;
/** The shared reserved-marker refusal used by publisher and freeze. */
export declare function reservedPublisherMarkerConflict(title: string, body: string): string | undefined;
export interface PublishInput {
    readonly root: string;
    readonly config: BacklogConfig;
    readonly jobId: string;
    readonly title: string;
    readonly body: string;
    readonly labels?: readonly string[];
    readonly occurrence?: string;
    readonly runId?: string;
    readonly cap?: number;
    readonly token: string;
    readonly gh: CommandRunner;
    readonly identity?: IdentityRecord;
    readonly now?: string;
    readonly signal?: AbortSignal;
    /** Authorize the concrete write against any frozen publication intent. */
    readonly authorizeOperation?: (input: PublishGuardInput & {
        readonly operation: PublishOperationKind;
        readonly issue?: number;
    }) => Promise<string | undefined> | string | undefined;
    /** Record a terminal local refusal (for example a sanitizer rejection) before any write. */
    readonly onRejected?: (input: {
        readonly jobId: string;
        readonly root: string;
        readonly occurrence?: string;
        readonly runId?: string;
        /** Caller-supplied logical run identity, kept separate from the session-id cap key. */
        readonly logicalRunId?: string;
        readonly rule: string;
    }) => Promise<void> | void;
    /** Caller-supplied logical run identity while `runId` remains the Host session cap key. */
    readonly logicalRunId?: string;
    /** Host session executing this call (same as runId when called through the tool). */
    readonly callerSessionId?: string;
    /** Clock function evaluated freshly for every ownership authorization. */
    readonly guardNow?: () => number;
}
export interface PublishResult {
    readonly action: 'created' | 'commented' | 'reopened' | 'unchanged' | 'capped';
    readonly issue?: number;
    readonly fingerprint: string;
}
export type PublishOperationKind = 'create' | 'comment' | 'reopen' | 'confirm-create';
/**
 * Publish one draft: sanitize, deduplicate, create or comment, read back, and
 * only then commit the local publication record. One job's publication holds
 * its record lock from the first read to the final save, so two runs cannot
 * both read a stale counter or overwrite each other's confirmed finding.
 */
export declare function publishDraft(input: PublishInput): Promise<PublishResult>;
export interface PublishGuardInput {
    readonly root: string;
    readonly config: BacklogConfig;
    readonly jobId: string;
    readonly title: string;
    readonly body: string;
    readonly labels?: readonly string[];
    readonly occurrence?: string;
    readonly runId?: string;
    readonly logicalRunId?: string;
    readonly callerSessionId?: string;
    readonly now?: number;
}
export interface PublishToolDeps {
    readonly resolveRoot: (exec: ToolRunContext) => string;
    readonly gh: CommandRunner;
    readonly token: (root: string, signal?: AbortSignal) => Promise<string>;
    /** Registry reader used by the tool; tests replace it. */
    readonly readConfig?: (root: string) => BacklogConfig;
    /**
     * Optional pre-token authorization of one draft. A returned message refuses
     * the publication before any token or GitHub call; undefined allows it.
     */
    readonly guard?: (input: PublishGuardInput, exec: ToolRunContext) => Promise<string | undefined> | string | undefined;
    /** Optional authorization of the concrete write operation, before it runs. */
    readonly authorizeOperation?: (input: PublishGuardInput & {
        readonly operation: PublishOperationKind;
        readonly issue?: number;
    }, exec: ToolRunContext) => Promise<string | undefined> | string | undefined;
    /** Optional hook recording a terminal local rejection before any external write. */
    readonly onRejected?: (input: {
        readonly jobId: string;
        readonly root: string;
        readonly occurrence?: string;
        readonly runId?: string;
        readonly logicalRunId?: string;
        readonly rule: string;
    }) => Promise<void> | void;
    /** Optional stored draft labels of a verified pending intent (canonical order). */
    readonly draftLabels?: (input: PublishGuardInput, exec: ToolRunContext) => Promise<readonly string[] | undefined> | readonly string[] | undefined;
    /** Clock seam for deterministic ownership checks; defaults to Date.now. */
    readonly now?: () => number;
}
/** The publication tool; the only Host path that creates issues or comments. */
export declare function buildPublishTool(deps: PublishToolDeps): ToolDefinition;
