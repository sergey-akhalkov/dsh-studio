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
/** The stable fingerprint of one finding: the job plus its normalized title. */
export declare function fingerprintOf(job: string, title: string): string;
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
}
/** The publication tool; the only Host path that creates issues or comments. */
export declare function buildPublishTool(deps: PublishToolDeps): ToolDefinition;
