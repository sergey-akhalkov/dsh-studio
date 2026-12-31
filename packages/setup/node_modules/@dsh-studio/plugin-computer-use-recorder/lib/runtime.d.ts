import type { ProcessRunner, RecordingConfig, RuntimePaths, RuntimeProvider } from './contracts.js';
export declare function resolveRuntimePaths(packageDir: string, config: RecordingConfig, platform?: NodeJS.Platform, env?: NodeJS.ProcessEnv): RuntimePaths;
/** Verify the pinned executable actually exposes the capture and H.264/MP4 contract. */
export declare function qualifyRuntime(paths: RuntimePaths, runner: ProcessRunner): Promise<void>;
export declare class PackagedRuntimeProvider implements RuntimeProvider {
    #private;
    readonly platform: NodeJS.Platform;
    constructor(packageDir: string, config: RecordingConfig, platform?: NodeJS.Platform, env?: NodeJS.ProcessEnv, arch?: NodeJS.Architecture);
    resolve(): Promise<RuntimePaths>;
}
