import type { CommandRunner } from './command.js';
import type { BacklogConfig } from './config.js';
import { type CredentialReader, type GithubApi } from './github.js';
/**
 * The one-pass preflight: every prerequisite the automation needs is checked
 * before a task or a write, and the first missing one stops the run with
 * exactly one remedy line. The check itself writes nothing.
 */
export interface PreflightInput {
    /** The checkout the automation runs in. */
    readonly root: string;
    readonly config: BacklogConfig;
    readonly credentials: CredentialReader;
    readonly api: GithubApi;
    readonly gh: CommandRunner;
    readonly openspec: CommandRunner;
    /** The Host tool registry; an enabled retro job needs both retro tools. */
    readonly tools?: {
        get(name: string): unknown;
    };
    /** The Host skill registry; an enabled retro job needs the bundled skill. */
    readonly skills?: {
        list(request: {
            readonly cwd: string;
        }): Promise<readonly unknown[]>;
    };
    readonly now?: number;
    readonly signal?: AbortSignal;
}
export type PreflightResult = {
    readonly ok: true;
    readonly repository: string;
    readonly ownerLogin: string;
    readonly appLogin: string;
    readonly appAccountId?: number | string;
} | {
    readonly ok: false;
    readonly remedy: string;
};
/** Run every missing-prerequisite check; the first failure owns the one remedy line. */
export declare function runPreflight(input: PreflightInput): Promise<PreflightResult>;
