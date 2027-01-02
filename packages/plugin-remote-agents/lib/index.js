/**
 * Remote-agents Host entry.
 *
 * The bundle row ships disabled. Once enabled, `apply` starts the cluster
 * service (enabled/unconfigured until local setup enables the cluster, or
 * configured when saved setup exists), wires the shared lead/board authority
 * and worker supervisor, and registers the model-facing orchestration tools
 * with the Host tool registry. Owner-device proof verification is served by the
 * plugin's fixed localhost WebAuthn owner page and its deterministic verifier.
 */
import { join } from 'node:path';
import { InteractionAuthority, NodeAdapter, NodeEventQueue, } from '@dsh-studio/mesh-core';
import { registerRemoteAgentsRoutes } from './api.js';
import { installAutomationPlacement } from './automation-placement.js';
import { LOCAL_OWNER_UI } from './cluster.js';
import { installCodexEffortPolicy } from './codex-effort.js';
import { GitWorkspaceCheckout } from './git-workspace.js';
import { OwnerApprovalBroker } from './owner-approval-broker.js';
import { OwnerVerificationService } from './owner-verification.js';
import { createDshSecretStore } from './plugin-secrets.js';
import { createRemoteAgentsHost, resolveRemoteAgentsConfig, } from './runtime.js';
import { createLeadSessionHost } from './session-host.js';
import { WorkerSupervisor } from './worker.js';
export const name = '@dsh-studio/plugin-remote-agents';
export const inject = [];
const WORKER_QUEUE_OPTIONS = {
    maxEntries: 1024,
    maxBytes: 4 * 1024 * 1024,
    reserveBytesPerEvent: 8192,
};
function usageNumber(value) {
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}
/** Real DSH session usage meter: sums recorded assistant usage into budget units. */
export function createSessionUsageCostMeter(services, costPerToken = 1) {
    return async (info) => {
        let events = [];
        const live = services.sessions?.get(info.sessionId);
        if (live !== undefined) {
            events = live.snapshotEvents();
        }
        else if (services.sessionQuery !== undefined) {
            try {
                events = (await services.sessionQuery.readSession(info.sessionId)).events;
            }
            catch {
                events = [];
            }
        }
        let tokens = 0;
        for (const event of events) {
            if (event.type !== 'assistant/message')
                continue;
            if (typeof event.data !== 'object' || event.data === null)
                continue;
            const data = event.data;
            if (typeof data.usage !== 'object' || data.usage === null)
                continue;
            const usage = data.usage;
            const recorded = usageNumber(usage.totalTokens);
            const sum = recorded > 0
                ? recorded
                : usageNumber(usage.inputTokens) +
                    usageNumber(usage.outputTokens) +
                    usageNumber(usage.cacheReadTokens) +
                    usageNumber(usage.cacheWriteTokens);
            tokens += sum;
        }
        return tokens * costPerToken;
    };
}
function messageOf(error) {
    return error instanceof Error ? error.message : String(error);
}
/**
 * Resolve DSH services on access: plugin apply can run before these services
 * become active, while workers and reads happen after the cluster starts.
 */
function workerServices(ctx) {
    return {
        get controller() {
            return ctx.get('sessionController');
        },
        get sessions() {
            return ctx.get('sessions');
        },
        get sessionTitle() {
            return ctx.get('sessionTitle');
        },
        get sessionQuery() {
            return ctx.get('sessionQuery');
        },
        get workspaceRegistry() {
            return ctx.get('workspaceRegistry');
        },
        get sessionProjections() {
            return ctx.get('sessionProjections');
        },
        get agentPresets() {
            return ctx.get('agentPresets');
        },
        get llm() {
            return ctx.get('llm');
        },
        get sessionCommands() {
            return ctx.get('commands');
        },
        get fileUploads() {
            return ctx.get('fileUploads');
        },
    };
}
function makeWorkerFactory(config, ownerVerification, services) {
    return (context) => {
        const workerDir = join(context.stateDir, 'worker', context.nodeId);
        const allowedWorkspaceRoots = config.allowedWorkspaceRoots.length > 0
            ? [...config.allowedWorkspaceRoots]
            : config.workspaces.map((workspace) => workspace.path);
        const workspaces = config.workspaces.map((workspace) => ({
            id: workspace.id,
            title: workspace.title ?? workspace.id,
            path: workspace.path,
        }));
        const adapter = new NodeAdapter({
            nodeId: context.nodeId,
            label: config.label ?? context.nodeId,
            statePath: join(workerDir, 'adapter.json'),
            ...(services.controller === undefined ? {} : { controller: services.controller }),
            ...(services.sessions === undefined ? {} : { sessions: services.sessions }),
            ...(services.sessionTitle === undefined ? {} : { sessionTitle: services.sessionTitle }),
            ...(services.sessionQuery === undefined ? {} : { sessionQuery: services.sessionQuery }),
            ...(services.workspaceRegistry === undefined
                ? {}
                : { workspaceRegistry: services.workspaceRegistry }),
            ...(services.agentPresets === undefined ? {} : { agentPresets: services.agentPresets }),
            workspaces,
            allowedWorkspaceRoots,
            capacity: {
                maxConcurrentRuns: config.maxConcurrentRuns,
                ...(config.resourceSlots === undefined ? {} : { resourceSlots: config.resourceSlots }),
            },
        });
        const events = new NodeEventQueue({
            statePath: join(workerDir, 'events.json'),
            ...WORKER_QUEUE_OPTIONS,
        });
        const interactions = new InteractionAuthority({
            nodeId: context.nodeId,
            statePath: join(workerDir, 'interactions.json'),
            ownerConfig: {
                clusterId: context.clusterId,
                rpId: config.rpId,
                origin: config.origin,
            },
            ownerVerifier: ownerVerification,
        });
        const costMeter = services.sessions === undefined && services.sessionQuery === undefined
            ? undefined
            : createSessionUsageCostMeter({
                ...(services.sessions === undefined ? {} : { sessions: services.sessions }),
                ...(services.sessionQuery === undefined
                    ? {}
                    : { sessionQuery: services.sessionQuery }),
            }, config.costPerToken);
        return new WorkerSupervisor({
            nodeId: context.nodeId,
            statePath: join(workerDir, 'supervisor.json'),
            adapter,
            events,
            interactions,
            workspaceGit: new GitWorkspaceCheckout(),
            ownerTrustProvider: context.ownerTrustProvider,
            budgetSweepIntervalMs: config.budgetSweepIntervalMs,
            ...(costMeter === undefined ? {} : { costMeter }),
            workspaces,
            allowedWorkspaceRoots,
            ...(config.resourceSlots === undefined ? {} : { resourceSlots: config.resourceSlots }),
            maxConcurrentRuns: config.maxConcurrentRuns,
            defaultTimeBudgetMs: config.defaultTimeBudgetMs,
            defaultCostBudget: config.defaultCostBudget,
            ...(config.maxTimeBudgetMs === undefined ? {} : { maxTimeBudgetMs: config.maxTimeBudgetMs }),
            ...(config.maxCostBudget === undefined ? {} : { maxCostBudget: config.maxCostBudget }),
        });
    };
}
/** Wire one Harness Host: cluster, lead authority, worker supervisor and orchestration tools. */
export async function apply(rawCtx, rawConfig) {
    const ctx = rawCtx;
    const logger = ctx.logger?.('dsh-studio-remote-agents') ?? {};
    let config;
    try {
        config = resolveRemoteAgentsConfig(rawConfig);
    }
    catch (error) {
        logger.warn?.(`remote agents config is invalid: ${messageOf(error)}`);
        return;
    }
    const ownerVerification = new OwnerVerificationService({
        origin: config.origin,
        rpId: config.rpId,
        hasOwnerUi: config.hasOwnerUi,
    });
    const sessionSurfaces = {
        get sessions() {
            return ctx.get('sessions');
        },
        get controller() {
            return ctx.get('sessionController');
        },
        get sessionQuery() {
            return ctx.get('sessionQuery');
        },
    };
    const services = workerServices(ctx);
    const allowedWorkspaceRoots = config.allowedWorkspaceRoots.length > 0
        ? [...config.allowedWorkspaceRoots]
        : config.workspaces.map((workspace) => workspace.path);
    const disposeCodexEffort = installCodexEffortPolicy({
        workspaceRoots: allowedWorkspaceRoots,
        intervalMs: 1000,
        log: (message) => logger.warn?.(message),
    });
    ctx.effect?.(() => disposeCodexEffort, 'remote agents Codex effort policy');
    const workerFactory = makeWorkerFactory(config, ownerVerification, services);
    const runtime = createRemoteAgentsHost({
        stateDir: config.stateDir,
        rpId: config.rpId,
        origin: config.origin,
        profileId: config.profileId,
        instanceId: config.instanceId,
        readModelAccess: {
            allowedWorkspaceRoots,
            allowedWorkspaceIds: config.workspaces.map((workspace) => workspace.id),
        },
        secretStore: createDshSecretStore(() => ctx.get('credentials')),
        verifier: ownerVerification,
        registrationVerifier: {
            verify: (registration, config) => ownerVerification.verifyRegistration(registration, config),
        },
        hasOwnerUi: config.hasOwnerUi,
        role: config.role,
        ...(config.nodeId === undefined ? {} : { nodeId: config.nodeId }),
        ...(config.label === undefined ? {} : { label: config.label }),
        ...(config.clusterId === undefined ? {} : { clusterId: config.clusterId }),
        ...(config.invitationTtlMs === undefined ? {} : { invitationTtlMs: config.invitationTtlMs }),
        ...(config.network === undefined ? {} : { network: config.network }),
        ...(config.discovery === undefined ? {} : { discovery: config.discovery }),
        ...(config.voters === undefined ? {} : { voters: config.voters }),
        ...(config.workers === undefined ? {} : { initialWorkers: config.workers }),
        ownerTrustStalenessMs: config.ownerTrustStalenessMs,
        peerCheckIntervalMs: config.peerCheckIntervalMs,
        leadSessionHost: createLeadSessionHost(sessionSurfaces),
        readModelServices: services,
        sessionUiServices: {
            get sessions() {
                return ctx.get('sessions');
            },
            get agents() {
                return ctx.get('agents');
            },
            get sessionController() {
                return ctx.get('sessionController');
            },
            get forgePanel() {
                return ctx.get('forgePanel');
            },
            get worktreeUi() {
                return ctx.get('worktreeUi');
            },
        },
        workerFactory,
        rootSessionServices: {
            get sessionToolsHost() {
                return ctx.get('sessionToolsHost');
            },
            get sessionSpawnAuthority() {
                return ctx.get('sessionSpawnAuthority');
            },
        },
        localWorkerInfo: {
            os: process.platform,
            labels: [...config.labels],
            workspaces: config.workspaces.map((workspace) => workspace.id),
            ...(config.resourceSlots === undefined
                ? {}
                : {
                    resources: config.resourceSlots.map((resource) => ({
                        id: resource.id,
                        ...(resource.capacity === undefined ? {} : { capacity: resource.capacity }),
                        ...(resource.available === undefined ? {} : { available: resource.available }),
                        ...(resource.labels === undefined ? {} : { labels: [...resource.labels] }),
                    })),
                }),
        },
        logger: {
            warn: (message) => logger.warn?.(message),
        },
    });
    if (config.hasOwnerUi) {
        const ownerStatus = await ownerVerification.start();
        if (ownerStatus.state === 'unavailable') {
            logger.warn?.(`remote agents owner verification is unavailable: ${ownerStatus.error?.message ?? 'owner page could not start'}`);
        }
    }
    try {
        await runtime.start();
    }
    catch (error) {
        logger.warn?.(`remote agents failed to start: ${messageOf(error)}`);
        await ownerVerification.stop().catch(() => undefined);
        return;
    }
    const ownerApprovals = new OwnerApprovalBroker({
        verification: ownerVerification,
        owners: () => {
            const status = runtime.cluster.adminStatus(LOCAL_OWNER_UI);
            return {
                ...(status.clusterId === undefined ? {} : { clusterId: status.clusterId }),
                owners: status.owners,
            };
        },
        statePath: join(config.stateDir, 'owner-approvals.json'),
    });
    runtime.plugins.setOwnerProofRevocationChecker((proofId) => ownerApprovals.isProofRevoked(proofId));
    runtime.plugins.setSettingsProofLifecycle({
        begin: (proof) => ownerApprovals.beginSettingsProof(proof),
        finish: (proof, committed) => ownerApprovals.finishSettingsProof(proof, committed),
    });
    ctx.provide?.('remoteAgentsCluster', runtime.plugins);
    if (runtime.secrets !== undefined) {
        ctx.provide?.('remoteAgentsSecrets', runtime.secrets);
    }
    ctx.provide?.('remoteAgentsOwnerApprovals', ownerApprovals);
    try {
        installAutomationPlacement(ctx, {
            stateDir: config.stateDir,
            isActiveLeader: () => runtime.leaseStatus().active === true,
            getLeadershipSnapshot: () => runtime.leadershipSnapshot(),
            warn: (message) => logger.warn?.(message),
        });
    }
    catch (error) {
        logger.warn?.(`automation placement is unavailable: ${messageOf(error)}`);
    }
    ctx.provide?.('remoteRootSessionTransport', runtime.remoteRootSessionTransport);
    const offApproval = typeof ctx.on === 'function'
        ? ctx.on('approval/request', ((event, next) => runtime.interactions.handleApproval(event, next)))
        : undefined;
    const offQuestions = typeof ctx.on === 'function'
        ? ctx.on('user-questions/request', ((event, next) => runtime.interactions.handleQuestion(event, next)))
        : undefined;
    ctx.effect?.(() => () => {
        offApproval?.();
        offQuestions?.();
        void runtime.stop().catch((error) => {
            logger.warn?.(`remote agents failed to stop: ${messageOf(error)}`);
        });
        void ownerVerification.stop().catch((error) => {
            logger.warn?.(`remote agents owner verification failed to stop: ${messageOf(error)}`);
        });
    }, 'remote agents lifecycle');
    const registerToolsOn = (owner) => {
        const tools = owner.get('tools');
        if (tools === undefined || typeof tools.register !== 'function')
            return;
        owner.effect?.(() => runtime.registerTools(tools), 'remote agents orchestration tools');
    };
    if (typeof ctx.inject === 'function')
        ctx.inject(['tools'], registerToolsOn);
    else
        registerToolsOn(ctx);
    registerRemoteAgentsRoutes(ctx, runtime, ownerVerification);
}
