export declare const WEBHOOK_DELIVERY_RECORD_KEY = "dsh-studio-hindsight/webhook-delivery";
export declare const WEBHOOK_DELIVERY_PAYLOAD_VERSION = 1;
export interface WebhookHttpConfig {
    readonly method: string;
    readonly timeout_seconds: number;
    readonly headers: Readonly<Record<string, string>>;
    readonly params: Readonly<Record<string, string>>;
}
export interface ProtectedWebhookDelivery {
    readonly deliveryRef: string;
    readonly clusterId: string;
    readonly bankId: string;
    readonly webhookId: string;
    readonly url: string;
    readonly secret: string | null;
    readonly httpConfig: WebhookHttpConfig;
}
export interface WebhookDeliveryPayload {
    readonly version: 1;
    /** Opaque random delivery ref -> protected delivery configuration. */
    readonly deliveries: Readonly<Record<string, ProtectedWebhookDelivery>>;
    /** Local-only current and retired sentinel values; never shared or restored. */
    readonly redactionRegistry: readonly string[];
}
export interface WebhookCredentialRecord {
    readonly kind?: unknown;
    readonly payload?: unknown;
    readonly [key: string]: unknown;
}
export interface WebhookCredentialStoreLike {
    readRecord(key: string): Promise<WebhookCredentialRecord | undefined>;
    modifyRecord(key: string, mutate: (current: WebhookCredentialRecord | undefined) => Promise<WebhookCredentialRecord | undefined>): Promise<WebhookCredentialRecord | undefined>;
}
export declare class WebhookSidecarError extends Error {
    readonly code: 'invalid-state' | 'unavailable' | 'invalid-config';
    constructor(code: WebhookSidecarError['code'], message: string, options?: {
        cause?: unknown;
    });
}
export declare function parseWebhookDeliveryPayload(record: unknown): WebhookDeliveryPayload;
export interface WebhookDeliverySidecarOptions {
    readonly newRef?: () => string;
}
/** Serialized read/modify access over the DSH credential record. */
export declare class WebhookDeliverySidecar {
    private readonly store;
    private readonly newRef;
    private queue;
    constructor(store: WebhookCredentialStoreLike, options?: WebhookDeliverySidecarOptions);
    private serialize;
    readPayload(): Promise<WebhookDeliveryPayload>;
    /** Atomically update the record; errors leave the previous record in place. */
    update(mutate: (current: WebhookDeliveryPayload) => WebhookDeliveryPayload | Promise<WebhookDeliveryPayload>): Promise<WebhookDeliveryPayload>;
    /**
     * Reuse an existing opaque ref only when the full delivery config is
     * unchanged; changed config receives a new ref while old entries stay.
     */
    storeCurrentDeliveries(input: {
        readonly clusterId: string;
        readonly bankId: string;
        readonly webhookId: string;
        readonly url: string;
        readonly secret: string | null;
        readonly httpConfig: WebhookHttpConfig;
        readonly retiredValues: readonly string[];
    }): Promise<{
        deliveryRef: string;
        record: ProtectedWebhookDelivery;
    }>;
    /** Find a matching protected delivery for restore, including saved HTTP config. */
    findMatchingDelivery(match: {
        readonly clusterId: string;
        readonly bankId: string;
        readonly webhookId: string;
        readonly deliveryRef: string;
    }): Promise<ProtectedWebhookDelivery | undefined>;
    /** Remove registry values only when local history can no longer contain them. */
    pruneRedactionRegistry(keep: (value: string) => boolean): Promise<WebhookDeliveryPayload>;
}
export declare function canonicalJson(value: unknown): string;
export declare function normalizeHttpConfig(value: unknown): WebhookHttpConfig;
/** Sensitive values from a delivery config plus complete target URL variants. */
export declare function deliverySensitiveValues(url: string, secret: string | null, httpConfig: WebhookHttpConfig): string[];
