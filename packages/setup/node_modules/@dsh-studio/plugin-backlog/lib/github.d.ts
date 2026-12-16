/**
 * The GitHub App boundary. Every automation read and write goes through an
 * installation token minted for the current call; the private key is read from
 * a profile secret and never stored in the checkout or a run report.
 */
/** The subset of the REST API this plugin calls. */
export interface GithubApi {
    request<T = unknown>(request: {
        readonly method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
        readonly path: string;
        readonly token: string;
        readonly body?: unknown;
        readonly signal?: AbortSignal;
    }): Promise<{
        readonly status: number;
        readonly data: T;
    }>;
}
/** One durable credential record as far as the private-key read needs. */
export interface CredentialRecord {
    readonly kind: 'api-key' | 'grant';
    readonly key?: string;
    readonly payload?: unknown;
}
/** The credentials service seam; tests replace it with a record map. */
export interface CredentialReader {
    readRecord(key: string): Promise<CredentialRecord | undefined>;
}
/** One installation token and its expiry; mint per operation, never persist. */
export interface InstallationToken {
    readonly token: string;
    readonly expiresAt: string;
}
/** The installed app's authenticated identity, including its stable account id when GitHub reports it. */
export interface AppAccount {
    readonly login: string;
    readonly id?: number | string;
}
/** One GitHub account reference as API or CLI responses carry it. */
export interface GithubAccount {
    readonly login?: unknown;
    readonly id?: unknown;
    readonly type?: unknown;
    readonly is_bot?: unknown;
}
/** The app JWT: ten minutes minus one minute of clock skew, RS256. */
export declare function appJwt(appId: string, privateKey: string, now?: number): string;
/** The private key carried by a record: a grant payload or an api-key value. */
export declare function privateKeyOf(record: CredentialRecord | undefined, secretKey: string): string;
/** Read and validate the private key from the profile secret at call time. */
export declare function readPrivateKey(credentials: CredentialReader, secretKey: string): Promise<string>;
/** The HTTP API over `fetch`; a structured response is data, a network failure throws. */
export declare function fetchGithubApi(baseUrl?: string): GithubApi;
/** Mint one installation token; the token is returned and never logged. */
export declare function mintInstallationToken(input: {
    readonly appId: string;
    readonly installationId: string;
    readonly privateKey: string;
    readonly api: GithubApi;
    readonly now?: number;
    readonly signal?: AbortSignal;
}): Promise<InstallationToken>;
/** The app bot login (`<slug>[bot]`) from the authenticated app record. */
export declare function appLoginOf(input: {
    readonly appId: string;
    readonly privateKey: string;
    readonly api: GithubApi;
    readonly now?: number;
    readonly signal?: AbortSignal;
}): Promise<string>;
/**
 * Resolve the installed app bot's login and stable user account id. The app
 * record's id identifies the GitHub App, not its bot user; the actor that
 * authors REST/CLI records is `GET /users/<slug>[bot]`.
 */
export declare function appAccountOf(input: {
    readonly appId: string;
    readonly privateKey: string;
    readonly api: GithubApi;
    readonly now?: number;
    readonly signal?: AbortSignal;
}): Promise<AppAccount>;
/**
 * Whether a GitHub-reported login is the configured app. The API identifies the
 * bot as `<slug>[bot]`, while the GitHub CLI serializes the same app as
 * `app/<slug>`. A bare `<slug>` is accepted only when the caller independently
 * knows the author is a bot: a human account can carry the same login, so the
 * name alone never proves that the app wrote it.
 */
export declare function isAppLogin(login: string, appLogin: string, isBot?: boolean): boolean;
/**
 * Whether a GitHub account is the configured app. A stable account id, when
 * both sides report one, decides first; otherwise the two supported bot login
 * forms are recognized and a bare slug needs independent bot evidence.
 */
export declare function isAppAccount(account: GithubAccount | undefined, app: string | AppAccount, evidence?: {
    readonly isBot?: boolean;
}): boolean;
/**
 * Mint installation tokens lazily and renew them when the previous token is
 * expired or near expiry. There is no fallback identity: a failed mint throws.
 */
export declare function installationTokenProvider(input: {
    readonly mint: () => Promise<InstallationToken>;
    readonly now?: () => number;
    readonly renewBeforeMs?: number;
}): {
    token(): Promise<string>;
};
/**
 * `gh` environment for an app-authored write. Both token variables are set so
 * `gh` cannot fall back to the owner's stored login; the token is never passed
 * as an argument.
 */
export declare function appTokenEnv(token: string, base?: NodeJS.ProcessEnv): NodeJS.ProcessEnv;
