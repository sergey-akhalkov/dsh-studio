import type { OwnerConsentService } from './owner-consent.js';
export interface ConnectionFetchRouteLike {
    readonly path: string;
    readonly methods: readonly ('GET' | 'HEAD' | 'POST')[];
    readonly requestBody: 'buffered';
    fetch(request: Request): Promise<Response>;
}
export interface ConnectionFetchRegistryLike {
    register(route: ConnectionFetchRouteLike): unknown;
}
export interface ConnectionLike {
    readonly fetch?: ConnectionFetchRegistryLike;
}
export declare function ownerAccessRoutes(consent: OwnerConsentService): readonly ConnectionFetchRouteLike[];
export declare function registerOwnerAccessRoutes(connection: ConnectionLike | undefined, consent: OwnerConsentService): () => void;
