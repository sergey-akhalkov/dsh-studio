import type { SessionSpawnAuthority } from './grant-authority.js';
import type { SessionToolsHost } from './session-tools.js';
import { type OwnerAccessView, type SpawnOutcome } from './types.js';
export interface UserQuestionsAnswerItemLike {
    readonly id: string;
    readonly selected: readonly string[];
    readonly custom?: string;
}
export interface UserQuestionsAnswerLike {
    readonly answers: readonly UserQuestionsAnswerItemLike[];
}
export interface UserQuestionIntentLike {
    readonly kind: 'approval';
    readonly approve: string;
    readonly reject: string;
    readonly display: {
        readonly question: {
            readonly en: string;
            readonly [locale: string]: string;
        };
        readonly detail: {
            readonly en: string;
            readonly [locale: string]: string;
        };
        readonly approve: {
            readonly en: string;
            readonly [locale: string]: string;
        };
    };
}
export interface UserQuestionLike {
    readonly id: string;
    readonly question: string;
    readonly detail: string;
    readonly options: readonly {
        readonly label: string;
    }[];
    readonly intent: UserQuestionIntentLike;
}
export interface UserQuestionsRequestLike {
    readonly agent: unknown;
    readonly signal?: AbortSignal;
    readonly questions: readonly UserQuestionLike[];
}
export interface UserQuestionsLike {
    ask(request: UserQuestionsRequestLike): Promise<UserQuestionsAnswerLike>;
}
export interface OwnerConsentServiceOptions {
    readonly authority: SessionSpawnAuthority;
    readonly host: SessionToolsHost;
    readonly userQuestions?: () => UserQuestionsLike | undefined;
    readonly now?: () => number;
}
export interface OwnerConsentSpawnInput {
    readonly nodeId?: string;
    readonly workspaceId: string;
    readonly agentPreset?: string;
    readonly requestId?: string;
}
export declare class OwnerConsentService {
    private readonly authority;
    private readonly host;
    private readonly userQuestions;
    private readonly now;
    private readonly pending;
    private readonly labels;
    private disposed;
    constructor(options: OwnerConsentServiceOptions);
    private spawnInput;
    spawnFromTool(exec: unknown, input: OwnerConsentSpawnInput): Promise<SpawnOutcome>;
    private assertSyncConsentEligible;
    private assertRequestLive;
    private revalidateConsentEligible;
    view(sessionId: string): OwnerAccessView | null;
    revoke(sessionId: string): boolean;
    dispose(): void;
}
