import type { ProcessRunner, RecordingConfig, RuntimePaths, RuntimeProvider } from './contracts.js';
export declare function resolveRuntimePaths(packageDir: string, config: RecordingConfig, platform?: NodeJS.Platform, env?: NodeJS.ProcessEnv): RuntimePaths;
/** Verify the pinned executables actually expose the capture and encoder contract. */
export declare function qualifyRuntime(paths: RuntimePaths, runner: ProcessRunner): Promise<void>;
export declare class PackagedRuntimeProvider implements RuntimeProvider {
    #private;
    readonly platform: NodeJS.Platform;
    constructor(packageDir: string, config: RecordingConfig, platform?: NodeJS.Platform, env?: NodeJS.ProcessEnv, arch?: NodeJS.Architecture);
    resolve(): Promise<RuntimePaths>;
}
