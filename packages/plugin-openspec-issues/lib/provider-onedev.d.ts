import type { BindingConfig } from './config.js';
import { type CommentInput, type IssueObservation, type LabelTarget, type NormalizedPullRequest, type ProviderAdapter, type ProviderCapabilities, type ProviderScan, type PullObservation, type PullRequestInput, type RemoteRef } from './provider-contract.js';
export interface OneDevIssue {
    readonly id: number;
    readonly url: string;
    readonly title: string;
    readonly state: 'open' | 'closed';
    readonly labels: readonly string[];
    readonly author: string;
    readonly updatedAt: string;
}
export interface OneDevComment {
    readonly id: string;
    readonly url?: string;
    readonly author: string;
    readonly body: string;
    readonly createdAt: string;
    readonly updatedAt?: string;
    readonly resolved?: boolean;
    readonly threadId?: string;
    readonly replyToId?: string;
    readonly path?: string;
    readonly line?: number;
}
export interface OneDevPullRequest {
    readonly number: number;
    readonly url: string;
    readonly title: string;
    readonly state: 'open' | 'closed' | 'merged';
    readonly headBranch: string;
    readonly baseBranch: string;
    readonly headSha?: string;
    readonly mergeCommit?: string;
    readonly labels: readonly string[];
    readonly body: string;
    readonly author?: string;
}
export interface OneDevCommentTarget {
    readonly target: 'issue' | 'pr';
    readonly number: number;
}
/**
 * Provider-specific operations verified by the OneDev adapter implementation.
 * The adapter owns marker, revision and idempotence rules; this boundary owns
 * only the concrete OneDev API/CLI calls and returns OneDev fields.
 */
export interface OneDevBackend {
    readonly capabilities: ProviderCapabilities;
    getActor(): Promise<{
        readonly id: string;
        readonly name: string;
    }>;
    isMaintainer(binding: BindingConfig, actor: string): Promise<boolean>;
    listIssues(binding: BindingConfig, query: {
        readonly since?: string;
        readonly labels: readonly string[];
    }): Promise<{
        readonly issues: readonly OneDevIssue[];
        readonly cursor?: string;
    }>;
    getIssue(binding: BindingConfig, number: number): Promise<OneDevIssue>;
    getIssueComments(binding: BindingConfig, number: number): Promise<readonly OneDevComment[]>;
    getPullRequest(binding: BindingConfig, number: number): Promise<OneDevPullRequest>;
    getPullComments(binding: BindingConfig, number: number): Promise<{
        readonly general: readonly OneDevComment[];
        readonly code: readonly OneDevComment[];
    }>;
    findPullRequest(binding: BindingConfig, headBranch: string, baseBranch: string, marker?: string): Promise<OneDevPullRequest | undefined>;
    findComment(binding: BindingConfig, target: OneDevCommentTarget, marker: string): Promise<OneDevComment | undefined>;
    createComment(binding: BindingConfig, target: OneDevCommentTarget, body: string): Promise<OneDevComment>;
    updateComment(binding: BindingConfig, target: OneDevCommentTarget, id: string, body: string): Promise<OneDevComment>;
    createPullRequest(binding: BindingConfig, input: PullRequestInput): Promise<OneDevPullRequest>;
    setLabel(binding: BindingConfig, target: LabelTarget, label: string, present: boolean): Promise<void>;
    attachArtifact?(binding: BindingConfig, target: LabelTarget, name: string, mediaType: string, bytes: Uint8Array, marker: string): Promise<RemoteRef>;
    readArtifact?(binding: BindingConfig, reference: RemoteRef, marker: string): Promise<{
        readonly name: string;
        readonly mediaType: string;
        readonly bytes: Uint8Array;
    } | undefined>;
}
export declare class OneDevAdapter implements ProviderAdapter {
    #private;
    readonly kind: 'onedev';
    readonly capabilities: ProviderCapabilities;
    constructor(backend: OneDevBackend);
    getActor(): Promise<string>;
    isMaintainer(binding: BindingConfig, actor: string): Promise<boolean>;
    listCandidateIssues(binding: BindingConfig, since?: string): Promise<ProviderScan>;
    observeIssue(binding: BindingConfig, number: number): Promise<IssueObservation>;
    observePullRequest(binding: BindingConfig, number: number): Promise<PullObservation>;
    findPullRequest(binding: BindingConfig, headBranch: string, baseBranch: string, marker?: string): Promise<NormalizedPullRequest | undefined>;
    upsertComment(binding: BindingConfig, input: CommentInput): Promise<RemoteRef>;
    ensurePullRequest(binding: BindingConfig, input: PullRequestInput): Promise<NormalizedPullRequest>;
    setLabel(binding: BindingConfig, target: LabelTarget, label: string, present: boolean): Promise<void>;
    publishArtifact(binding: BindingConfig, target: LabelTarget, name: string, mediaType: string, bytes: Uint8Array, marker: string): Promise<RemoteRef>;
}
