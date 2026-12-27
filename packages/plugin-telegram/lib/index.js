/**
 * Telegram bridge plugin entry: inert without a token, owner id, and group id;
 * otherwise it wires the Host surfaces, the durable state, the outbound queue,
 * the Telegram client, and starts outbound long polling.
 */
import { homedir, hostname } from 'node:os';
import { join } from 'node:path';
import { ApprovalBroker } from './approvals.js';
import { Bridge } from './bridge.js';
import { defaultStatePath, resolveConfig, unwrapConfig, } from './config.js';
import { cutoffOf, HistorySource } from './history.js';
import { isAbsentSessionError, Journal } from './journal.js';
import { autoClusterStatePath, defaultNodeId, deriveMeshPsk, readPersistedClusterConfig, } from './mesh/auto-cluster.js';
import { AUTO_DEFAULT_PORTS, AutoJoinAgent, AutoMeshMember, tryLoadAutoClusterState, } from './mesh/auto-runtime.js';
import { MeshRuntime } from './mesh/runtime.js';
import { loadMeshTls, resolveMeshConfig } from './mesh/settings.js';
import { Outbox } from './outbox.js';
import { QuestionBroker } from './questions.js';
import { SessionObserver } from './session-observer.js';
import { StateStore } from './state.js';
import { errorMessageOf, isRootSession, questionContinuedInLog, questionSettledInLog, questionStateFrom, } from './surfaces.js';
import { TelegramClient } from './telegram-client.js';
import { TopicCreationFailedError, TopicExcludedError, TopicManager } from './topics.js';
/** Cordis plugin name, equal to the package name. */
export const name = '@dsh-studio/plugin-telegram';
/** Host services the bridge composes on; the row stays disabled until configured. */
export const inject = [
    'sessions',
    'agents',
    'sessionController',
    'userQuestions',
    'approval',
    'sessionTitle',
    'typertGateway',
    'workspaceRegistry',
    'sessionQuery',
];
/** Register one Host event without importing the DSH event catalogs into this package. */
function listen(ctx, name, listener, options) {
    const host = ctx;
    host.on(name, listener, options);
}
/** Build the durable late-answer bridge used by the question broker. */
export function createAnswerLate(deps) {
    /**
     * Read the durable user-questions projection for one exact call. The exact
     * service projection wins; a cold session is read from its stored log through
     * `session-query.readSession` (never the cached list row), and only positive
     * continued evidence lets a late answer resume the session.
     */
    const readQuestionState = async (sessionId, callId) => {
        let projection = deps.userQuestions.pending?.(sessionId, callId);
        let cachedAt;
        if (projection !== undefined) {
            projection = { ...projection, callId };
        }
        else {
            // The optional per-call lookup can be absent after a restart; the controller
            // list projection is affirmative continuation evidence too.
            try {
                const listed = await deps.controller.list({});
                const row = listed.items.find((item) => item.sessionId === sessionId);
                projection = row?.projections?.values?.userQuestions;
                cachedAt = row?.updatedAt;
            }
            catch {
                projection = undefined;
            }
        }
        // A cache miss falls back to the exact call as recorded in the session log;
        // a stale cached "closed" must not outlive a newer stored event.
        const derive = (events) => {
            const state = questionStateFrom(projection, events, callId);
            if (state === 'unknown') {
                return questionContinuedInLog(events, callId) ? 'continued' : 'indeterminate';
            }
            if (state === 'closed' &&
                cachedAt !== undefined &&
                !questionSettledInLog(events, callId) &&
                events.some((event) => event.time > cachedAt)) {
                return 'indeterminate';
            }
            return state;
        };
        const live = deps.sessions.get(sessionId);
        if (live !== undefined)
            return derive(live.snapshotEvents());
        const query = deps.sessionQuery;
        if (query !== undefined) {
            try {
                const snapshot = await query.readSession(sessionId);
                return derive(snapshot.events);
            }
            catch (error) {
                // A definitively missing stored session is terminal; a read failure is not.
                return isMissingStoredSession(error) ? 'closed' : 'indeterminate';
            }
        }
        return derive([]);
    };
    return async (sessionId, callId, answer) => {
        // Positive evidence from the durable projection before an agent is resolved:
        // a closed or concurrently settled call must not wake the session; an
        // unreadable lookup is retryable instead of closing.
        const before = await readQuestionState(sessionId, callId);
        if (before === 'closed')
            return 'closed';
        // Only a continued call can accept a late answer; a foreground open call or an
        // unreadable projection must never be closed by this path.
        if (before !== 'continued')
            return 'error';
        let found;
        try {
            found = await deps.controller.resolveAgent(sessionId);
        }
        catch {
            return 'error';
        }
        if (!('agent' in found)) {
            // Recoverable attachment/writer errors stay retryable; only a confirmed
            // missing session closes the call.
            return isAbsentSessionError(found.error) ? 'closed' : 'error';
        }
        const after = await readQuestionState(sessionId, callId);
        if (after === 'closed')
            return 'closed';
        if (after !== 'continued')
            return 'error';
        try {
            return deps.userQuestions.answer(found.agent, callId, answer) ? 'answered' : 'closed';
        }
        catch {
            return 'error';
        }
    };
}
/** Wire the bridge into one Harness host. */
export { Config } from './config.js';
function applyRuntime(ctx, config) {
    const logger = ctx.logger('dsh-studio-telegram');
    const explicitMesh = config.mesh !== undefined && config.mesh !== false;
    const localBridge = config.mesh === false;
    const normalizedConfig = config.instanceId === undefined && !explicitMesh && !localBridge
        ? { ...config, instanceId: defaultNodeId() }
        : config;
    const resolved = resolveConfig(normalizedConfig);
    if (config.enabled === false ||
        (resolved.kind === 'inert' && resolved.reason === 'disabled by configuration')) {
        logger.info('telegram bridge is inert: disabled by configuration');
        return;
    }
    const sessions = ctx.get('sessions');
    const agents = ctx.get('agents');
    const controller = ctx.get('sessionController');
    const userQuestions = ctx.get('userQuestions');
    const sessionTitle = ctx.get('sessionTitle');
    const typertGateway = ctx.get('typertGateway');
    const workspaceRegistry = ctx.get('workspaceRegistry');
    const sessionQuery = ctx.get('sessionQuery');
    if (sessions === undefined ||
        controller === undefined ||
        userQuestions === undefined ||
        sessionTitle === undefined) {
        logger.warn('telegram bridge: required Host services are unavailable; the bridge is inert');
        return;
    }
    const dshHome = process.env.DSH_HOME ?? join(homedir(), '.dsh');
    const meshDeps = {
        controller,
        sessions,
        sessionTitle,
        sessionQuery: sessionQuery,
        workspaceRegistry: workspaceRegistry,
        agentPresets: ctx.get('agentPresets'),
        logger: logger,
    };
    const wireMeshRuntime = (runtime) => {
        const connector = runtime.connector;
        listen(ctx, 'session/event', (session, event) => connector.observeEvent(session, event));
        listen(ctx, 'session/created', (session) => connector.sessionStarted(session));
        listen(ctx, 'workspace/session-archived', ({ sessionId }) => connector.sessionArchived(sessionId));
        listen(ctx, 'user-questions/request', (request, next) => connector.onQuestion(request, next), { prepend: true });
        listen(ctx, 'approval/request', (request, next) => connector.onApproval(request, next), { prepend: true });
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
            pollTimeoutSec: resolvedConfig.pollTimeoutSec,
            questionTtlMs: resolvedConfig.questionTtlMs,
            approvalWaitMs: resolvedConfig.approvalWaitMs,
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
    if (!localBridge) {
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
    if (resolved.kind !== 'active') {
        logger.info(`telegram bridge is inert: ${resolved.reason}`);
        return;
    }
    const resolvedConfig = resolved.config;
    const state = new StateStore(defaultStatePath());
    const titleFor = (sessionId) => {
        const session = sessions.get(sessionId);
        return session === undefined ? undefined : sessionTitle.get(session)?.title;
    };
    const history = new HistorySource({
        sessions,
        sessionQuery,
        warn: (message) => logger.warn(message),
    });
    const client = new TelegramClient({ token: resolvedConfig.token });
    let bridge;
    let topicsRef;
    let observerRef;
    // A binding serves only its own group and instance; a copied or stale file
    // must never queue a send into the configured group under another instance.
    const boundToConfigured = () => state.state.boundChatId === resolvedConfig.chatId &&
        state.state.instanceId === resolvedConfig.instanceId;
    const outbox = new Outbox({
        client,
        chatId: resolvedConfig.chatId,
        minIntervalMs: 3000,
        onForbidden: () => bridge?.onForbidden(),
        onWarning: (message) => logger.warn(message),
        isEnabled: () => state.isDeliveryEnabled() && boundToConfigured(),
        deliveryEpoch: () => state.deliveryEpoch(),
        onThreadMissing: async (threadId) => {
            const record = topicsRef?.records().find((item) => item.threadId === threadId);
            if (record === undefined || topicsRef === undefined)
                return undefined;
            const replacement = await topicsRef.replaceMissingThread(record.sessionId);
            return replacement?.threadId ?? undefined;
        },
    });
    // Any 429, including one a caller swallows, pauses the shared queue.
    client.onRateLimited = (retryAfterMs) => outbox.deferGroup(retryAfterMs);
    const topics = new TopicManager({
        state,
        client,
        outbox,
        chatId: () => state.state.boundChatId,
        titleFor,
        warn: (message) => logger.warn(message),
        canAct: () => state.isDeliveryEnabled() && boundToConfigured(),
        isRoot: (sessionId) => {
            const session = sessions.get(sessionId);
            return session === undefined ? undefined : isRootSession(session);
        },
        isArchived: (sessionId) => workspaceRegistry?.archivedSessionIds.includes(sessionId) === true,
        onActive: (sessionId) => observerRef?.flushCompletion(sessionId),
        onForbidden: () => bridge?.onForbidden(),
        maxChars: resolvedConfig.maxTextChars,
    });
    topicsRef = topics;
    const observer = new SessionObserver({
        topics,
        outbox,
        state,
        maxTextChars: resolvedConfig.maxTextChars,
        titleFor,
        warn: (message) => logger.warn(message),
        suspension: () => state.deliveryEpoch(),
        history,
    });
    observerRef = observer;
    const eligible = () => state.isDeliveryEnabled() && boundToConfigured();
    const ensureTopic = async (sessionId) => {
        let topic;
        // A question or approval can create the first topic mid-turn; record the
        // live journal position so the topic never looks like a pre-change one with
        // no cutoff, which would permanently disable its history import.
        const live = sessions.get(sessionId);
        const cutoff = live === undefined ? undefined : cutoffOf(live.snapshotEvents());
        try {
            topic = await topics.ensure(sessionId, titleFor(sessionId), undefined, cutoff);
        }
        catch {
            // A storage failure while creating an eligible topic is an outage, not an
            // excluded destination.
            throw new TopicCreationFailedError(`topic creation failed for ${sessionId}`);
        }
        if (topic !== undefined)
            return topic;
        // An excluded session (child or archived) has no Telegram destination; an
        // eligible root whose creation failed or was refused (403/429/unknown) is an
        // outage and must stay under the caller's deadline/liveness handling.
        const session = sessions.get(sessionId);
        const excluded = (session !== undefined && !isRootSession(session)) ||
            topics.isArchived(sessionId) ||
            workspaceRegistry?.archivedSessionIds.includes(sessionId) === true;
        if (excluded) {
            // The brokers pass the downstream answer through unchanged for this class.
            throw new TopicExcludedError(`the session ${sessionId} has no Telegram destination`);
        }
        throw new TopicCreationFailedError(`topic creation failed for ${sessionId}`);
    };
    const activeThread = (sessionId) => topics.currentThreadId(sessionId);
    const answerLate = createAnswerLate({
        controller,
        sessions,
        userQuestions,
        sessionQuery,
    });
    const questions = new QuestionBroker({
        state,
        client,
        outbox,
        chatId: () => state.state.boundChatId,
        isEligible: eligible,
        hasLiveClient: () => typertGateway?.hasLiveClient() ?? false,
        ensureTopic,
        activeThread,
        answerLate,
        questionTtlMs: resolvedConfig.questionTtlMs,
        maxTextChars: resolvedConfig.maxTextChars,
        logger: logger,
    });
    const approvals = new ApprovalBroker({
        state,
        client,
        outbox,
        chatId: () => state.state.boundChatId,
        isEligible: eligible,
        hasLiveClient: () => typertGateway?.hasLiveClient() ?? false,
        ensureTopic,
        activeThread,
        approvalWaitMs: resolvedConfig.approvalWaitMs,
        maxTextChars: resolvedConfig.maxTextChars,
        logger: logger,
    });
    const journal = new Journal({
        controller,
        sessions,
        sessionExists: async (sessionId) => {
            if (sessions.get(sessionId) !== undefined)
                return true;
            const listed = await controller.list({});
            return listed.items.some((item) => item.sessionId === sessionId);
        },
        isArchived: (sessionId) => topics.record(sessionId)?.archived === true ||
            workspaceRegistry?.archivedSessionIds.includes(sessionId) === true,
        warn: (message) => logger.warn(message),
    });
    bridge = new Bridge({
        config: {
            ownerId: resolvedConfig.ownerId,
            chatId: resolvedConfig.chatId,
            instanceId: resolvedConfig.instanceId,
            pollTimeoutSec: resolvedConfig.pollTimeoutSec,
            maxTextChars: resolvedConfig.maxTextChars,
        },
        state,
        client,
        outbox,
        topics,
        observer,
        questions,
        approvals,
        journal,
        controller,
        sessions,
        agents,
        sessionTitle,
        typertGateway,
        workspaceRegistry,
        sessionQuery,
        history,
        logger: logger,
    });
    listen(ctx, 'session/event', (session, event) => observer.observe(session, event));
    listen(ctx, 'session/created', (session) => {
        void bridge?.sessionStarted(session).catch((error) => {
            logger.warn(`telegram start notice failed: ${errorMessageOf(error)}`);
        });
    });
    listen(ctx, 'agent/error', (payload) => observer.observeAgentError(payload.agent, payload.turn, payload.error));
    listen(ctx, 'workspace/session-archived', ({ sessionId }) => observer.archive(sessionId));
    listen(ctx, 'user-questions/request', (request, next) => questions.onRequest(request, next), { prepend: true });
    listen(ctx, 'approval/request', (request, next) => approvals.onRequest(request, next), { prepend: true });
    ctx.effect(() => {
        void bridge?.start();
        return () => {
            bridge?.stop();
        };
    }, 'telegram bridge lifecycle');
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
/** The session-query service reports a missing stored session with this code. */
function isMissingStoredSession(error) {
    if (typeof error !== 'object' || error === null)
        return false;
    const code = error.code;
    if (code === 'SESSION_QUERY_SESSION_NOT_FOUND')
        return true;
    const message = error.message;
    return typeof message === 'string' && message.includes('SESSION_QUERY_SESSION_NOT_FOUND');
}
function envPort(name, fallback) {
    const raw = process.env[name];
    if (raw === undefined || raw.trim() === '')
        return fallback;
    const value = Number(raw);
    return Number.isSafeInteger(value) && value >= 1 && value <= 65535 ? value : fallback;
}
