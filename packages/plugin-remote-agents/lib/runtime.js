/**
 * Remote-agents Host composition root.
 *
 * One `RemoteAgentsCluster` owns the single Raft node, whose extended reducer
 * carries both the cluster trust/membership slice and the orchestration board
 * and lead binding. The lead service, worker supervisor and model-facing
 * orchestration tools share that combined state and the resulting lease.
 */
import { homedir } from 'node:os';
import { join } from 'node:path';
import { ClusterError, RemoteAgentsCluster, } from './cluster.js';
import { applyLeadReplicatedCommand, initialLeadReplicatedState, RemoteAgentsLeadService, } from './lead.js';
import { createOrchestrationTools, } from './tools.js';
const DEFAULT_MAX_CONCURRENT_RUNS = 4;
const DEFAULT_TIME_BUDGET_MS = 15 * 60_000;
const DEFAULT_COST_BUDGET = 1_000_000;
const ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function optionalString(value, key) {
    if (value === undefined)
        return undefined;
    if (typeof value !== 'string' || value.trim() === '') {
        throw new Error(`remote-agents ${key} must be a non-empty string`);
    }
    return value;
}
function optionalId(value, key) {
    const result = optionalString(value, key);
    if (result !== undefined && !ID_PATTERN.test(result)) {
        throw new Error(`remote-agents ${key} is invalid`);
    }
    return result;
}
function positiveNumber(value, key, fallback) {
    if (value === undefined)
        return fallback;
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
        throw new Error(`remote-agents ${key} must be a positive number`);
    }
    return value;
}
function nonNegativeNumber(value, key, fallback) {
    if (value === undefined)
        return fallback;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
        throw new Error(`remote-agents ${key} must be a non-negative number`);
    }
    return value;
}
function booleanValue(value, key, fallback) {
    if (value === undefined)
        return fallback;
    if (typeof value !== 'boolean') {
        throw new Error(`remote-agents ${key} must be a boolean`);
    }
    return value;
}
function stringArray(value, key) {
    if (value === undefined)
        return [];
    if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || item === '')) {
        throw new Error(`remote-agents ${key} must be an array of non-empty strings`);
    }
    return [...value];
}
function parseWorkspaces(value) {
    if (value === undefined)
        return [];
    if (!Array.isArray(value))
        throw new Error('remote-agents workspaces must be an array');
    return value.map((item, index) => {
        if (!isRecord(item))
            throw new Error(`remote-agents workspaces[${index}] is invalid`);
        const id = optionalId(item.id, `workspaces[${index}].id`);
        const path = optionalString(item.path, `workspaces[${index}].path`);
        if (id === undefined || path === undefined) {
            throw new Error(`remote-agents workspaces[${index}] needs id and path`);
        }
        const title = optionalString(item.title, `workspaces[${index}].title`);
        return { id, path, ...(title === undefined ? {} : { title }) };
    });
}
function parseResourceSlots(value) {
    if (value === undefined)
        return undefined;
    if (!Array.isArray(value))
        throw new Error('remote-agents resourceSlots must be an array');
    return value.map((item, index) => {
        if (!isRecord(item))
            throw new Error(`remote-agents resourceSlots[${index}] is invalid`);
        const id = optionalId(item.id, `resourceSlots[${index}].id`);
        if (id === undefined)
            throw new Error(`remote-agents resourceSlots[${index}].id is required`);
        const capacity = item.capacity === undefined
            ? undefined
            : positiveNumber(item.capacity, `resourceSlots[${index}].capacity`, 1);
        const available = item.available === undefined
            ? undefined
            : nonNegativeNumber(item.available, `resourceSlots[${index}].available`, 0);
        const labels = item.labels === undefined
            ? undefined
            : stringArray(item.labels, `resourceSlots[${index}].labels`);
        return {
            id,
            ...(capacity === undefined ? {} : { capacity: Math.max(1, Math.floor(capacity)) }),
            ...(available === undefined ? {} : { available: Math.floor(available) }),
            ...(labels === undefined ? {} : { labels }),
        };
    });
}
/** Resolve the rendered Host row config, rejecting invalid values instead of falling back. */
export function resolveRemoteAgentsConfig(raw = {}) {
    if (raw === undefined)
        raw = {};
    if (!isRecord(raw))
        throw new Error('the remote-agents config must be an object');
    const stateDir = optionalString(raw.stateDir, 'stateDir') ??
        join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'remote-agents');
    const role = raw.role ?? 'voter';
    if (role !== 'voter' && role !== 'worker' && role !== 'both') {
        throw new Error('remote-agents role must be voter, worker or both');
    }
    const rpId = optionalString(raw.rpId, 'rpId');
    const origin = optionalString(raw.origin, 'origin');
    const nodeId = optionalId(raw.nodeId, 'nodeId');
    const label = optionalString(raw.label, 'label');
    const clusterId = optionalId(raw.clusterId, 'clusterId');
    const resourceSlots = parseResourceSlots(raw.resourceSlots);
    const maxTimeBudgetMs = raw.maxTimeBudgetMs === undefined
        ? undefined
        : positiveNumber(raw.maxTimeBudgetMs, 'maxTimeBudgetMs', 0);
    const maxCostBudget = raw.maxCostBudget === undefined
        ? undefined
        : positiveNumber(raw.maxCostBudget, 'maxCostBudget', 0);
    return {
        stateDir,
        ...(rpId === undefined ? {} : { rpId }),
        ...(origin === undefined ? {} : { origin }),
        hasOwnerUi: booleanValue(raw.hasOwnerUi, 'hasOwnerUi', true),
        role,
        ...(nodeId === undefined ? {} : { nodeId }),
        ...(label === undefined ? {} : { label }),
        ...(clusterId === undefined ? {} : { clusterId }),
        ...(raw.invitationTtlMs === undefined
            ? {}
            : { invitationTtlMs: positiveNumber(raw.invitationTtlMs, 'invitationTtlMs', 0) }),
        allowedWorkspaceRoots: stringArray(raw.allowedWorkspaceRoots, 'allowedWorkspaceRoots'),
        workspaces: parseWorkspaces(raw.workspaces),
        maxConcurrentRuns: Math.floor(positiveNumber(raw.maxConcurrentRuns, 'maxConcurrentRuns', DEFAULT_MAX_CONCURRENT_RUNS)),
        defaultTimeBudgetMs: positiveNumber(raw.defaultTimeBudgetMs, 'defaultTimeBudgetMs', DEFAULT_TIME_BUDGET_MS),
        defaultCostBudget: positiveNumber(raw.defaultCostBudget, 'defaultCostBudget', DEFAULT_COST_BUDGET),
        ...(maxTimeBudgetMs === undefined ? {} : { maxTimeBudgetMs }),
        ...(maxCostBudget === undefined ? {} : { maxCostBudget }),
        ...(resourceSlots === undefined ? {} : { resourceSlots }),
        labels: stringArray(raw.labels, 'labels'),
    };
}
function stoppedStatus(nodeId) {
    return {
        id: nodeId ?? 'unconfigured',
        role: 'follower',
        term: 0,
        leaderId: null,
        voters: [],
        workers: [],
        activeLeader: false,
        lease: null,
        stopped: true,
    };
}
/**
 * One composed remote-agents Host runtime. Tests and the Cordis entry build the
 * same runtime; the Cordis entry supplies the profile/Session dependencies.
 */
export class RemoteAgentsHostRuntime {
    cluster;
    workers;
    options;
    replication;
    leadCached;
    leadKey;
    workerSupervisor;
    workerKey;
    workerFailureKey;
    toolsRuntime;
    toolsDisposer;
    constructor(options) {
        this.options = options;
        const runtime = this;
        const stateMachine = {
            initialState: (clusterId) => initialLeadReplicatedState(clusterId),
            apply: (state, entry, config, verifier) => applyLeadReplicatedCommand(state, entry, config, verifier),
        };
        const replication = {
            status: () => {
                const host = this.cluster.replicationHost;
                if (host === undefined)
                    return stoppedStatus(this.cluster.status().nodeId);
                const status = host.status();
                return {
                    id: status.id,
                    role: status.role,
                    term: status.term,
                    leaderId: status.leaderId,
                    voters: [...status.voters],
                    workers: [...status.workers],
                    activeLeader: status.activeLeader,
                    lease: status.lease,
                    stopped: status.stopped,
                };
            },
            get state() {
                const host = runtime.cluster.replicationHost;
                return host === undefined
                    ? initialLeadReplicatedState(options.clusterId ?? 'unconfigured')
                    : host.state;
            },
            propose: (command) => {
                const host = this.cluster.replicationHost;
                if (host === undefined) {
                    return Promise.reject(new ClusterError('leader-unavailable', 'cluster service is not running'));
                }
                return host.propose(command);
            },
        };
        this.replication = replication;
        this.cluster = new RemoteAgentsCluster({
            stateDir: options.stateDir,
            verifier: options.verifier,
            ...(options.registrationVerifier === undefined
                ? {}
                : { registrationVerifier: options.registrationVerifier }),
            rpId: options.rpId,
            origin: options.origin,
            hasOwnerUi: options.hasOwnerUi,
            ...(options.role === undefined ? {} : { role: options.role }),
            ...(options.nodeId === undefined ? {} : { nodeId: options.nodeId }),
            ...(options.label === undefined ? {} : { label: options.label }),
            ...(options.clusterId === undefined ? {} : { clusterId: options.clusterId }),
            ...(options.now === undefined ? {} : { now: options.now }),
            ...(options.wallClock === undefined ? {} : { wallClock: options.wallClock }),
            ...(options.invitationTtlMs === undefined
                ? {}
                : { invitationTtlMs: options.invitationTtlMs }),
            ...(options.runtime === undefined ? {} : { runtime: options.runtime }),
            raft: { ...(options.raft ?? {}), stateMachine },
        });
        this.workers = options.workers ?? {
            list: () => {
                const worker = this.ensureWorker();
                return worker === undefined ? [] : [this.placementInfo(worker)];
            },
            get: (nodeId) => {
                const worker = this.ensureWorker();
                if (worker === undefined || worker.nodeId !== nodeId)
                    return undefined;
                return this.workerProxy(worker);
            },
        };
    }
    async start() {
        return await this.cluster.start();
    }
    async stop() {
        this.disposeTools();
        await this.cluster.stop();
        this.leadCached = undefined;
        this.leadKey = undefined;
        this.workerSupervisor = undefined;
        this.workerKey = undefined;
        this.workerFailureKey = undefined;
    }
    /** Lead-session authority for the currently configured cluster; refuses while unconfigured. */
    get lead() {
        const status = this.cluster.status();
        if (!status.configured || status.clusterId === undefined || status.nodeId === undefined) {
            this.leadCached = undefined;
            this.leadKey = undefined;
            throw new ClusterError('unconfigured', 'remote agents cluster is not configured');
        }
        const key = `${status.clusterId}\u0000${status.nodeId}`;
        if (this.leadCached === undefined || this.leadKey !== key) {
            this.leadCached = new RemoteAgentsLeadService({
                replication: this.replication,
                nodeId: status.nodeId,
                clusterId: status.clusterId,
                rpId: this.options.rpId,
                origin: this.options.origin,
                hasOwnerUi: this.options.hasOwnerUi,
                verifier: this.options.verifier,
                ...(this.options.wallClock === undefined ? {} : { wallClock: this.options.wallClock }),
                ...(this.options.now === undefined ? {} : { now: this.options.now }),
                ...(this.options.leadSessionHost === undefined
                    ? {}
                    : { sessionHost: this.options.leadSessionHost }),
                ...(this.options.isTrustedNode === undefined
                    ? {}
                    : { isTrustedNode: this.options.isTrustedNode }),
                ...(this.options.isRevokedNode === undefined
                    ? {}
                    : { isRevokedNode: this.options.isRevokedNode }),
            });
            this.leadKey = key;
        }
        return this.leadCached;
    }
    leaseStatus() {
        return this.lead.leaseStatus();
    }
    resolveLeadCaller(input) {
        return this.lead.resolveLeadCaller(input);
    }
    assertLeadAuthority(caller) {
        return this.lead.assertLeadAuthority(caller);
    }
    boardState() {
        return this.lead.boardState();
    }
    applyBoardCommand(caller, command) {
        return this.lead.applyBoardCommand(caller, command);
    }
    /** Register the model-facing orchestration tools; repeated calls return the active disposer. */
    registerTools(registry) {
        if (this.toolsDisposer !== undefined)
            return this.toolsDisposer;
        const tools = createOrchestrationTools({ lead: this, workers: this.workers });
        const dispose = tools.register(registry);
        let disposed = false;
        const disposer = () => {
            if (disposed)
                return;
            disposed = true;
            dispose();
            if (this.toolsDisposer === disposer)
                this.toolsDisposer = undefined;
            if (this.toolsRuntime === tools)
                this.toolsRuntime = undefined;
        };
        this.toolsRuntime = tools;
        this.toolsDisposer = disposer;
        return disposer;
    }
    disposeTools() {
        const dispose = this.toolsDisposer;
        this.toolsDisposer = undefined;
        this.toolsRuntime = undefined;
        if (dispose !== undefined) {
            try {
                dispose();
            }
            catch {
                // Tool teardown continues so the runtime still stops.
            }
        }
    }
    ensureWorker() {
        const status = this.cluster.status();
        if (!status.configured || status.clusterId === undefined || status.nodeId === undefined) {
            return undefined;
        }
        const role = status.role ?? this.options.role ?? 'voter';
        if (role !== 'worker' && role !== 'both')
            return undefined;
        const key = `${status.clusterId}\u0000${status.nodeId}`;
        if (this.workerKey === key && this.workerSupervisor !== undefined) {
            return this.workerSupervisor;
        }
        if (this.workerFailureKey === key)
            return undefined;
        const factory = this.options.workerFactory;
        if (factory === undefined)
            return undefined;
        try {
            const worker = factory({
                nodeId: status.nodeId,
                clusterId: status.clusterId,
                stateDir: this.options.stateDir,
                role,
            });
            if (worker === undefined) {
                this.workerFailureKey = key;
                return undefined;
            }
            if (worker.nodeId !== status.nodeId) {
                throw new Error('worker supervisor node id does not match the cluster identity');
            }
            this.workerSupervisor = worker;
            this.workerKey = key;
            return worker;
        }
        catch (error) {
            this.workerFailureKey = key;
            this.options.logger?.warn(`remote-agents worker supervisor could not start: ${error instanceof Error ? error.message : String(error)}`);
            return undefined;
        }
    }
    placementInfo(worker) {
        const status = worker.status();
        const info = this.options.localWorkerInfo;
        return {
            nodeId: worker.nodeId,
            online: status.online,
            revoked: status.revoked,
            ...(info?.os === undefined ? {} : { os: info.os }),
            ...(info?.labels === undefined ? {} : { labels: [...info.labels] }),
            ...(info?.workspaces === undefined ? {} : { workspaces: [...info.workspaces] }),
            ...(info?.presets === undefined ? {} : { presets: [...info.presets] }),
            ...(info?.resources === undefined
                ? {}
                : {
                    resources: info.resources.map((resource) => ({
                        id: resource.id,
                        ...(resource.capacity === undefined ? {} : { capacity: resource.capacity }),
                        ...(resource.available === undefined ? {} : { available: resource.available }),
                        ...(resource.labels === undefined ? {} : { labels: [...resource.labels] }),
                    })),
                }),
            maxConcurrentRuns: status.maxConcurrentRuns,
            activeRuns: status.activeRuns,
            availableRuns: status.availableRuns,
            saturated: status.saturated,
            queueBackpressured: status.queue.backpressured,
        };
    }
    workerProxy(worker) {
        return {
            admit: (request) => worker.admit(request),
            followUp: (request) => worker.followUp(request),
            cancel: (request) => worker.cancel(request),
            reconcile: (request) => worker.reconcile(request),
            status: () => worker.status(),
            pendingEvents: () => worker.pendingEvents(),
            acknowledgeEvent: (eventId) => worker.acknowledgeEvent(eventId),
        };
    }
}
/** Build the composed Host runtime. The caller owns `start()` and `stop()`. */
export function createRemoteAgentsHost(options) {
    return new RemoteAgentsHostRuntime(options);
}
