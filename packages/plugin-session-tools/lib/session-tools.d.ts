import type { SessionSpawnAuthority } from './grant-authority.js';
import type { PromptOutcome, RemoteRootSessionTransport, RootSessionToolsService, SpawnOutcome, StopOutcome, WaitResult } from './types.js';
interface RawEvent {
    readonly seq?: unknown;
    readonly type?: unknown;
    readonly time?: unknown;
    readonly data?: unknown;
    readonly surfaceOp?: unknown;
    readonly sourceEventSeqs?: unknown;
    readonly ignorable?: unknown;
}
interface SessionHeaderLike {
    readonly id?: unknown;
    readonly createdAt?: unknown;
    readonly cwd?: unknown;
    readonly agentPreset?: unknown;
    readonly parentSession?: unknown;
    readonly origin?: unknown;
}
interface LiveSessionLike {
    readonly id?: unknown;
    readonly header?: SessionHeaderLike;
    snapshotEvents?(): readonly RawEvent[];
}
export interface SessionControllerLike {
    list?(request?: unknown): Promise<{
        readonly items?: readonly {
            readonly sessionId?: unknown;
            readonly running?: unknown;
        }[];
    }>;
    create?(request: {
        readonly workspaceId: string;
        readonly sessionId: string;
        readonly agentPreset?: string;
    }): Promise<{
        readonly sessionId?: unknown;
        readonly agentPreset?: unknown;
    } | string>;
    prompt?(request: {
        readonly requestId: string;
        readonly sessionId: string;
        readonly mode: 'queue';
        readonly content: readonly {
            readonly type: 'text';
            readonly text: string;
        }[];
    }, signal: AbortSignal): Promise<{
        readonly accepted?: unknown;
    }>;
    cancel?(request: {
        readonly sessionId: string;
    }): {
        readonly accepted?: unknown;
    };
    wait?(request: {
        readonly sessionId: string;
        readonly timeoutMs?: number;
        readonly afterSeq?: number;
        readonly maxMessages?: number;
    }, signal: AbortSignal): Promise<WaitValueLike>;
}
interface WaitValueLike {
    readonly reason?: unknown;
    readonly state?: {
        readonly active?: unknown;
        readonly running?: unknown;
        readonly cursor?: unknown;
        readonly queue?: unknown;
        readonly pendingInput?: unknown;
    };
    readonly output?: {
        readonly records?: unknown;
        readonly truncated?: unknown;
    };
}
export interface WorkspaceRegistryLike {
    list?(): readonly {
        readonly id: string;
        readonly title?: string;
        readonly path?: string;
    }[];
    resolveBySession?(sessionId: string): {
        readonly id: string;
    } | undefined;
    environments?: {
        mainDirectory?(id: string): string;
    };
}
export interface SessionsLike {
    get?(sessionId: string): LiveSessionLike | undefined;
    flush?(session: LiveSessionLike): Promise<boolean>;
}
export interface SessionQueryLike {
    readSession?(sessionId: string): Promise<{
        readonly session?: SessionHeaderLike;
        readonly header?: SessionHeaderLike;
        readonly events?: readonly RawEvent[];
    }>;
}
type ServiceSource<T> = T | (() => T | undefined) | undefined;
export interface SessionToolsHostOptions {
    readonly authority: SessionSpawnAuthority;
    readonly controller?: ServiceSource<SessionControllerLike>;
    readonly workspaceRegistry?: ServiceSource<WorkspaceRegistryLike>;
    readonly sessions?: ServiceSource<SessionsLike>;
    readonly sessionQuery?: ServiceSource<SessionQueryLike>;
    readonly remoteTransport?: ServiceSource<RemoteRootSessionTransport>;
}
export declare class SessionToolsHost implements RootSessionToolsService {
    readonly authority: SessionSpawnAuthority;
    private readonly options;
    private readonly promptBaselines;
    private readonly spawnInFlight;
    private readonly spawnLocks;
    constructor(options: SessionToolsHostOptions);
    private withSpawnLock;
    private controller;
    private workspaceRegistry;
    private sessions;
    private sessionQuery;
    private remoteTransport;
    private localWorkspaces;
    private readEvents;
    private activeChildren;
    sessionBinding(sessionId: string): Promise<{
        readonly sessionId: string;
        readonly createdAt: number;
        readonly cwd?: string;
        readonly workspaceId?: string;
        readonly agentPreset?: string;
    } | undefined>;
    list(callerSessionId: string, input?: {
        readonly nodeId?: string;
    }): Promise<unknown>;
    localCatalog(): Promise<{
        readonly nodeId: 'local';
        readonly workspaces: readonly {
            readonly id: string;
            readonly title?: string;
            readonly path?: string;
        }[];
    }>;
    spawn(callerSessionId: string, input: {
        readonly nodeId?: string;
        readonly workspaceId: string;
        readonly agentPreset?: string;
        readonly requestId?: string;
    }, signal?: AbortSignal): Promise<SpawnOutcome>;
    private spawnOnce;
    private sessionExists;
    prompt(callerSessionId: string, input: {
        readonly nodeId?: string;
        readonly sessionId: string;
        readonly text: string;
        readonly requestId?: string;
    }, signal?: AbortSignal): Promise<PromptOutcome>;
    wait(callerSessionId: string, input: {
        readonly nodeId?: string;
        readonly sessionId: string;
        readonly promptRequestId: string;
        readonly afterSeq?: number;
        readonly timeoutMs?: number;
        readonly maxMessages?: number;
        readonly limit?: number;
    }, signal?: AbortSignal): Promise<WaitResult>;
    stop(callerSessionId: string, input: {
        readonly nodeId?: string;
        readonly sessionId: string;
        readonly requestId?: string;
    }, signal?: AbortSignal): Promise<StopOutcome>;
}
export interface RootSessionToolExec {
    readonly agent?: {
        readonly session?: {
            readonly id?: unknown;
        };
    };
    readonly sessionId?: string;
    readonly signal?: AbortSignal;
}
export interface RootSessionToolDefinition {
    readonly name: string;
    readonly description: string;
    readonly parameters: Record<string, unknown>;
    readonly output: {
        readonly schema: Record<string, unknown>;
        render(args: unknown, value: unknown): readonly unknown[];
    };
    execute(args: unknown, exec: RootSessionToolExec): Promise<unknown>;
}
export interface RootSessionToolRegistry {
    register(definition: RootSessionToolDefinition): unknown;
}
export declare function rootSessionToolDefinitions(host: RootSessionToolsService): readonly RootSessionToolDefinition[];
export declare function registerRootSessionTools(registry: RootSessionToolRegistry, host: RootSessionToolsService): () => void;
export {};
