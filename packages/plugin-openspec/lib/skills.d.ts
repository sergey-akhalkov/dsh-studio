import type { Context } from '@deepseek-ai/cordis';
import type { SkillProvider } from '@deepseek-ai/dsh-skill';
import { type ProcessResult } from './process.js';
import { type OpenSpecRuntimeManager, type RuntimeSelection } from './runtime.js';
/** The six official upstream workflow skills this plugin exposes. */
export declare const OPENSPEC_SKILL_NAMES: readonly ['openspec-explore', 'openspec-propose', 'openspec-apply-change', 'openspec-update-change', 'openspec-sync-specs', 'openspec-archive-change'];
/** Read the archive completion guidance from the packaged asset. */
export declare function loadArchiveGuidance(): string;
type ProcessRunner = (executable: string, args: readonly string[], options: {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    timeoutMs: number;
    maxOutputBytes?: number;
    signal?: AbortSignal;
}) => Promise<ProcessResult>;
/** Owns the plugin-delivered OpenSpec skills and their cache materialization. */
export declare class OpenSpecSkills {
    private catalog;
    private pending;
    private latestKey;
    private disposed;
    private readonly abort;
    private readonly cacheDir;
    private readonly guidance;
    private readonly archiveGuidance;
    private readonly exploreGuidance;
    private readonly updateGuidance;
    private readonly reviewers;
    private readonly log;
    private readonly runner;
    constructor(options: {
        cacheDir: string;
        log: (message: string) => void;
        runner?: ProcessRunner;
        reviewers?: () => unknown;
    });
    sync(selection: RuntimeSelection): Promise<void>;
    dispose(): void;
    provider(): SkillProvider;
}
export interface OpenSpecSkillsHandle {
    sync(selection: RuntimeSelection): Promise<void>;
    dispose(): void;
}
/**
 * Register the plugin-delivered official skills and the change-delegation
 * pointer when the Host exposes the optional skill and prompt services.
 */
export declare function registerOpenSpecSkills(ctx: Context, runtime: OpenSpecRuntimeManager, log: (message: string) => void, options?: {
    alwaysOn?: boolean;
    runner?: ProcessRunner;
    reviewers?: () => unknown;
}): OpenSpecSkillsHandle;
export {};
