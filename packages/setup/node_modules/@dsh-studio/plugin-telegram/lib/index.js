/**
 * Telegram mesh plugin entry: inert without a token, owner id, and group id;
 * otherwise it starts the automatic or static LAN mesh runtime.
 */
import { homedir, hostname } from 'node:os';
import { join } from 'node:path';
import { resolveConfig, unwrapConfig } from './config.js';
import { createTelegramFileTool } from './file-share-tool.js';
import { registerTelegramPromptGuidance } from './guidance.js';
import { autoClusterStatePath, defaultNodeId, deriveMeshPsk, readPersistedClusterConfig, } from './mesh/auto-cluster.js';
import { AUTO_DEFAULT_PORTS, AutoJoinAgent, AutoMeshMember, tryLoadAutoClusterState, } from './mesh/auto-runtime.js';
import { MeshRuntime } from './mesh/runtime.js';
import { loadMeshTls, resolveMeshConfig } from './mesh/settings.js';
import { errorMessageOf } from './surfaces.js';
/** Cordis plugin name, equal to the package name. */
export const name = '@dsh-studio/plugin-telegram';
/** Host services the mesh composes on. */
export const inject = [
    'sessions',
    'sessionController',
    'sessionTitle',
    'workspaceRegistry',
    'sessionQuery',
];
/** Register one Host event without importing the DSH event catalogs into this package. */
function listen(ctx, name, listener, options) {
    const host = ctx;
    host.on(name, listener, options);
}
/** Wire one mesh runtime into its Host context: artifact guidance and session listeners. */
export function wireMeshRuntimeContext(ctx, setRuntime, runtime) {
    setRuntime(runtime);
    const wirePromptGuidance = (owner) => registerTelegramPromptGuidance(owner);
    if (typeof ctx.inject === 'function')
        ctx.inject(['systemPrompt'], wirePromptGuidance);
    else
        wirePromptGuidance(ctx);
    const connector = runtime.connector;
    listen(ctx, 'session/event', (session, event) => connector.observeEvent(session, event));
    listen(ctx, 'session/created', (session) => connector.sessionStarted(session));
    listen(ctx, 'workspace/session-archived', ({ sessionId }) => connector.sessionArchived(sessionId));
    listen(ctx, 'user-questions/request', (request, next) => connector.onQuestion(request, next), { prepend: true });
    listen(ctx, 'approval/request', (request, next) => connector.onApproval(request, next), { prepend: true });
}
/** Wire the bridge into one Harness host. */
export { Config } from './config.js';
function applyRuntime(ctx, config) {
    const logger = ctx.logger('dsh-studio-telegram');
    const explicitMesh = config.mesh !== undefined;
    const normalizedConfig = config.instanceId === undefined ? { ...config, instanceId: defaultNodeId() } : config;
    const resolved = resolveConfig(normalizedConfig);
    if (config.enabled === false ||
        (resolved.kind === 'inert' && resolved.reason === 'disabled by configuration')) {
        logger.info('telegram bridge is inert: disabled by configuration');
        return;
    }
    const sessions = ctx.get('sessions');
    const controller = ctx.get('sessionController');
    const sessionTitle = ctx.get('sessionTitle');
    const workspaceRegistry = ctx.get('workspaceRegistry');
    const sessionQuery = ctx.get('sessionQuery');
    if (sessions === undefined || controller === undefined || sessionTitle === undefined) {
        logger.warn('telegram bridge: required Host services are unavailable; the bridge is inert');
        return;
    }
    const mediaServices = () => ({
        fileUploads: ctx.get('fileUploads'),
        speechToText: ctx.get('speechToText'),
    });
    const dshHome = process.env.DSH_HOME ?? join(homedir(), '.dsh');
    const meshDeps = {
        controller,
        sessions,
        sessionTitle,
        sessionQuery: sessionQuery,
        workspaceRegistry: workspaceRegistry,
        agentPresets: ctx.get('agentPresets'),
        services: mediaServices,
        logger: logger,
    };
    let activeRuntime;
    const registerTool = (owner) => {
        const tools = owner.get('tools');
        if (tools === undefined || typeof tools.register !== 'function')
            return;
        const tool = createTelegramFileTool(() => activeRuntime);
        owner.effect(() => {
            const dispose = tools.register(tool);
            return () => {
                if (typeof dispose === 'function')
                    dispose();
            };
        }, 'telegram file-share tool');
    };
    if (typeof ctx.inject === 'function')
        ctx.inject(['tools'], registerTool);
    else
        registerTool(ctx);
    const wireMeshRuntime = (runtime) => {
        wireMeshRuntimeContext(ctx, (value) => {
            activeRuntime = value;
        }, runtime);
    };
    if (explicitMesh) {
        if (resolved.kind === 'inert') {
            logger.info(`telegram bridge is inert: ${resolved.reason}`);
            return;
        }
        const resolvedConfig = resolved.config;
        const meshConfig = resolveMeshConfig(config.mesh, resolvedConfig.instanceId);
        if (meshConfig.kind === 'invalid') {
            logger.warn(`telegram mesh is inert: ${meshConfig.reason}`);
            return;
        }
        let tls;
        try {
            tls = loadMeshTls(meshConfig.config);
        }
        catch (error) {
            logger.warn(`telegram mesh is inert: cannot read TLS files (${errorMessageOf(error)})`);
            return;
        }
        const stateDir = meshConfig.config.stateDir ?? join(dshHome, 'telegram-mesh');
        const agentPresets = ctx.get('agentPresets');
        const runtime = new MeshRuntime({
            nodeId: resolvedConfig.instanceId,
            label: meshConfig.config.label ?? resolvedConfig.instanceId,
            ownerId: resolvedConfig.ownerId,
            chatId: resolvedConfig.chatId,
            token: resolvedConfig.token,
            mesh: meshConfig.config,
            stateDir,
            tls,
            controller,
            sessions,
            sessionTitle,
            sessionQuery: sessionQuery,
            workspaceRegistry: workspaceRegistry,
            agentPresets,
            services: mediaServices,
            pollTimeoutSec: resolvedConfig.pollTimeoutSec,
            questionTtlMs: resolvedConfig.questionTtlMs,
            approvalWaitMs: resolvedConfig.approvalWaitMs,
            failoverTimeoutMs: meshConfig.config.failoverTimeoutMs ?? resolvedConfig.failoverTimeoutMs,
            logger: logger,
        });
        wireMeshRuntime(runtime);
        ctx.effect(() => {
            void runtime.start().catch((error) => {
                logger.warn(`telegram mesh failed to start: ${errorMessageOf(error)}`);
            });
            return () => {
                void runtime.stop().catch((error) => {
                    logger.warn(`telegram mesh failed to stop cleanly: ${errorMessageOf(error)}`);
                });
            };
        }, 'telegram mesh lifecycle');
        return;
    }
    // Automatic mesh: a configured profile node is a member; an enabled but
    // unconfigured node joins after the owner selects it in Telegram.
    const stateDir = join(dshHome, 'telegram-mesh');
    const statePath = autoClusterStatePath(dshHome);
    const meshPort = envPort('DSH_TELEGRAM_MESH_PORT', AUTO_DEFAULT_PORTS.mesh);
    const discoveryPort = envPort('DSH_TELEGRAM_MESH_DISCOVERY_PORT', AUTO_DEFAULT_PORTS.discovery);
    let joinedMember;
    ctx.effect(() => {
        return () => {
            void joinedMember?.stop();
        };
    }, 'telegram auto mesh joined lifecycle');
    const startMember = (nodeId, label, credentials) => {
        const member = new AutoMeshMember({
            nodeId,
            label,
            token: credentials.token,
            ownerId: credentials.ownerId,
            chatId: credentials.chatId,
            meshPort: credentials.meshPort,
            discoveryPort,
            psk: deriveMeshPsk(credentials.token),
            stateDir,
            persistedConfig: readPersistedClusterConfig(stateDir, nodeId),
            ...(credentials.seed === undefined ? {} : { seed: credentials.seed }),
            ...(credentials.failoverTimeoutMs === undefined
                ? {}
                : { timing: { failoverTimeoutMs: credentials.failoverTimeoutMs } }),
            deps: meshDeps,
        });
        wireMeshRuntime(member.runtime);
        return member;
    };
    if (resolved.kind === 'active') {
        const resolvedConfig = resolved.config;
        const label = hostname() || resolvedConfig.instanceId;
        const member = startMember(resolvedConfig.instanceId, label, {
            token: resolvedConfig.token,
            ownerId: resolvedConfig.ownerId,
            chatId: resolvedConfig.chatId,
            meshPort,
            failoverTimeoutMs: resolvedConfig.failoverTimeoutMs,
        });
        ctx.effect(() => {
            void member.start().catch((error) => {
                logger.warn(`telegram mesh failed to start: ${errorMessageOf(error)}`);
            });
            return () => {
                void member.stop().catch((error) => {
                    logger.warn(`telegram mesh failed to stop cleanly: ${errorMessageOf(error)}`);
                });
            };
        }, 'telegram auto mesh lifecycle');
        return;
    }
    const autoState = tryLoadAutoClusterState(statePath, logger);
    if (autoState !== null) {
        const member = startMember(autoState.nodeId, autoState.label, {
            token: autoState.token,
            ownerId: autoState.ownerId,
            chatId: autoState.chatId,
            meshPort: autoState.meshPort,
            seed: autoState.seed,
        });
        joinedMember = member;
        ctx.effect(() => {
            void member.start().catch((error) => {
                logger.warn(`telegram mesh failed to start: ${errorMessageOf(error)}`);
            });
            return () => {
                void member.stop().catch((error) => {
                    logger.warn(`telegram mesh failed to stop cleanly: ${errorMessageOf(error)}`);
                });
            };
        }, 'telegram auto mesh enrolled lifecycle');
        return;
    }
    const nodeId = defaultNodeId();
    const label = hostname() || nodeId;
    const joinAgent = new AutoJoinAgent({
        nodeId,
        label,
        statePath,
        meshPort,
        discoveryPort,
        joinPort: envPort('DSH_TELEGRAM_MESH_JOIN_PORT', AUTO_DEFAULT_PORTS.join),
        onEnroll: async (state) => {
            const member = startMember(state.nodeId, state.label, {
                token: state.token,
                ownerId: state.ownerId,
                chatId: state.chatId,
                meshPort: state.meshPort,
                seed: state.seed,
            });
            joinedMember = member;
            await member.start();
        },
        logger: logger,
    });
    ctx.effect(() => {
        void joinAgent.start().catch((error) => {
            logger.warn(`telegram mesh join agent failed to start: ${errorMessageOf(error)}`);
        });
        return () => {
            void joinAgent.stop().catch((error) => {
                logger.warn(`telegram mesh join agent failed to stop cleanly: ${errorMessageOf(error)}`);
            });
        };
    }, 'telegram auto mesh join lifecycle');
    return;
}
/** Keep the schema-owning fiber active while the runtime follows saved settings. */
export function apply(ctx, rawConfig = {}) {
    const logger = ctx.logger('dsh-studio-telegram');
    const runtime = ctx.plugin({
        name: 'telegram-runtime',
        apply: (child, config) => applyRuntime(child, config),
    }, unwrapConfig(rawConfig));
    let updates = Promise.resolve();
    const report = (message, error) => {
        logger.warn(`${message}: ${errorMessageOf(error)}`);
    };
    void Promise.resolve(runtime).catch((error) => {
        report('telegram runtime failed to start', error);
    });
    ctx.on('loader/volatile-update', () => {
        updates = updates
            .then(async () => {
            await runtime;
            await runtime.update(unwrapConfig(rawConfig));
        })
            .catch((error) => {
            report('telegram runtime failed to apply settings', error);
        });
    });
}
function envPort(name, fallback) {
    const raw = process.env[name];
    if (raw === undefined || raw.trim() === '')
        return fallback;
    const value = Number(raw);
    return Number.isSafeInteger(value) && value >= 1 && value <= 65535 ? value : fallback;
}
