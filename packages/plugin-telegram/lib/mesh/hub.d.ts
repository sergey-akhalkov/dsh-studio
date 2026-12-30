/** Active elected Hub: single Telegram poller, replicated state driver and outbox sender. */
import type { BridgeLogger } from '../surfaces.js';
import { type InlineKeyboard, type TelegramChatMember, type TelegramFileUpload, type TelegramMessage, type TelegramUpdate } from '../telegram-client.js';
import type { EventRecoveryStore } from './event-recovery.js';
import { type ConnectorEvent, type HubCommand, type HubState, type InteractionDecision } from './protocol.js';
/** Raised when this process no longer owns a valid leader lease. */
export declare class LeaderFencedError extends Error {
    constructor(message?: string);
}
/** Raised when a topic creation previously had an unknown outcome and must not be retried blindly. */
export declare class TopicCreationPendingError extends Error {
    constructor(message?: string);
}
/** Minimal leader-lease surface supplied by the consensus runtime. */
export interface HubLeadership {
    isActiveLeader(): boolean;
    /** Current fencing lease; a changed epoch or term invalidates earlier I/O. */
    activeLease(): {
        readonly term: number;
        readonly epoch: number;
    } | undefined;
    term(): number;
    /** Capability emergency mode for disclosure and notification retry semantics. */
    emergency?(): boolean;
    /** Emergency ownership may retry notifications whose outcome is unknown. */
    retryUnknownOutbox?(): boolean;
    ownerNodeId?(): string | null;
    returning?(): boolean;
    /** Called after this lease token has recovered stale outbox claims. */
    onLeaseRecovered?(): void;
}
/** Commit a deterministic Hub command through Raft. */
export interface HubProposer {
    propose(command: HubCommand): Promise<unknown>;
}
/** Authenticated peer RPC; calls to the local node are routed in-process by the runtime. */
export interface HubPeers {
    call<T>(nodeId: string, method: string, params: unknown, options?: {
        readonly timeoutMs?: number;
    }): Promise<T>;
    nodeIds(): readonly string[];
    readonly localNodeId: string;
}
/** Narrow Telegram client surface used by the Hub. */
export interface HubTelegram {
    getMe(): Promise<{
        readonly id: number;
        readonly username?: string;
    }>;
    getChatMemberCount(chatId: number): Promise<number>;
    getChatMember(chatId: number, userId: number): Promise<TelegramChatMember>;
    getUpdates(offset: number | undefined, timeoutSec: number, signal?: AbortSignal): Promise<TelegramUpdate[]>;
    sendMessage(chatId: number, text: string, options?: {
        readonly threadId?: number;
        readonly replyMarkup?: InlineKeyboard | null;
        readonly parseMode?: 'HTML';
    }): Promise<TelegramMessage>;
    sendFile?(chatId: number, file: TelegramFileUpload): Promise<TelegramMessage>;
    editMessageText(chatId: number, messageId: number, text: string, options?: {
        readonly replyMarkup?: InlineKeyboard | null;
    }): Promise<boolean>;
    answerCallbackQuery(callbackQueryId: string, text?: string): Promise<boolean>;
    sendChatAction?(chatId: number, threadId?: number): Promise<boolean>;
    pinChatMessage?(chatId: number, messageId: number, disableNotification?: boolean): Promise<boolean>;
    unpinChatMessage?(chatId: number, messageId?: number): Promise<boolean>;
    setMessageReaction?(chatId: number, messageId: number, emoji: string | null): Promise<boolean>;
    createForumTopic(chatId: number, name: string): Promise<{
        readonly message_thread_id: number;
    }>;
    editForumTopic(chatId: number, threadId: number, name: string): Promise<boolean>;
}
/** Hub configuration shared by every candidate through the replicated state. */
export interface HubOptions {
    readonly nodeId: string;
    readonly ownerId: number;
    readonly chatId: number;
    readonly pollTimeoutSec?: number;
    readonly now?: () => number;
    readonly sleep?: (ms: number) => Promise<void>;
    readonly logger?: BridgeLogger;
    readonly state: HubStateView;
    readonly leadership: HubLeadership;
    readonly proposer: HubProposer;
    readonly peers: HubPeers;
    readonly telegram: HubTelegram;
    readonly recovery?: EventRecoveryStore;
    /** Automatic LAN cluster enrollment; absent when only static membership is available. */
    readonly cluster?: {
        add(nodeId: string): Promise<string>;
    };
}
export interface HubStateView {
    readonly state: HubState;
}
/** The Hub runs on every candidate but only does I/O and commits while its lease is Active. */
export declare class Hub {
    private readonly options;
    private readonly now;
    private readonly sleep;
    private readonly pollTimeoutSec;
    private running;
    private stopping;
    private botId;
    private botUsername;
    private verifiedAudienceTerm;
    private verifiedAudienceAt;
    private recoveredToken;
    private botCheckedTerm;
    private readonly retries;
    private readonly topicCreations;
    private readonly activePolls;
    private readonly offeredCandidates;
    private readonly offerStream;
    private readonly acceptedTurnEnds;
    private readonly notifiedTurnEnds;
    private readonly ownerPromptMessages;
    private readonly pendingFileShares;
    private silentBacklogPruned;
    private topicTitlesRefreshing;
    private lastTopicTitleRefreshAt;
    private currentLeaseToken;
    private conflictUntil;
    private lastConflictAt;
    private lastRecoveryError;
    constructor(options: HubOptions);
    private get state();
    private get term();
    private active;
    private retryUnknownOutbox;
    private recordRecoveryError;
    private currentLease;
    private trackLeaseChange;
    /** Observable Telegram conflict backoff state. */
    conflictState(): {
        readonly active: boolean;
        readonly lastConflictAt?: number;
        readonly retryAt?: number;
    };
    /** Diagnostics including emergency mode, ownership and recovery state. */
    status(): {
        readonly nodeId: string;
        readonly active: boolean;
        readonly emergency: boolean;
        readonly ownerNodeId: string | null;
        readonly returning: boolean;
        readonly conflict: ReturnType<Hub['conflictState']>;
        readonly recoveryError?: string;
    };
    private assertActive;
    /** Run one Telegram call only with a valid lease before AND after it. */
    private gated;
    private propose;
    /** Start the poll/work loops; the process may be a follower for any time. */
    start(): void;
    /** Fence all in-flight Telegram requests and stop the loops. */
    stop(): void;
    private pollLoop;
    private workLoop;
    private recoverNewTerm;
    private ensureBotIdentity;
    /** Verify private two-member audience; transient failures keep delivery closed. */
    private verifyAudience;
    private prepareAudience;
    private sendDirect;
    private answerCallback;
    private connectorCall;
    /** Fetch peer status and sessions concurrently; offline machines remain visible as offline. */
    private machineViews;
    private enqueue;
    private recordOutboxParts;
    private allowTurnEnd;
    private discardSilentTurnBacklog;
    /**
     * Show newly discovered PCs to the owner as buttons. Only the active, bound Hub
     * offers a candidate, and each candidate is offered once per leadership process.
     */
    offerClusterCandidates(candidates: readonly {
        readonly nodeId: string;
        readonly label: string;
    }[]): Promise<readonly string[]>;
    private messageItem;
    private enqueueMessage;
    private registerActions;
    private updateTopicTitle;
    private syncTopicTitles;
    private topicByThread;
    private threadOf;
    private pinTopicMessage;
    private setOwnerReaction;
    private settleOwnerPrompt;
    private ensureTopic;
    private helperContext;
    private classifyUpdate;
    private targetOf;
    /** Process one pending update; returns false when none is ready. */
    private processOneUpdate;
    private failUpdate;
    private processUpdate;
    private handleStart;
    private processMembership;
    private sendMachinesPanel;
    private sendSessionsPanel;
    private sendInboxPanel;
    private setDraft;
    private sendNewWorkspaces;
    private handleNew;
    private handleGeneralText;
    private completeCreation;
    private handlePrompt;
    private handleMedia;
    private deliverPrompt;
    private handleStop;
    private handleVerbosity;
    private prunePendingFileShares;
    /** Assemble one chunked outgoing file on the active Hub and deliver it through the lease gate. */
    private receiveFileShare;
    private handleReply;
    private assertInteractionCopy;
    private processCallback;
    private runAction;
    private sessionRow;
    private processInteractionCallback;
    private processOneEvent;
    private enqueueAssistantText;
    private syncQuietTopicTitle;
    private assistantIdentityKnown;
    private deliverEvent;
    private expireInteractions;
    private resolveOutboxMessageId;
    private staleDestination;
    private redirectSupersededOutbox;
    /** Claim and execute at most one pending outbox item while the lease is valid. */
    private flushOneOutbox;
    private recordOutboxSettlement;
    private interactionView;
    /**
     * Offers durable event copies from the recovery store to the active Hub.
     * Only locally persisted copies are admitted; resolved events are skipped.
     */
    ingestRecoveredEvents(events: readonly ConnectorEvent[]): Promise<readonly string[]>;
    /** RPC dispatch for connector-to-Hub calls; every call is authenticated by the transport's `from` id. */
    handleRpc(from: string, method: string, params: unknown): Promise<unknown>;
}
/** Describe one decision for Telegram final text. */
export declare function hubOutcomeText(decision: InteractionDecision): string;
