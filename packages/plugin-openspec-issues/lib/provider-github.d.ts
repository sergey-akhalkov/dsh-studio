import type { BindingConfig } from './config.js';
import { type CommentInput, type IssueObservation, type LabelTarget, type NormalizedPullRequest, type ProviderAdapter, type ProviderCapabilities, type ProviderScan, type PullObservation, type PullRequestInput, type RemoteRef } from './provider-contract.js';
import type { HttpTransport } from './provider-http.js';
export interface GitHubAdapterOptions {
    readonly transport: HttpTransport;
    readonly getToken: () => Promise<string>;
    readonly baseUrl?: string;
    readonly server?: string;
    readonly assertOwnerCurrent?: () => void;
    readonly now?: () => number;
    readonly maxPages?: number;
    readonly overlapMs?: number;
}
/** Maps a configured GitHub server (github.com or Enterprise host) to its REST API root. */
export declare function githubApiBaseUrl(server: string): string;
export declare class GitHubAdapter implements ProviderAdapter {
    #private;
    readonly kind: 'github';
    readonly capabilities: ProviderCapabilities;
    constructor(options: GitHubAdapterOptions);
    getActor(): Promise<string>;
    isMaintainer(binding: BindingConfig, actor: string): Promise<boolean>;
    listCandidateIssues(binding: BindingConfig, since?: string): Promise<ProviderScan>;
    observeIssue(binding: BindingConfig, number: number): Promise<IssueObservation>;
    observePullRequest(binding: BindingConfig, number: number): Promise<PullObservation>;
    findPullRequest(binding: BindingConfig, headBranch: string, baseBranch: string, marker?: string): Promise<NormalizedPullRequest | undefined>;
    upsertComment(binding: BindingConfig, input: CommentInput): Promise<RemoteRef>;
    ensurePullRequest(binding: BindingConfig, input: PullRequestInput): Promise<NormalizedPullRequest>;
    setLabel(binding: BindingConfig, target: LabelTarget, label: string, present: boolean): Promise<void>;
}
export declare function githubMarker(id: string): string;
