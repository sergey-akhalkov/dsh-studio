import type { RecordingConfig, RuntimePaths, RuntimeProvider } from './contracts.js';
export declare function resolveRuntimePaths(packageDir: string, config: RecordingConfig, platform?: NodeJS.Platform, env?: NodeJS.ProcessEnv): RuntimePaths;
export declare class PackagedRuntimeProvider implements RuntimeProvider {
    #private;
    readonly platform: NodeJS.Platform;
    constructor(packageDir: string, config: RecordingConfig, platform?: NodeJS.Platform, env?: NodeJS.ProcessEnv);
    resolve(): Promise<RuntimePaths>;
}
