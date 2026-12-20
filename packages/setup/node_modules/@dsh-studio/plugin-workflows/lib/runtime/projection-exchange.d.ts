import type { PreparedProjectionDelta, ProjectionStore } from './projections.js';
export declare const PROJECTION_EXCHANGE_VERSION = 1;
export declare const PROJECTION_EXCHANGE_FILE = "projection.json";
export interface ProducerFrontier {
    readonly producerId: string;
    readonly producerEpoch: number;
    readonly sequence: number;
}
/** Minimum durable/applied frontier for one producer required by an operation. */
export type RequiredProducerFrontier = ProducerFrontier;
export interface ProjectionExchangeBody {
    readonly v: typeof PROJECTION_EXCHANGE_VERSION;
    readonly workspaceId: string;
    readonly publisherId: string;
    readonly publisherEpoch: number;
    readonly generation: number;
    readonly publishedAt: number;
    /** Full snapshot: replaces local decisions even when the delta generation skips one or more. */
    readonly fullSync: boolean;
    readonly frontiers: readonly ProducerFrontier[];
    readonly delta: PreparedProjectionDelta;
}
export interface SignedProjectionDocument extends ProjectionExchangeBody {
    readonly hmac: string;
}
export interface FrontierValidation {
    readonly ok: boolean;
    readonly gaps: readonly string[];
}
export declare class ProjectionIntegrityError extends Error {
    readonly name = "ProjectionIntegrityError";
}
export declare class ProjectionStaleError extends Error {
    readonly name = "ProjectionStaleError";
}
export declare class ProjectionFrontierError extends Error {
    readonly name = "ProjectionFrontierError";
    readonly gaps: readonly string[];
    constructor(gaps: readonly string[]);
}
export interface ProjectionExchangeOptions {
    readonly directory: string;
    readonly workspaceId: string;
    readonly hmacKey: Buffer;
}
export interface PublishProjectionInput {
    readonly publisherId: string;
    readonly publisherEpoch: number;
    readonly generation: number;
    readonly frontiers: readonly ProducerFrontier[];
    readonly delta: PreparedProjectionDelta;
    readonly publishedAt?: number;
    /** Publisher declares this projection a complete state replacing all earlier local decisions. */
    readonly fullSync?: boolean;
}
export interface AcceptProjectionOptions {
    readonly projections: ProjectionStore;
    readonly requiredFrontiers?: readonly RequiredProducerFrontier[];
    readonly minimumPublisherEpoch?: number;
    readonly expectedPublisherId?: string;
}
/**
 * Checks required durable/applied producer frontiers and rejects gap, stale-epoch, or regressed
 * frontiers. A missing producer is an unconfirmed frontier and blocks dependent authority.
 */
export declare function validateProducerFrontiers(frontiers: readonly ProducerFrontier[], required: readonly RequiredProducerFrontier[], previous?: ReadonlyMap<string, ProducerFrontier>): FrontierValidation;
/** Signs a projection body with the shared runtime HMAC key. */
export declare function signProjection(body: ProjectionExchangeBody, hmacKey: Buffer): SignedProjectionDocument;
/** Rejects unsigned, malformed, or tampered projection documents. */
export declare function verifySignedProjection(value: unknown, hmacKey: Buffer): ProjectionExchangeBody;
/**
 * File-backed signed projection exchange. Followers accept only verified projections whose
 * publisher epoch advances with a full sync, generation advances contiguously (or skips with a
 * full sync that clears prior decisions), and required producer frontiers are confirmed; every
 * rejection invalidates local protected authority for the workspace.
 */
export declare class ProjectionExchange {
    readonly directory: string;
    readonly workspaceId: string;
    readonly path: string;
    private readonly hmacKey;
    private lastAccepted;
    private lastFrontiers;
    constructor(options: ProjectionExchangeOptions);
    get accepted(): ProjectionExchangeBody | undefined;
    /** Verifies the exchange file without accepting it into the local projection store. */
    read(): Promise<ProjectionExchangeBody | undefined>;
    publish(input: PublishProjectionInput): Promise<SignedProjectionDocument>;
    /**
     * Verifies, checks monotonic publisher epoch/generation and required producer frontiers, then
     * applies the signed delta to the local projection store. Any failure invalidates authority.
     */
    accept(options: AcceptProjectionOptions): Promise<ProjectionExchangeBody>;
    /** Validates new operation requirements against the last accepted frontiers. */
    checkRequiredFrontiers(required: readonly RequiredProducerFrontier[]): FrontierValidation;
}
