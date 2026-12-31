import type { DshHindsightCredentialsLike } from './credentials.js';
export interface GhTokenRunResult {
    readonly status: number | null;
    readonly stdout: string;
}
export type GhTokenRunner = (executable: string, args: readonly string[]) => GhTokenRunResult;
export interface GitCliCredentialResult {
    readonly token?: string;
    readonly unreadable?: boolean;
}
export declare function findGhExecutable(env?: NodeJS.ProcessEnv, options?: {
    readonly platform?: NodeJS.Platform;
    readonly executable?: string;
}): string | undefined;
export declare function ghCliTokenForHost(host: string, options?: {
    readonly executable?: string;
    readonly run?: GhTokenRunner;
}): string | undefined;
/** Read the owner-saved OneDev server URL from the profile's top-level patch rows. */
export declare function onedevServerUrlFromPatch(profileDir: string): string | undefined;
/** Read the owner-configured GitHub CLI executable from the profile patch rows. */
export declare function githubCliExecutableFromPatch(profileDir: string): string | undefined;
export declare function onedevCliTokenForRemote(credentials: DshHindsightCredentialsLike | undefined, remoteUrl: string, profileDir: string | undefined): Promise<GitCliCredentialResult>;
