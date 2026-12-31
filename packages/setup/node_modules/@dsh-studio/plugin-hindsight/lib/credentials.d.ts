/** DSH credentials adapter for Hindsight LLM/Git credentials and protected webhook records. */
import type { HindsightCredentialStorePort } from './settings-workflow.js';
import type { WebhookCredentialRecord, WebhookCredentialStoreLike } from './webhook-delivery-sidecar.js';
export declare const HINDSIGHT_LLM_CREDENTIAL_REF = "HINDSIGHT_API_LLM_API_KEY";
export declare const HINDSIGHT_DEEPSEEK_CREDENTIAL_REF = "DEEPSEEK_API_KEY";
export declare const HINDSIGHT_GIT_CREDENTIAL_RECORD = "dsh-studio-hindsight/git-access-token";
export declare function isDeepSeekProvider(provider: string | undefined): boolean;
export interface DshCredentialDescriptorLike {
    readonly configured?: boolean;
    readonly writable?: boolean;
    readonly source?: string;
    readonly cause?: string;
    readonly reason?: string;
}
export interface DshHindsightCredentialsLike {
    describe?(reference: string): Promise<DshCredentialDescriptorLike> | DshCredentialDescriptorLike;
    get?(reference: string): Promise<string | undefined> | string | undefined;
    resolve?(reference: string): Promise<{
        readonly value?: string;
        readonly source?: string;
    } | undefined> | {
        readonly value?: string;
        readonly source?: string;
    } | undefined;
    set?(reference: string, value: string): Promise<unknown> | unknown;
    describeRecord?(key: string): Promise<DshCredentialDescriptorLike> | DshCredentialDescriptorLike;
    readRecord?(key: string): Promise<WebhookCredentialRecord | undefined>;
    modifyRecord?(key: string, mutate: (current: WebhookCredentialRecord | undefined) => Promise<WebhookCredentialRecord | undefined> | WebhookCredentialRecord | undefined): Promise<WebhookCredentialRecord | undefined>;
}
export interface DshCredentialReadResult {
    readonly present: boolean;
    readonly value?: string;
    readonly unreadable?: boolean;
}
/** Read a DSH credential reference, distinguishing absence from an unreadable value. */
export declare function readDshCredentialReference(service: DshHindsightCredentialsLike | undefined, reference: string): Promise<DshCredentialReadResult>;
export interface DshHindsightCredentialStoreOptions {
    readonly isDeepSeekProvider?: () => boolean;
}
export declare function createDshHindsightCredentialStore(credentials: () => DshHindsightCredentialsLike | undefined, options?: DshHindsightCredentialStoreOptions): HindsightCredentialStorePort;
/** DSH grant-record adapter for the protected webhook delivery sidecar. */
export declare function createDshWebhookRecordStore(credentials: () => DshHindsightCredentialsLike | undefined): WebhookCredentialStoreLike;
