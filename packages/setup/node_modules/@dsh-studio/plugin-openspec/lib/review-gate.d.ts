import { type DeliveryFact } from './delivery-record.js';
import { type CallableReviewer, type CanonicalAdmission, resolveEffectiveReviewState, SessionOverlayTable, type SessionReviewOverlay } from './review-admission.js';
import { type ReviewerId } from './reviewers.js';
export declare const GATE_NOTICES: {
    readonly incomplete: 'Полный план не собран. Завершите proposal, design, delta specs и tasks; до полного плана ревью не запускается.';
    readonly pending: 'Независимое ревью не пройдено. Запустите настроенного независимого ревьюера для текущего плана.';
    readonly stale: 'План изменился после ревью. Запустите новое независимое ревью текущего плана.';
    readonly findings: 'Ревьюер вернул FINDINGS. Исправьте замечания и повторите ревью с тем же ревьюером.';
    readonly reviewing: 'Идёт независимое ревью. План и Apply закрыты до PASS.';
    readonly unavailable: 'Ревью не завершено: независимый ревьюер недоступен. Можно обсудить черновик или повторить проверку.';
    readonly draft: 'Ревью не завершено · обсуждение черновика. Это не согласованный план и не допуск к Apply или реализации.\n\n';
    readonly cancelled: 'Ревью отменено. План остаётся черновиком до явного повторного запуска ревью.';
};
type Role = 'author' | 'implementer' | 'reviewer';
type Mode = 'explore' | 'plan';
interface Binding {
    readonly workspace: string;
    change?: string;
    pendingNewChange: boolean;
    role: Role;
    interactive: boolean;
}
export interface GateChunk {
    readonly type: string;
    readonly index?: number;
    readonly blockType?: string;
    readonly text?: string;
    readonly block?: {
        readonly type?: string;
        readonly text?: string;
    };
    readonly [key: string]: unknown;
}
export interface BridgeSession {
    readonly header?: {
        readonly parentSession?: string;
        readonly origin?: string;
        readonly createdAt?: number;
    };
    snapshotEvents?: () => readonly unknown[];
}
export interface BridgeAgent {
    readonly id: string;
    readonly session?: BridgeSession;
    steer?: (message: never) => void;
}
export interface SubagentInfo {
    readonly id: string;
    readonly parentSessionId: string;
    readonly provider: string;
    readonly label?: string;
    readonly name?: string;
}
export interface SubagentEndInfo extends SubagentInfo {
    readonly stopReason?: string;
}
export interface ReviewGateOptions {
    readonly workspaceOf?: (sessionId: string) => string | undefined;
    readonly changesOf?: (workspace: string) => readonly string[];
    readonly evaluateCanonical?: (workspace: string, change: string) => Promise<CanonicalAdmission>;
    readonly isReviewerCallable?: (sessionId: string, tool: string) => boolean;
    readonly reviewerPreference?: () => ReviewerId;
    readonly overlayStorage?: OverlayStorage;
    readonly deliveryOf?: (workspace: string, change: string) => Promise<DeliveryFact>;
}
/** Overlays that persist until an explicit retry or a canonical PASS. */
export type PersistentOverlay = 'unavailable' | 'draft' | 'cancelled';
export interface PersistedOverlay {
    readonly sessionId: string;
    readonly change: string;
    readonly overlay: SessionReviewOverlay;
}
/** Durable storage for explicit session overlays across Host/plugin reloads. */
export interface OverlayStorage {
    load(): readonly PersistedOverlay[];
    save(entries: readonly PersistedOverlay[]): void;
}
/** Read and write one plugin-private JSON file of persisted session overlays. */
export declare function createFileOverlayStorage(file: string): OverlayStorage;
export declare class ReviewGate {
    #private;
    readonly overlays: SessionOverlayTable;
    constructor(options?: ReviewGateOptions);
    get disposed(): boolean;
    specFlow(sessionId: string): boolean;
    mode(sessionId: string): Mode | undefined;
    sessionState(sessionId: string): {
        readonly specFlow: boolean;
        readonly mode?: Mode;
        readonly binding?: Readonly<{
            workspace: string;
            change?: string;
            pendingNewChange: boolean;
            role: Role;
            interactive: boolean;
        }>;
        readonly archivedChange?: string;
    };
    reconcileSession(sessionId: string, workspace: string): void;
    binding(sessionId: string): Readonly<{
        workspace: string;
        change?: string;
        pendingNewChange: boolean;
        role: Role;
        interactive: boolean;
    }> | undefined;
    private ensureWorkspace;
    private bind;
    private resetChangeState;
    private startPendingNewChange;
    private markSeen;
    private hasSeen;
    private changeExists;
    private clearSession;
    archivedChange(sessionId: string): string | undefined;
    private authorPatch;
    private bindFromWorkspaceOrChanges;
    private bindNamedChange;
    observeText(sessionId: string, text: string, workspace?: string): void;
    observePreStep(payload: {
        readonly agent?: BridgeAgent;
        readonly messages?: unknown;
    }): void;
    observeToolIntent(sessionId: string, name: string, args: unknown, workspace?: string): void;
    private bindNewChange;
    observeToolResult(exec: {
        readonly agent?: {
            readonly id?: string;
        };
        readonly name?: string;
        readonly arguments?: unknown;
    }, result: {
        readonly isError?: boolean;
    }): Promise<void>;
    observeSubagentStart(info: SubagentInfo): void;
    observeSubagentEnd(info: SubagentEndInfo): Promise<void>;
    private trackSettling;
    private replaySession;
    rebuildFromSession(agent: BridgeAgent): void;
    rebuildFromAgents(agents: readonly BridgeAgent[]): void;
    forgetAgent(agentId: string): void;
    reviewerCallable(sessionId: string, tool: string): boolean;
    callableReviewer(sessionId: string): CallableReviewer | null;
    admission(workspace: string, change: string): Promise<CanonicalAdmission>;
    private overlayFor;
    stateFor(sessionId: string): Promise<{
        readonly binding?: Binding;
        readonly canonical?: CanonicalAdmission;
        readonly overlay?: SessionReviewOverlay;
        readonly effective?: ReturnType<typeof resolveEffectiveReviewState>;
    }>;
    transition(sessionId: string, action: Parameters<SessionOverlayTable['transition']>[2], change?: string): SessionReviewOverlay | undefined;
    reviewOverlay(sessionId: string, change: string, canonical: CanonicalAdmission): SessionReviewOverlay | undefined;
    activeReviewer(sessionId: string): string | undefined;
    private recordFailedTool;
    private failReviewAttempt;
    private settleReviewAttempt;
    preTool(exec: {
        readonly agent?: {
            readonly id?: string;
        };
        readonly name?: string;
        readonly arguments?: unknown;
    }, next: () => Promise<{
        readonly kind: string;
        readonly reason?: string;
    }>): Promise<{
        readonly kind: string;
        readonly reason?: string;
    }>;
    private noticeFor;
    stream<T extends GateChunk>(options: {
        readonly sessionId?: unknown;
        readonly purpose?: unknown;
        readonly signal?: AbortSignal;
    }, next: () => AsyncIterable<T>): AsyncIterable<T>;
    onTurnStopping(agent: BridgeAgent): Promise<void>;
    dispose(): void;
    archiveChange(change: string, archivedName?: string, workspace?: string): void;
}
export {};
