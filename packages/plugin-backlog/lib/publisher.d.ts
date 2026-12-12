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
}
export interface PublishResult {
    readonly action: 'created' | 'commented' | 'reopened' | 'unchanged' | 'capped';
    readonly issue?: number;
    readonly fingerprint: string;
}
/**
 * Publish one draft: sanitize, deduplicate, create or comment, read back, and
 * only then commit the local publication record.
 */
export declare function publishDraft(input: PublishInput): Promise<PublishResult>;
export interface PublishToolDeps {
    readonly resolveRoot: (exec: ToolRunContext) => string;
    readonly gh: CommandRunner;
    readonly token: (root: string, signal?: AbortSignal) => Promise<string>;
    /** Registry reader used by the tool; tests replace it. */
    readonly readConfig?: (root: string) => BacklogConfig;
}
/** The publication tool; the only Host path that creates issues or comments. */
export declare function buildPublishTool(deps: PublishToolDeps): ToolDefinition;
