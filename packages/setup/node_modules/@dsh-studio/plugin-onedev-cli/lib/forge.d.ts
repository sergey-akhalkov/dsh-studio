/** OneDev change-request provider for the DSH forge registry. */
import type { ChangeRequestRef, ForgeActionProvider, ForgeCodeProvider, ForgeFailure, ForgeProvider, ForgeReadiness, ForgeRepository, ForgeStatusProvider } from '@deepseek-ai/dsh-experimental-forge/types';
import type { ForgeCommandRule } from '@deepseek-ai/dsh-experimental-forge-session';
import { type TodCredentialsProvider } from './config.js';
declare function hostOfOrigin(origin: string): string | undefined;
declare function parseRemote(url: string, expectedHost: string): ForgeRepository | undefined;
declare function parsePullRequestUrl(url: string, expectedHost: string): ChangeRequestRef | undefined;
export interface TodCommandResultLike {
    readonly exitCode: number | null;
    readonly timedOut: boolean;
    readonly cancelled: boolean;
    readonly stdout: string;
    readonly stderr: string;
}
/** Change-request URLs a successful tod command reports for itself. */
export declare function todOutputPullRequestUrls(argv: readonly string[], output: TodCommandResultLike): string[];
/** The `tod` shell commands that bind OneDev pull requests to a Session. */
export declare const TOD_COMMAND_RULE: ForgeCommandRule;
export interface ForgeHttpOptions {
    readonly url: string;
    readonly token: string;
    readonly signal: AbortSignal;
    readonly method?: 'GET' | 'POST';
    readonly body?: string;
    readonly contentType?: string;
    readonly accept?: string;
    readonly caFile?: string;
    readonly maxBytes?: number;
}
/** One failed OneDev HTTP call, with whether the request may have reached the server. */
export declare class OneDevHttpError extends Error {
    readonly status: number | undefined;
    readonly code: ForgeFailure['code'];
    readonly sent: boolean;
    readonly timedOut: boolean;
    constructor(message: string, options?: {
        status?: number;
        code?: ForgeFailure['code'];
        sent?: boolean;
        timedOut?: boolean;
    });
}
export declare function oneDevHttpRequest(options: ForgeHttpOptions): Promise<string>;
export interface OneDevForgeProviderOptions {
    readonly origin: string;
    readonly host: string;
    readonly credentials: TodCredentialsProvider;
    readonly request?: (options: ForgeHttpOptions) => Promise<string>;
    readonly log?: (message: string) => void;
}
/** DSH forge provider backed by OneDev's REST and tod helper endpoints. */
export declare class OneDevForgeProvider implements ForgeProvider {
    #private;
    readonly forge = "onedev";
    readonly label = "OneDev";
    readonly changeRequestNoun: "pull-request";
    readonly hosts: readonly string[];
    readonly status: ForgeStatusProvider;
    readonly actions: ForgeActionProvider;
    readonly code: ForgeCodeProvider;
    constructor(options: OneDevForgeProviderOptions);
    repositoryFromRemote(url: string): ForgeRepository | undefined;
    changeRequestFromUrl(url: string): ChangeRequestRef | undefined;
    changeRequestUrl(ref: ChangeRequestRef): string;
    findByHead(repository: ForgeRepository, branch: string, signal: AbortSignal): Promise<readonly ChangeRequestRef[] | ForgeFailure>;
    readiness(host: string, signal: AbortSignal): Promise<ForgeReadiness>;
}
declare function countPatchLines(patch: string): {
    additions: number;
    deletions: number;
};
export { countPatchLines, hostOfOrigin, parsePullRequestUrl, parseRemote };
