import type { BindingConfig } from './config.js';
import { type CommentInput, type IssueObservation, type LabelTarget, type NormalizedLabelEvent, type NormalizedPullRequest, type ProviderAdapter, type ProviderCapabilities, type ProviderScan, type PullObservation, type PullRequestInput, type RemoteRef } from './provider-contract.js';
import type { HttpTransport } from './provider-http.js';
export interface OneDevIssue {
    readonly id: number;
    readonly url: string;
    readonly title: string;
    readonly state: 'open' | 'closed';
    readonly labels: readonly string[];
    readonly author: string;
    readonly updatedAt: string;
}
export interface OneDevCommentTarget {
    readonly target: 'issue' | 'pr';
    readonly number: number;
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
    readonly target?: OneDevCommentTarget;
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
    listPullRequests(binding: BindingConfig, headBranch: string, baseBranch: string): Promise<readonly OneDevPullRequest[]>;
    createComment(binding: BindingConfig, target: OneDevCommentTarget, body: string): Promise<OneDevComment>;
    updateComment(binding: BindingConfig, target: OneDevCommentTarget, id: string, body: string): Promise<OneDevComment>;
    createPullRequest(binding: BindingConfig, input: PullRequestInput): Promise<OneDevPullRequest>;
    updatePullRequest(binding: BindingConfig, number: number, input: {
        readonly title: string;
        readonly body: string;
    }): Promise<OneDevPullRequest>;
    getIssueLabelEvents?(binding: BindingConfig, number: number): Promise<readonly NormalizedLabelEvent[]>;
    findArtifact?(binding: BindingConfig, target: LabelTarget, marker: string, name: string, mediaType: string): Promise<RemoteRef | undefined>;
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
    setLabel(_binding: BindingConfig, _target: LabelTarget, _label: string, _present: boolean): Promise<void>;
    findArtifact(binding: BindingConfig, target: LabelTarget, marker: string, name: string, mediaType: string): Promise<RemoteRef | undefined>;
    publishArtifact(binding: BindingConfig, target: LabelTarget, name: string, mediaType: string, bytes: Uint8Array, marker: string): Promise<RemoteRef>;
}
export interface OneDevBackendOptions {
    readonly transport: HttpTransport;
    readonly getToken: () => Promise<string>;
    readonly server: string;
    readonly assertOwnerCurrent?: () => void;
    readonly now?: () => number;
    readonly maxPages?: number;
    readonly artifacts?: boolean;
    readonly htmlArtifacts?: boolean;
}
/** OneDev HTTP backend using the bot's own credential provider and injected transport. */
export declare class OneDevHttpBackend implements OneDevBackend {
    #private;
    readonly capabilities: ProviderCapabilities;
    constructor(options: OneDevBackendOptions);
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
    getIssueLabelEvents(binding: BindingConfig, number: number): Promise<readonly NormalizedLabelEvent[]>;
    getPullRequest(binding: BindingConfig, number: number): Promise<OneDevPullRequest>;
    getPullComments(binding: BindingConfig, number: number): Promise<{
        readonly general: readonly OneDevComment[];
        readonly code: readonly OneDevComment[];
    }>;
    listPullRequests(binding: BindingConfig, headBranch: string, baseBranch: string): Promise<readonly OneDevPullRequest[]>;
    createComment(binding: BindingConfig, target: OneDevCommentTarget, body: string): Promise<OneDevComment>;
    updateComment(binding: BindingConfig, target: OneDevCommentTarget, id: string, body: string): Promise<OneDevComment>;
    createPullRequest(binding: BindingConfig, input: PullRequestInput): Promise<OneDevPullRequest>;
    updatePullRequest(binding: BindingConfig, number: number, input: {
        readonly title: string;
        readonly body: string;
    }): Promise<OneDevPullRequest>;
    findArtifact(binding: BindingConfig, target: LabelTarget, marker: string, name: string, mediaType: string): Promise<RemoteRef | undefined>;
    attachArtifact(binding: BindingConfig, target: LabelTarget, name: string, mediaType: string, bytes: Uint8Array, marker: string): Promise<RemoteRef>;
    readArtifact(binding: BindingConfig, reference: RemoteRef, marker: string): Promise<{
        readonly name: string;
        readonly mediaType: string;
        readonly bytes: Uint8Array;
    } | undefined>;
}
