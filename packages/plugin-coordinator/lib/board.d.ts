/**
 * The durable workspace board: manager generations, topics, decisions, and
 * claims live in one Host storage domain, so a successor and a restarted Host
 * read the same records. The board is an in-memory mirror of one open domain;
 * every mutation persists before it becomes visible.
 *
 * Records are untrusted when they come back from storage: the declared table
 * schemas validate every field before a record enters the board.
 */
/** One table of an opened storage domain. */
export interface StorageTableLike<V> {
    get(key: string): V | undefined;
    entries(): IterableIterator<[string, V]>;
    put(key: string, value: V): Promise<void>;
    delete(key: string): Promise<boolean>;
}
/** One opened domain handle. */
export interface StorageDomainLike {
    table(name: string): StorageTableLike<unknown>;
    close(): Promise<void>;
}
/** A declared table schema, as the domain facility validates it. */
export interface StorageTableSpecLike {
    readonly valueSchema: {
        parse(value: unknown): unknown;
    };
}
/** The storage-domain facility's open seam. */
export interface StorageServiceLike {
    open(spec: {
        readonly name: string;
        readonly version: number;
        readonly tables: Readonly<Record<string, StorageTableSpecLike>>;
    }): Promise<StorageDomainLike>;
}
/**
 * Stable identity of the board domain. The storage backend accepts a unit
 * name only when it matches `[a-z][a-z0-9_]*`, so the name uses underscores.
 */
export declare const BOARD_DOMAIN_NAME = "dsh_studio_coordinator";
export declare const BOARD_DOMAIN_VERSION = 1;
/**
 * The hyphenated readable base an earlier build used for its domains. The live
 * storage backend refuses these names, so they are migration probes only and
 * never name a new board.
 */
export declare const LEGACY_BOARD_DOMAIN_NAME = "dsh-studio-coordinator";
/** Identity used when the launcher supplies no profile name. */
export declare const DEFAULT_HOST_ID = "default";
/** The running profile name DSH supplies through `profileContext` at Host registration. */
export declare function profileHostId(profile: {
    readonly name?: unknown;
} | undefined): string;
/**
 * One Host profile's domain: distinct Hosts sharing a Harness home never see
 * each other's managers, while the same Host profile recovers its board after
 * a restart. The exact profile name is part of the identity, so profiles whose
 * readable names coincide (`qa.web` and `qa-web`) never share a domain.
 */
export declare function boardDomainName(hostId: string): string;
/**
 * The domain an earlier build wrote for one identity: it used the readable
 * hyphenated name alone, so two profile names could collide there. The live
 * storage backend refuses that name as a unit name, so it is only a migration
 * probe, never a new board.
 */
export declare function legacyBoardDomainName(hostId: string): string;
/**
 * The Host identity the earlier build derived from `DSH_PROFILE`. Only a
 * migration may trust it: it is exactly what that build used to name a domain.
 */
export declare function legacyProfileHostId(env: {
    readonly DSH_PROFILE?: string;
}): string;
export interface ManagerRecord {
    sessionId: string;
    workspace: string;
    number: number;
    status: 'current' | 'retired';
    roots: string[];
    generation: number;
    openedAt: number;
    lastActivityAt: number;
    failures: number;
    rotationPending: boolean;
}
export type TopicReason = 'decision' | 'timeout' | 'unavailable' | 'failure';
export interface TopicRecord {
    id: string;
    workspace: string;
    asker: string;
    question: string;
    resource?: string;
    participants: string[];
    openedAt: number;
    status: 'open' | 'closed';
    reason?: TopicReason;
    outcome?: string;
    holder?: string;
    decidedBy?: string;
    closedAt?: number;
}
export interface DecisionRecord {
    id: string;
    topicId: string;
    workspace: string;
    decidedBy: 'coordinator' | 'fallback';
    reason: TopicReason;
    coordinator?: string;
    holder?: string;
    outcome: string;
    at: number;
}
export interface ClaimRecord {
    workspace: string;
    resource: string;
    claims: Array<{
        root: string;
        at: number;
    }>;
    holder?: string;
    leasedAt?: number;
    state: 'held' | 'unassigned';
}
/** One board-domain marker: the owning Host profile, or an unfinished adoption. */
export interface MetaRecord {
    key: string;
    value: string;
}
/** One recipient's not-yet-delivered outcome; `deliveredAt` marks a completed send. */
export interface DeliveryRecord {
    topicId: string;
    sessionId: string;
    workspace: string;
    at: number;
    deliveredAt?: number;
}
/** One persisted coordination message: the question or a published outcome. */
export interface MessageRecord {
    id: string;
    topicId: string;
    workspace: string;
    author: string;
    kind: 'question' | 'outcome';
    text: string;
    at: number;
}
declare function parseManager(value: unknown): ManagerRecord;
declare function parseTopic(value: unknown): TopicRecord;
declare function parseDecision(value: unknown): DecisionRecord;
declare function parseClaim(value: unknown): ClaimRecord;
declare function parseMessage(value: unknown): MessageRecord;
declare function parseMeta(value: unknown): MetaRecord;
declare function parseDelivery(value: unknown): DeliveryRecord;
/** Key one pending delivery by its topic and recipient without ambiguity. */
export declare function deliveryKey(topicId: string, sessionId: string): string;
/** The declared board domain; `defineDomain`-compatible without a DSH import. */
export declare const BOARD_SPEC: {
    readonly name: "dsh_studio_coordinator";
    readonly version: 1;
    readonly tables: {
        readonly managers: {
            readonly valueSchema: {
                readonly parse: typeof parseManager;
            };
        };
        readonly topics: {
            readonly valueSchema: {
                readonly parse: typeof parseTopic;
            };
        };
        readonly decisions: {
            readonly valueSchema: {
                readonly parse: typeof parseDecision;
            };
        };
        readonly claims: {
            readonly valueSchema: {
                readonly parse: typeof parseClaim;
            };
        };
        readonly messages: {
            readonly valueSchema: {
                readonly parse: typeof parseMessage;
            };
        };
        readonly deliveries: {
            readonly valueSchema: {
                readonly parse: typeof parseDelivery;
            };
        };
        readonly meta: {
            readonly valueSchema: {
                readonly parse: typeof parseMeta;
            };
        };
    };
};
/** Key one claim by its workspace and resource without ambiguity. */
export declare function claimKey(workspace: string, resource: string): string;
/** One readable board state for a workspace, bounded for a prompt context. */
export declare class Board {
    #private;
    private constructor();
    /**
     * Open one Host profile's domain and reconstruct the board from its records.
     * A board left by a previous build is adopted only through one of the
     * verifiable bindings below; a non-empty board this build did not write and
     * cannot attribute is refused instead of claimed. An interrupted adoption
     * resumes here.
     *
     * `legacyHostId` is the identity the earlier build derived from `DSH_PROFILE`
     * (see {@link legacyProfileHostId}); it is only used to bind a board that
     * build left without an owner marker.
     */
    static open(storage: StorageServiceLike, hostId: string, legacyHostId?: string): Promise<Board>;
    /** The declared table names, in domain order. */
    static get tables(): readonly string[];
    /** Release the domain handle. */
    close(): Promise<void>;
    managers(): ManagerRecord[];
    managerOf(sessionId: string): ManagerRecord | undefined;
    managersFor(workspace: string): ManagerRecord[];
    currentManager(workspace: string): ManagerRecord | undefined;
    /** Current coordinator Session IDs across every workspace in this Host. */
    currentManagerIds(): string[];
    topics(workspace?: string): TopicRecord[];
    openTopics(workspace: string): TopicRecord[];
    topic(id: string): TopicRecord | undefined;
    decisions(workspace?: string): DecisionRecord[];
    /**
     * Strictly increasing decision time inside one workspace. Wall-clock time
     * orders decisions normally; equal or backward clock values cannot make a
     * later decision look older than a recorded holder assignment.
     */
    nextDecisionAt(workspace: string, now: number): number;
    /** The first recorded outcome for one topic; a close interrupted after it can finish from it. */
    decisionFor(topicId: string): DecisionRecord | undefined;
    claim(workspace: string, resource: string): ClaimRecord | undefined;
    /** Claims of one workspace, or every claim when no workspace is named. */
    claims(workspace?: string): ClaimRecord[];
    /** Persisted coordination messages, oldest first. */
    messages(workspace?: string): MessageRecord[];
    messagesFor(topicId: string): MessageRecord[];
    /** One recipient's delivery record for a topic. */
    delivery(topicId: string, sessionId: string): DeliveryRecord | undefined;
    /** Deliveries still awaiting a send for one recipient, oldest first. */
    pendingDeliveries(sessionId: string): DeliveryRecord[];
    /** Every delivery record, for adoption of a legacy board. */
    deliveries(): DeliveryRecord[];
    /** Every workspace the board has ever coordinated in this Host. */
    workspaces(): string[];
    putManager(record: ManagerRecord): Promise<void>;
    putTopic(record: TopicRecord): Promise<void>;
    putDecision(record: DecisionRecord): Promise<void>;
    putClaim(record: ClaimRecord): Promise<void>;
    putMessage(record: MessageRecord): Promise<void>;
    putDelivery(record: DeliveryRecord): Promise<void>;
    /** Copy every record of an empty profile's predecessor board into this one. */
    adopt(source: Board): Promise<void>;
    /**
     * The model-facing board for one workspace: the current manager, open topics
     * with their original opening time, claims and holders, and recent decisions.
     * Bounded so the coordinator prompt stays predictable.
     */
    render(workspace: string): string;
}
export {};
