/** DSH credentials-record storage and legacy profile-token migration for OneDev. */
/** The record shape this plugin stores under its own DSH credentials key. */
export interface TodCredentialRecord {
    readonly kind: 'api-key' | 'grant';
    readonly key?: string;
    readonly env?: Readonly<Record<string, string>>;
    readonly payload?: unknown;
}
/** The structural subset of the DSH credentials service used by this plugin. */
export interface TodCredentialService {
    readRecord(key: string): Promise<TodCredentialRecord | undefined>;
    describeRecord?(key: string): Promise<{
        readonly configured: boolean;
        readonly writable: boolean;
    }>;
    modifyRecord(key: string, mutate: (current: TodCredentialRecord | undefined) => Promise<TodCredentialRecord | undefined>): Promise<TodCredentialRecord | undefined>;
}
/** The structural subset of the Host config editor used for legacy cleanup. */
export interface TodConfigEditorLike {
    edit(entry: unknown, change: (current: Record<string, unknown>, inherited: Record<string, unknown>) => Record<string, unknown>): Promise<void>;
}
/** Read an optional Host service without requiring it to be mounted. */
export declare function optionalHostService<T>(ctx: unknown, name: string): T | undefined;
export declare function todCredentialServiceOf(ctx: unknown): TodCredentialService | undefined;
/** Extract a usable access token from our api-key record; other records are not tokens. */
export declare function tokenOfTodCredentialRecord(record: TodCredentialRecord | undefined): string | undefined;
/** Read the stored OneDev token. Absent and unusable records are distinguished; errors propagate. */
export declare function readStoredTodToken(service: TodCredentialService): Promise<string | undefined>;
/** Presence and writability for UI status; never returns the token. */
export declare function describeStoredTodToken(service: TodCredentialService): Promise<{
    readonly configured: boolean;
    readonly writable: boolean;
}>;
/** Store a validated token as the plugin's own DSH credentials record. */
export declare function storeTodToken(service: TodCredentialService, token: string): Promise<void>;
export interface LegacyTodTokenMigrationOptions {
    readonly store?: TodCredentialService;
    readonly editor?: TodConfigEditorLike;
    readonly entry?: unknown;
    readonly legacyToken?: string;
    readonly log?: (message: string) => void;
    readonly cancelled?: () => boolean;
}
/**
 * Move a legacy profile-config token into DSH credentials, then remove only that
 * legacy field. A token already in the credentials store wins. Failure keeps the
 * legacy value usable; no token value is ever logged.
 */
export declare function migrateLegacyTodToken(options: LegacyTodTokenMigrationOptions): Promise<boolean>;
