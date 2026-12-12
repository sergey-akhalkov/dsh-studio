/**
 * The GitHub App installation token for the automatic retrospective. The app
 * authors every retro write; the owner's stored `gh` login is never used.
 *
 * The app id, installation id, and secret key come from the checkout's
 * machine-local `.dsh/backlog.json` (the same registry the backlog automation
 * reads), and the private key from the profile secret that registry names. A
 * short-lived installation token is minted per call and never stored. This
 * boundary is a deliberate copy of `packages/plugin-backlog/src/host/github.ts`:
 * the session-retro bundle ships alone and must not depend on a sibling plugin.
 */
/** The credential-record subset the private-key read needs. */
export interface SecretRecord {
    readonly kind: 'api-key' | 'grant';
    readonly key?: string;
    readonly payload?: unknown;
}
/** The profile credentials service seam; tests replace it. */
export interface SecretReader {
    readRecord(key: string): Promise<SecretRecord | undefined>;
}
interface AppSettings {
    readonly appId: string;
    readonly installationId: string;
    readonly privateKeySecret: string;
}
/** Read the app identity from the checkout's machine-local backlog registry. */
export declare function appSettingsOf(root: string): AppSettings;
/** The private key carried by a credential record, as a PEM. */
export declare function privateKeyOf(record: SecretRecord | undefined, secretKey: string): string;
/** The app JWT: ten minutes minus one minute of clock skew, RS256. */
export declare function appJwt(appId: string, privateKey: string, now?: number): string;
/**
 * Mint the installation token for one automatic retrospective call. Any missing
 * configuration, secret, credentials service, or refused request throws its one
 * remedy; the caller refuses the publication instead of falling back to the
 * owner's credentials.
 */
export declare function appInstallationToken(root: string, secrets: SecretReader | undefined, now?: number): Promise<string>;
/** The `gh` child environment for an app-authored read or write. */
export declare function installationTokenEnv(token: string, base?: NodeJS.ProcessEnv): NodeJS.ProcessEnv;
export {};
