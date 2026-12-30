/**
 * Generic Raft core shared by DSH cluster plugins on a trusted LAN.
 *
 * Safety and timing contract:
 * - Quorum is a strict majority. A 2-node cluster never fails over while one
 *   node is down (quorum 2), a 3-node cluster does (quorum 2), and a single-node
 *   cluster elects itself immediately (handoff is skipped). Voter changes use
 *   catch-up through a learning follower and joint consensus for both additions
 *   and removals. Worker membership is replicated beside voters and never
 *   changes the voter set or quorum; worker-only nodes cannot campaign or lead.
 * - `electionTimeoutMs` is the minimum randomized election timeout (the actual
 *   delay is in [electionTimeoutMs, 2 * electionTimeoutMs)). It must be at least
 *   `leaseDurationMs`, so no follower can start a new election before the old
 *   leader's lease has expired.
 * - A leader is active only after it has won a quorum, waited `handoffDelayMs`
 *   since winning the election, and contacted a quorum in its current term within
 *   `leaseDurationMs`. Quorum contact is its own self-ack plus RequestVote grants
 *   at election time and AppendEntries responses carrying the leader's current
 *   term. The lease expires at `lastQuorumContactAt + leaseDurationMs`, measured
 *   on the injected monotonic clock; wall-clock changes never extend it.
 * - A leader that loses quorum loses authority after at most `leaseDurationMs`
 *   without needing to hear from a new leader. External callers (the Telegram
 *   gate) must call `assertActiveLeader()` before and after external I/O, and
 *   compare the returned lease `epoch`/`term`. `epoch` is strictly increasing on
 *   each activation of this node, so a check after I/O fences a lease that was
 *   lost and reacquired while the I/O was in flight.
 * - Choose `handoffDelayMs` >= the longest bounded I/O an old leader may have in
 *   flight (for example the Telegram long-poll timeout). For overlap freedom
 *   under arbitrary RPC delay/reordering it must also cover the old lease plus
 *   a stale in-flight AppendEntries response: `handoffDelayMs >= leaseDurationMs
 *   + rpcTimeoutMs`. Defaults satisfy that relation: heartbeat 250 ms, election
 *   minimum 2000 ms, lease 1500 ms, handoff 3000 ms, RPC timeout 1000 ms. A
 *   Telegram long poll (typically 30 s) needs `handoffDelayMs` at least that
 *   bound if the poll is not aborted on lease loss; set it to the larger of the
 *   two bounds. The handoff delay runs from winning the election; until it ends
 *   `assertActiveLeader()` throws `handoff`. If in-flight I/O can exceed
 *   `handoffDelayMs`, abort it when the lease check fails or raise the delay.
 * - Safety assumes monotonic clocks with bounded drift between nodes (NTP-slewed
 *   clocks and a safety margin in `handoffDelayMs`); `Date.now()` must not be
 *   injected as the clock.
 *
 * Determinism and storage:
 * - Every node, including the leader, runs the same reducer `onApply` over the
 *   committed log in index order. No Telegram or network side effects belong in
 *   the reducer. The core never calls the network from the state machine.
 * - `initialState()` starts from the empty applied state on every boot and the
 *   committed log is replayed through `onApply`; the callback must therefore be
 *   deterministic and replay-safe. A leader appends a no-op entry when elected,
 *   which lets it commit and apply entries from earlier terms once that no-op is
 *   committed by a majority in its own term.
 * - `currentTerm`, `votedFor`, the log and `commitIndex` are saved before they
 *   are used to grant a vote, accept entries or acknowledge a proposal.
 * - Snapshots carry the complete opaque reducer state and current configuration
 *   (including worker roles); compaction drops applied entries while retaining
 *   the tail after the snapshot.
 * - Membership config entries may carry a plugin authorization context. The
 *   leader runs `membershipPolicy.authorizeIngress(command, state, wallClock())`
 *   before admitting the entry; every applying node runs
 *   `authorizeApply(command, state)` with no wall-clock input. When the entry
 *   carries authorization, the reducer also receives it through `onApply` so it
 *   can consume proof ids atomically with the roster change.
 */
import { performance } from 'node:perf_hooks';
import { isRecord } from './guards.js';
import { cloneMembershipChange, isMembershipChange, membershipRoleOf, workersOf, } from './membership.js';
import { assertSnapshotSafe } from './snapshot.js';
export * from './membership.js';
export class RaftError extends Error {
    code;
    name = 'RaftError';
    constructor(code, message, options) {
        super(message, options);
        this.code = code;
    }
}
/** Production clock: monotonic time and unref'd timers so Raft never pins a process. */
export const systemRaftClock = {
    now: () => performance.now(),
    setTimeout: (callback, delayMs) => {
        const handle = setTimeout(callback, Math.max(0, delayMs));
        handle.unref();
        return handle;
    },
    clearTimeout: (handle) => clearTimeout(handle),
};
export const RAFT_STATE_FORMAT = 'dsh-mesh-raft-state';
export const RAFT_STATE_VERSION = 2;
export const DEFAULT_SNAPSHOT_THRESHOLD_ENTRIES = 256;
const DEFAULT_HEARTBEAT_INTERVAL_MS = 250;
const DEFAULT_ELECTION_TIMEOUT_MS = 2000;
const DEFAULT_LEASE_DURATION_MS = 1500;
const DEFAULT_HANDOFF_DELAY_MS = 3000;
const DEFAULT_RPC_TIMEOUT_MS = 1000;
const DEFAULT_MAX_ENTRIES_PER_APPEND = 128;
const DEFAULT_MEMBERSHIP_TIMEOUT_MS = 15_000;
function isInteger(value, minimum = 0) {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum;
}
function isPositiveNumber(value) {
    return typeof value === 'number' && Number.isFinite(value) && value > 0;
}
function cloneClusterConfig(config) {
    return {
        voters: [...config.voters],
        workers: [...workersOf(config)],
        ...(config.jointWith === undefined ? {} : { jointWith: [...config.jointWith] }),
        endpoints: Object.fromEntries(Object.entries(config.endpoints).map(([id, endpoint]) => [
            id,
            { host: endpoint.host, port: endpoint.port },
        ])),
    };
}
export function validateRaftClusterConfig(value) {
    if (!isRecord(value)) {
        throw new RaftError('invalid-state', 'Raft cluster configuration must be an object');
    }
    const voters = value.voters;
    const workers = value.workers;
    const jointWith = value.jointWith;
    const endpoints = value.endpoints;
    if (!Array.isArray(voters) || voters.length === 0) {
        throw new RaftError('invalid-state', 'Raft cluster configuration needs voters');
    }
    if (voters.some((voter) => typeof voter !== 'string' || voter.length === 0)) {
        throw new RaftError('invalid-state', 'Raft cluster voter ids must be non-empty strings');
    }
    if (new Set(voters).size !== voters.length) {
        throw new RaftError('invalid-state', 'Raft cluster voters must be unique');
    }
    if (workers !== undefined) {
        if (!Array.isArray(workers)) {
            throw new RaftError('invalid-state', 'Raft cluster workers must be an array');
        }
        if (workers.some((worker) => typeof worker !== 'string' || worker.length === 0)) {
            throw new RaftError('invalid-state', 'Raft cluster worker ids must be non-empty strings');
        }
        if (new Set(workers).size !== workers.length) {
            throw new RaftError('invalid-state', 'Raft cluster workers must be unique');
        }
    }
    if (jointWith !== undefined) {
        if (!Array.isArray(jointWith) || jointWith.length === 0) {
            throw new RaftError('invalid-state', 'Raft joint voters must be a non-empty array');
        }
        if (jointWith.some((voter) => typeof voter !== 'string' || voter.length === 0)) {
            throw new RaftError('invalid-state', 'Raft joint voter ids must be non-empty strings');
        }
        if (new Set(jointWith).size !== jointWith.length) {
            throw new RaftError('invalid-state', 'Raft joint voters must be unique');
        }
    }
    if (!isRecord(endpoints)) {
        throw new RaftError('invalid-state', 'Raft cluster endpoints must be an object');
    }
    const parsedEndpoints = {};
    for (const [id, raw] of Object.entries(endpoints)) {
        if (typeof id !== 'string' || id.length === 0 || !isRecord(raw)) {
            throw new RaftError('invalid-state', 'Raft cluster endpoint is invalid');
        }
        const host = raw.host;
        const port = raw.port;
        if (typeof host !== 'string' || host.length === 0) {
            throw new RaftError('invalid-state', `Raft cluster endpoint ${id} host is invalid`);
        }
        if (!isInteger(port, 1) || port > 65535) {
            throw new RaftError('invalid-state', `Raft cluster endpoint ${id} port is invalid`);
        }
        parsedEndpoints[id] = { host, port };
    }
    return {
        voters: [...voters],
        workers: workers === undefined ? [] : [...workers],
        ...(jointWith === undefined ? {} : { jointWith: [...jointWith] }),
        endpoints: parsedEndpoints,
    };
}
function validateMembershipChange(value) {
    if (!isMembershipChange(value)) {
        throw new RaftError('invalid-state', 'Raft membership change is invalid');
    }
    return cloneMembershipChange(value);
}
function validatePeerEndpoint(value, label) {
    if (!isRecord(value) || typeof value.host !== 'string' || value.host.length === 0) {
        throw new RaftError('invalid-config', `Raft ${label} endpoint host is required`);
    }
    if (!isInteger(value.port, 1) || value.port > 65535) {
        throw new RaftError('invalid-config', `Raft ${label} endpoint port is invalid`);
    }
    return { host: value.host, port: value.port };
}
function parseMembershipOptions(value) {
    if (value === undefined)
        return { timeoutMs: DEFAULT_MEMBERSHIP_TIMEOUT_MS };
    if (typeof value === 'number') {
        if (!isPositiveNumber(value)) {
            throw new RaftError('invalid-config', 'Raft membership timeout must be positive');
        }
        return { timeoutMs: value };
    }
    if (!isRecord(value)) {
        throw new RaftError('invalid-config', 'Raft membership options are invalid');
    }
    const timeoutMs = value.timeoutMs ?? DEFAULT_MEMBERSHIP_TIMEOUT_MS;
    if (!isPositiveNumber(timeoutMs)) {
        throw new RaftError('invalid-config', 'Raft membership timeout must be positive');
    }
    return value.authorization === undefined
        ? { timeoutMs }
        : { timeoutMs, authorization: value.authorization };
}
function buildMembershipChange(kind, nodeId, endpoint, authorization) {
    return {
        kind,
        nodeId,
        ...(endpoint === undefined ? {} : { endpoint: { host: endpoint.host, port: endpoint.port } }),
        ...(authorization === undefined ? {} : { authorization }),
    };
}
function configWithoutJointOf(config) {
    return {
        voters: [...config.voters],
        workers: [...workersOf(config)],
        endpoints: Object.fromEntries(Object.entries(config.endpoints).map(([id, endpoint]) => [
            id,
            { host: endpoint.host, port: endpoint.port },
        ])),
    };
}
function clusterConfigsEqual(left, right) {
    if (left.voters.length !== right.voters.length)
        return false;
    if (left.voters.some((voter, index) => right.voters[index] !== voter))
        return false;
    const leftWorkers = workersOf(left);
    const rightWorkers = workersOf(right);
    if (leftWorkers.length !== rightWorkers.length)
        return false;
    if (leftWorkers.some((worker, index) => rightWorkers[index] !== worker))
        return false;
    const leftJoint = left.jointWith ?? [];
    const rightJoint = right.jointWith ?? [];
    if (leftJoint.length !== rightJoint.length)
        return false;
    if (leftJoint.some((voter, index) => rightJoint[index] !== voter))
        return false;
    const leftKeys = Object.keys(left.endpoints);
    const rightKeys = Object.keys(right.endpoints);
    if (leftKeys.length !== rightKeys.length)
        return false;
    return leftKeys.every((id) => {
        const a = left.endpoints[id];
        const b = right.endpoints[id];
        return a !== undefined && b !== undefined && a.host === b.host && a.port === b.port;
    });
}
function expectedMembershipConfig(base, change) {
    if (base.jointWith !== undefined) {
        throw new RaftError('invalid-state', 'Raft membership change requires a non-joint base configuration');
    }
    const expected = cloneClusterConfig(base);
    switch (change.kind) {
        case 'worker.add': {
            if (!workersOf(expected).includes(change.nodeId)) {
                expected.workers = [...workersOf(expected), change.nodeId];
            }
            if (change.endpoint !== undefined) {
                expected.endpoints[change.nodeId] = {
                    host: change.endpoint.host,
                    port: change.endpoint.port,
                };
            }
            return expected;
        }
        case 'worker.remove': {
            if (!workersOf(expected).includes(change.nodeId)) {
                throw new RaftError('invalid-state', 'Raft worker removal names an unknown worker');
            }
            expected.workers = workersOf(expected).filter((worker) => worker !== change.nodeId);
            return expected;
        }
        case 'voter.add': {
            if (change.endpoint === undefined) {
                throw new RaftError('invalid-state', 'Raft voter addition requires an endpoint');
            }
            expected.endpoints[change.nodeId] = {
                host: change.endpoint.host,
                port: change.endpoint.port,
            };
            if (!expected.voters.includes(change.nodeId)) {
                expected.voters = [...expected.voters, change.nodeId];
                expected.jointWith = [...base.voters];
            }
            return expected;
        }
        case 'voter.remove': {
            if (!base.voters.includes(change.nodeId)) {
                throw new RaftError('invalid-state', 'Raft voter removal names an unknown voter');
            }
            expected.voters = base.voters.filter((voter) => voter !== change.nodeId);
            expected.jointWith = [...base.voters];
            return expected;
        }
    }
}
function assertConfigTransition(base, entry, allowLearnerBootstrap, requireMembershipContext) {
    if (entry.config === undefined)
        return;
    if (allowLearnerBootstrap)
        return;
    if (entry.membership !== undefined) {
        const expected = expectedMembershipConfig(base, entry.membership);
        if (!clusterConfigsEqual(expected, entry.config)) {
            throw new RaftError('invalid-state', 'Raft membership configuration does not match its authorization context');
        }
        return;
    }
    if (base.jointWith !== undefined &&
        clusterConfigsEqual(configWithoutJointOf(base), entry.config)) {
        return;
    }
    if (!requireMembershipContext)
        return;
    throw new RaftError('invalid-state', 'Raft configuration change lacks a matching membership authorization context');
}
function cloneEntry(entry) {
    if (entry.config !== undefined) {
        return {
            index: entry.index,
            term: entry.term,
            config: cloneClusterConfig(entry.config),
            ...(entry.membership === undefined
                ? {}
                : { membership: cloneMembershipChange(entry.membership) }),
        };
    }
    return entry.noop === true
        ? { index: entry.index, term: entry.term, command: entry.command, noop: true }
        : { index: entry.index, term: entry.term, command: entry.command };
}
function validateEntry(value, expectedIndex) {
    if (!isRecord(value))
        throw new RaftError('invalid-state', 'Raft log entry must be an object');
    const { index, term, command } = value;
    if (!isInteger(index, 1) || !isInteger(term, 1)) {
        throw new RaftError('invalid-state', 'Raft log entry index and term must be positive integers');
    }
    if (expectedIndex !== undefined && index !== expectedIndex) {
        throw new RaftError('invalid-state', `Raft log entry index ${index} does not match expected ${expectedIndex}`);
    }
    if (value.noop !== undefined && value.noop !== true) {
        throw new RaftError('invalid-state', 'Raft log entry noop flag must be true when present');
    }
    if (value.config !== undefined) {
        if (value.noop === true) {
            throw new RaftError('invalid-state', 'Raft log entry cannot be both noop and a config change');
        }
        const config = validateRaftClusterConfig(value.config);
        if (value.membership !== undefined) {
            return { index, term, config, membership: validateMembershipChange(value.membership) };
        }
        return { index, term, config };
    }
    if (value.membership !== undefined) {
        throw new RaftError('invalid-state', 'Raft membership change requires a configuration entry');
    }
    return value.noop === true ? { index, term, command, noop: true } : { index, term, command };
}
function validateVoteRequest(value) {
    if (!isRecord(value))
        throw new RaftError('invalid-rpc', 'RequestVote body must be an object');
    const { term, candidateId, lastLogIndex, lastLogTerm } = value;
    if (!isInteger(term) || typeof candidateId !== 'string' || candidateId.length === 0) {
        throw new RaftError('invalid-rpc', 'RequestVote term and candidateId are invalid');
    }
    if (!isInteger(lastLogIndex) || !isInteger(lastLogTerm) || lastLogTerm > term) {
        throw new RaftError('invalid-rpc', 'RequestVote log position is invalid');
    }
    return { term, candidateId, lastLogIndex, lastLogTerm };
}
function validateAppendEntriesRequest(value) {
    if (!isRecord(value))
        throw new RaftError('invalid-rpc', 'AppendEntries body must be an object');
    const { term, leaderId, prevLogIndex, prevLogTerm, entries, leaderCommit } = value;
    if (!isInteger(term) || typeof leaderId !== 'string' || leaderId.length === 0) {
        throw new RaftError('invalid-rpc', 'AppendEntries term and leaderId are invalid');
    }
    if (!isInteger(prevLogIndex) || !isInteger(prevLogTerm) || !isInteger(leaderCommit)) {
        throw new RaftError('invalid-rpc', 'AppendEntries positions are invalid');
    }
    if (prevLogIndex === 0 && prevLogTerm !== 0) {
        throw new RaftError('invalid-rpc', 'AppendEntries prevLogTerm must be zero when prevLogIndex is zero');
    }
    if (!Array.isArray(entries))
        throw new RaftError('invalid-rpc', 'AppendEntries entries must be an array');
    let snapshot;
    if (value.snapshot !== undefined) {
        const raw = value.snapshot;
        if (!isRecord(raw)) {
            throw new RaftError('invalid-rpc', 'AppendEntries snapshot must be an object');
        }
        if (!isInteger(raw.index, 1) || !isInteger(raw.term, 1) || !('state' in raw)) {
            throw new RaftError('invalid-rpc', 'AppendEntries snapshot is invalid');
        }
        if (raw.index !== prevLogIndex || raw.term !== prevLogTerm) {
            throw new RaftError('invalid-rpc', 'AppendEntries snapshot must match the previous log position');
        }
        snapshot = {
            index: raw.index,
            term: raw.term,
            config: validateRaftClusterConfig(raw.config),
            state: raw.state,
        };
    }
    const parsed = [];
    for (const [position, raw] of entries.entries()) {
        let entry;
        try {
            entry = validateEntry(raw, prevLogIndex + 1 + position);
        }
        catch (error) {
            throw new RaftError('invalid-rpc', error instanceof Error ? error.message : 'Invalid AppendEntries log entry');
        }
        if (entry.term > term)
            throw new RaftError('invalid-rpc', 'AppendEntries entry term exceeds leader term');
        parsed.push(entry);
    }
    return {
        term,
        leaderId,
        prevLogIndex,
        prevLogTerm,
        entries: parsed,
        leaderCommit,
        ...(snapshot === undefined ? {} : { snapshot }),
        ...(value.leaderActive === undefined ? {} : { leaderActive: value.leaderActive === true }),
        ...(value.leaderEpoch === undefined || !isInteger(value.leaderEpoch) || value.leaderEpoch < 0
            ? {}
            : { leaderEpoch: value.leaderEpoch }),
    };
}
function isVoteResponse(value) {
    return isRecord(value) && isInteger(value.term) && typeof value.voteGranted === 'boolean';
}
function isAppendEntriesResponse(value) {
    if (!isRecord(value) || !isInteger(value.term) || typeof value.success !== 'boolean')
        return false;
    if (value.conflictIndex !== undefined && !isInteger(value.conflictIndex, 1))
        return false;
    if (value.matchIndex !== undefined && !isInteger(value.matchIndex))
        return false;
    return true;
}
export class RaftNode {
    id;
    transport;
    storage;
    initialState;
    onApply;
    clock;
    random;
    heartbeatIntervalMs;
    electionTimeoutMs;
    leaseDurationMs;
    handoffDelayMs;
    rpcTimeoutMs;
    maxEntriesPerAppend;
    snapshotThreshold;
    onError;
    onConfigChange;
    membershipPolicy;
    wallClock;
    initialConfig;
    initialLearner;
    retiring = new Set();
    clusterConfig;
    appliedConfigValue;
    learnerValue;
    membershipBusy = false;
    learners = new Set();
    matchWaiters = new Map();
    roleValue = 'follower';
    currentTerm = 0;
    votedForValue = null;
    log = [];
    /** Highest log index known to be durable; leaders never replicate or count beyond this. */
    durableLastIndex = 0;
    snapshotValue = null;
    commitIndexValue = 0;
    lastAppliedValue = 0;
    leaderIdValue = null;
    stateValue;
    started = false;
    stopped = false;
    startPromise;
    stopPromise;
    fatalError;
    persistChain = Promise.resolve();
    applyingTask;
    electionTimer;
    heartbeatTimer;
    leaseTimer;
    electionToken = 0;
    electionVotes = new Set();
    electedAt = 0;
    handoffUntilValue = 0;
    active = false;
    leaseEpoch = 0;
    activeSince = 0;
    peerState = new Map();
    contacts = new Map();
    lastActiveLeaderContact;
    pending = new Map();
    rpcCancels = new Set();
    constructor(options) {
        const { id, voters, workers = [], initialEndpoints, learner = false, transport, storage, initialState, onApply, clock = systemRaftClock, random = Math.random, heartbeatIntervalMs = DEFAULT_HEARTBEAT_INTERVAL_MS, electionTimeoutMs = DEFAULT_ELECTION_TIMEOUT_MS, leaseDurationMs = DEFAULT_LEASE_DURATION_MS, handoffDelayMs = DEFAULT_HANDOFF_DELAY_MS, rpcTimeoutMs = DEFAULT_RPC_TIMEOUT_MS, maxEntriesPerAppend = DEFAULT_MAX_ENTRIES_PER_APPEND, snapshotThreshold = DEFAULT_SNAPSHOT_THRESHOLD_ENTRIES, onError, onConfigChange, membershipPolicy, wallClock = () => Date.now(), } = options;
        if (typeof id !== 'string' || id.length === 0)
            throw new RaftError('invalid-config', 'Raft node id is required');
        if (!Array.isArray(voters) || voters.length === 0) {
            throw new RaftError('invalid-config', 'Raft voters must contain at least one node');
        }
        if (new Set(voters).size !== voters.length)
            throw new RaftError('invalid-config', 'Raft voters must be unique');
        if (voters.some((voter) => typeof voter !== 'string' || voter.length === 0)) {
            throw new RaftError('invalid-config', 'Raft voter ids must be non-empty strings');
        }
        if (!Array.isArray(workers)) {
            throw new RaftError('invalid-config', 'Raft workers must be an array');
        }
        if (new Set(workers).size !== workers.length)
            throw new RaftError('invalid-config', 'Raft workers must be unique');
        if (workers.some((worker) => typeof worker !== 'string' || worker.length === 0)) {
            throw new RaftError('invalid-config', 'Raft worker ids must be non-empty strings');
        }
        if (!voters.includes(id) && !workers.includes(id) && learner !== true) {
            throw new RaftError('invalid-config', 'Raft node id must be a configured voter or worker');
        }
        if (typeof wallClock !== 'function') {
            throw new RaftError('invalid-config', 'Raft wallClock must be a function');
        }
        if (membershipPolicy !== undefined &&
            (typeof membershipPolicy.authorizeIngress !== 'function' ||
                typeof membershipPolicy.authorizeApply !== 'function')) {
            throw new RaftError('invalid-config', 'Raft membershipPolicy is invalid');
        }
        if (!isPositiveNumber(heartbeatIntervalMs) || !isPositiveNumber(electionTimeoutMs)) {
            throw new RaftError('invalid-config', 'Raft heartbeat and election timeouts must be positive numbers');
        }
        if (!isPositiveNumber(leaseDurationMs)) {
            throw new RaftError('invalid-config', 'Raft lease duration must be a positive number');
        }
        if (electionTimeoutMs < leaseDurationMs) {
            throw new RaftError('invalid-config', 'Raft electionTimeoutMs must be at least leaseDurationMs');
        }
        if (!(typeof handoffDelayMs === 'number' &&
            Number.isFinite(handoffDelayMs) &&
            handoffDelayMs >= 0)) {
            throw new RaftError('invalid-config', 'Raft handoffDelayMs must be a non-negative number');
        }
        if (!isPositiveNumber(rpcTimeoutMs))
            throw new RaftError('invalid-config', 'Raft rpcTimeoutMs must be positive');
        if (!isInteger(maxEntriesPerAppend, 1)) {
            throw new RaftError('invalid-config', 'Raft maxEntriesPerAppend must be a positive integer');
        }
        if (!isInteger(snapshotThreshold, 1)) {
            throw new RaftError('invalid-config', 'Raft snapshotThreshold must be a positive integer');
        }
        if (typeof initialState !== 'function' || typeof onApply !== 'function') {
            throw new RaftError('invalid-config', 'Raft initialState and onApply callbacks are required');
        }
        if (initialEndpoints !== undefined && !isRecord(initialEndpoints)) {
            throw new RaftError('invalid-config', 'Raft initialEndpoints must be an object');
        }
        const endpoints = {};
        for (const [peerId, raw] of Object.entries(initialEndpoints ?? {})) {
            if (!isRecord(raw)) {
                throw new RaftError('invalid-config', `Raft initial endpoint ${peerId} is invalid`);
            }
            if (typeof raw.host !== 'string' || raw.host.length === 0) {
                throw new RaftError('invalid-config', `Raft initial endpoint ${peerId} host is invalid`);
            }
            if (!isInteger(raw.port, 1) || raw.port > 65535) {
                throw new RaftError('invalid-config', `Raft initial endpoint ${peerId} port is invalid`);
            }
            endpoints[peerId] = { host: raw.host, port: raw.port };
        }
        this.id = id;
        this.initialConfig = { voters: [...voters], workers: [...workers], endpoints };
        this.clusterConfig = cloneClusterConfig(this.initialConfig);
        this.appliedConfigValue = cloneClusterConfig(this.initialConfig);
        this.initialLearner = learner === true;
        this.learnerValue = learner === true;
        this.transport = transport;
        this.storage = storage;
        this.initialState = initialState;
        this.onApply = onApply;
        this.clock = clock;
        this.random = random;
        this.heartbeatIntervalMs = heartbeatIntervalMs;
        this.electionTimeoutMs = electionTimeoutMs;
        this.leaseDurationMs = leaseDurationMs;
        this.handoffDelayMs = handoffDelayMs;
        this.rpcTimeoutMs = rpcTimeoutMs;
        this.maxEntriesPerAppend = maxEntriesPerAppend;
        this.snapshotThreshold = snapshotThreshold;
        this.onError = onError;
        this.onConfigChange = onConfigChange;
        this.membershipPolicy = membershipPolicy;
        this.wallClock = wallClock;
    }
    get voters() {
        return [...this.clusterConfig.voters];
    }
    get workers() {
        return [...workersOf(this.clusterConfig)];
    }
    get membershipRole() {
        return membershipRoleOf(this.clusterConfig, this.id);
    }
    roleOf(nodeId) {
        return membershipRoleOf(this.clusterConfig, nodeId);
    }
    committedRoleOf(nodeId) {
        return membershipRoleOf(this.appliedConfigValue, nodeId);
    }
    /**
     * Outcome of a specific membership operation correlated by node and owner
     * proof id: committed in the current configuration, still pending in the
     * uncommitted log, or absent from both (conclusively unable to commit here).
     */
    membershipOperationState(nodeId, proofId) {
        if (typeof nodeId !== 'string' ||
            nodeId === '' ||
            typeof proofId !== 'string' ||
            proofId === '') {
            return 'pending';
        }
        if (membershipRoleOf(this.appliedConfigValue, nodeId) !== undefined)
            return 'committed';
        for (const entry of this.log) {
            if (entry.membership === undefined || entry.membership.nodeId !== nodeId)
                continue;
            const authorization = entry.membership.authorization;
            if (typeof authorization !== 'object' ||
                authorization === null ||
                !('proofId' in authorization) ||
                authorization.proofId !== proofId) {
                continue;
            }
            return entry.index <= this.lastAppliedValue && entry.index <= this.commitIndexValue
                ? 'committed'
                : 'pending';
        }
        return 'absent';
    }
    get quorum() {
        return Math.floor(this.clusterConfig.voters.length / 2) + 1;
    }
    get jointWith() {
        return this.clusterConfig.jointWith === undefined
            ? undefined
            : [...this.clusterConfig.jointWith];
    }
    get clusterEndpoints() {
        return { ...this.clusterConfig.endpoints };
    }
    get role() {
        return this.roleValue;
    }
    get term() {
        return this.currentTerm;
    }
    get leaderId() {
        return this.leaderIdValue;
    }
    get commitIndex() {
        return this.commitIndexValue;
    }
    get lastApplied() {
        return this.lastAppliedValue;
    }
    get snapshotIndex() {
        return this.snapshotValue?.index ?? 0;
    }
    get lastLogIndex() {
        return this.snapshotIndex + this.log.length;
    }
    get state() {
        return this.stateValue;
    }
    get isStopped() {
        return this.stopped;
    }
    /** Fatal error that stopped this instance; undefined after a clean stop. */
    get failure() {
        return this.fatalError;
    }
    /** Loads durable state, applies committed entries, then starts election timers. */
    start() {
        if (this.stopped)
            return Promise.reject(new RaftError('stopped', `Raft node ${this.id} is stopped`));
        if (this.startPromise !== undefined)
            return this.startPromise;
        this.startPromise = this.doStart();
        return this.startPromise;
    }
    /** Cancels timers and RPCs and rejects every pending proposal deterministically. */
    stop() {
        if (this.stopPromise !== undefined)
            return this.stopPromise;
        this.stopped = true;
        this.clearElectionTimer();
        this.clearHeartbeatTimer();
        this.clearLeaseTimer();
        this.abortRpcs();
        this.active = false;
        this.roleValue = 'follower';
        this.leaderIdValue = null;
        this.retiring.clear();
        this.rejectAllPending(new RaftError('stopped', `Raft node ${this.id} stopped`));
        this.rejectMatchWaiters(new RaftError('stopped', `Raft node ${this.id} stopped`));
        this.stopPromise = (async () => {
            // Let in-flight storage writes settle before callers rename/replace
            // state files after stop(). A hung reducer is not awaited: stop() must
            // remain able to abort pending proposals.
            for (;;) {
                const pending = this.persistChain;
                await pending.catch(() => undefined);
                if (pending === this.persistChain)
                    break;
            }
        })();
        return this.stopPromise;
    }
    /**
     * Committed by a majority and applied locally. Rejects with `not-leader`,
     * `handoff`, `lease-expired`, `leadership-lost`, `stopped` or `storage`.
     * A rejected proposal may still be in the replicated log if leadership was
     * lost after it was appended; callers should make commands idempotent.
     */
    propose(command) {
        if (this.stopped)
            return Promise.reject(new RaftError('stopped', `Raft node ${this.id} is stopped`));
        let lease;
        try {
            lease = this.assertActiveLeader();
        }
        catch (error) {
            return Promise.reject(error);
        }
        if (this.roleValue !== 'leader' || lease.term !== this.currentTerm) {
            return Promise.reject(new RaftError('not-leader', `Raft node ${this.id} is not the leader`));
        }
        const term = this.currentTerm;
        const index = this.lastLogIndex + 1;
        this.log.push({ index, term, command });
        let resolvePending;
        let rejectPending;
        const promise = new Promise((resolve, reject) => {
            resolvePending = resolve;
            rejectPending = reject;
        });
        this.pending.set(index, { term, resolve: resolvePending, reject: rejectPending });
        const rejectThis = (error) => {
            const pending = this.pending.get(index);
            if (pending?.reject === rejectPending) {
                this.pending.delete(index);
                pending.reject(error);
            }
        };
        void (async () => {
            try {
                await this.persist();
            }
            catch (error) {
                this.failFatal('storage', error);
                return;
            }
            if (this.stopped) {
                rejectThis(new RaftError('stopped', `Raft node ${this.id} stopped`));
                return;
            }
            if (this.roleValue !== 'leader' || this.currentTerm !== term) {
                rejectThis(new RaftError('leadership-lost', `Raft node ${this.id} lost leadership in term ${term}`));
                return;
            }
            try {
                this.assertActiveLeader();
            }
            catch (error) {
                rejectThis(error instanceof RaftError
                    ? error
                    : new RaftError('lease-expired', 'Leader lease is not active'));
                return;
            }
            // With no peers the self-ack is the whole quorum; commit immediately.
            if (this.quorum === 1)
                this.advanceCommit();
            for (const peer of this.replicationPeers())
                this.kickPeer(peer);
        })();
        return promise;
    }
    isActiveLeader() {
        return this.activeLease() !== null;
    }
    /** Active leader identity as observed locally (leader lease) or through quorum contact. */
    leaderObservation(maxStalenessMs = 10_000) {
        if (this.stopped)
            return null;
        const lease = this.activeLease();
        if (lease !== null)
            return { nodeId: this.id, term: lease.term, epoch: lease.epoch };
        if (this.roleValue === 'leader')
            return null;
        if (this.leaderIdValue === null)
            return null;
        if (this.quorumConfirmedAt(maxStalenessMs) === null)
            return null;
        const monoNow = this.clock.now();
        const wallNow = this.wallClock();
        const contact = this.lastActiveLeaderContact;
        const contactFresh = contact !== undefined &&
            contact.term === this.currentTerm &&
            monoNow - contact.monoAt >= 0 &&
            monoNow - contact.monoAt <= maxStalenessMs &&
            wallNow - contact.wallAt >= 0 &&
            wallNow - contact.wallAt <= maxStalenessMs;
        return {
            nodeId: this.leaderIdValue,
            term: this.currentTerm,
            epoch: contactFresh ? contact.epoch : 0,
        };
    }
    /**
     * Wall-clock time at which this node last confirmed that the replicated
     * owner-trust state is current under an active quorum lease, or null when
     * confirmation is missing, stale or not yet applied locally.
     */
    quorumConfirmedAt(maxStalenessMs) {
        if (this.stopped || !Number.isFinite(maxStalenessMs) || maxStalenessMs < 0)
            return null;
        const monoNow = this.clock.now();
        const wallNow = this.wallClock();
        if (this.roleValue === 'leader') {
            if (this.activeLease() === null)
                return null;
            const contact = this.quorumContactAt(monoNow);
            const age = monoNow - contact;
            if (!Number.isFinite(age) || age < 0 || age > maxStalenessMs)
                return null;
            if (this.lastAppliedValue !== this.commitIndexValue)
                return null;
            return wallNow - age;
        }
        if (this.roleValue !== 'follower' || this.leaderIdValue === null)
            return null;
        const contact = this.lastActiveLeaderContact;
        if (contact === undefined || contact.term !== this.currentTerm)
            return null;
        const monoAge = monoNow - contact.monoAt;
        const wallAge = wallNow - contact.wallAt;
        if (monoAge < 0 || monoAge > maxStalenessMs || wallAge < 0 || wallAge > maxStalenessMs) {
            return null;
        }
        if (this.commitIndexValue < contact.commit || this.lastAppliedValue !== this.commitIndexValue) {
            return null;
        }
        return contact.wallAt;
    }
    /** Current fencing lease, or null when this node is not the active leader. */
    activeLease() {
        if (this.stopped)
            return null;
        const now = this.clock.now();
        this.refreshActivity(now);
        if (!this.active || this.roleValue !== 'leader')
            return null;
        const expiresAt = this.quorumContactAt(now) + this.leaseDurationMs;
        if (now >= expiresAt)
            return null;
        return {
            leaderId: this.id,
            term: this.currentTerm,
            epoch: this.leaseEpoch,
            acquiredAt: this.activeSince,
            expiresAt,
        };
    }
    /**
     * Throws unless this node is the active leader. Capture the returned lease
     * before external I/O and require the same `epoch` and `term` after it.
     */
    assertActiveLeader() {
        if (this.stopped)
            throw new RaftError('stopped', `Raft node ${this.id} is stopped`);
        const now = this.clock.now();
        const lease = this.activeLease();
        if (lease !== null)
            return lease;
        if (this.roleValue !== 'leader') {
            throw new RaftError('not-leader', `Raft node ${this.id} is not the leader (role ${this.roleValue})`);
        }
        const expiresAt = this.quorumContactAt(now) + this.leaseDurationMs;
        if (now >= expiresAt) {
            throw new RaftError('lease-expired', `Leader lease for ${this.id} expired without recent quorum contact`);
        }
        if (now < this.handoffUntilValue) {
            throw new RaftError('handoff', `Leader ${this.id} is waiting for the handoff safety delay`);
        }
        throw new RaftError('lease-expired', `Leader lease for ${this.id} is not active`);
    }
    status() {
        const lease = this.activeLease();
        return {
            id: this.id,
            role: this.roleValue,
            term: this.currentTerm,
            leaderId: this.leaderIdValue,
            voters: [...this.voters],
            workers: [...this.workers],
            membershipRole: this.membershipRole,
            quorum: this.quorum,
            ...(this.jointWith === undefined ? {} : { jointWith: this.jointWith }),
            commitIndex: this.commitIndexValue,
            lastApplied: this.lastAppliedValue,
            lastLogIndex: this.lastLogIndex,
            snapshotIndex: this.snapshotIndex,
            activeLeader: lease !== null,
            lease,
            handoffUntil: this.roleValue === 'leader' && !this.stopped ? this.handoffUntilValue : null,
            stopped: this.stopped,
        };
    }
    get isLearner() {
        return this.learnerValue;
    }
    /**
     * Add one voter with a learner catch-up phase followed by joint consensus.
     * `timeoutOrOptions` accepts either the legacy timeout in milliseconds or
     * options carrying a plugin authorization context.
     */
    async addVoter(voterId, endpoint, timeoutOrOptions = DEFAULT_MEMBERSHIP_TIMEOUT_MS) {
        const options = parseMembershipOptions(timeoutOrOptions);
        if (this.stopped)
            throw new RaftError('stopped', `Raft node ${this.id} is stopped`);
        this.assertActiveLeader();
        if (typeof voterId !== 'string' || voterId.length === 0 || voterId === this.id) {
            throw new RaftError('invalid-config', 'Raft voter id is invalid');
        }
        const targetEndpoint = validatePeerEndpoint(endpoint, 'voter');
        this.assertMembershipLeader();
        const command = buildMembershipChange('voter.add', voterId, targetEndpoint, options.authorization);
        this.membershipBusy = true;
        try {
            await this.authorizeMembershipIngress(command);
            this.assertActiveLeader();
            if (this.clusterConfig.jointWith !== undefined) {
                await this.appendConfigEntry(this.configWithoutJoint(), options.timeoutMs);
            }
            const metadata = this.membershipMetadata(command);
            if (this.clusterConfig.voters.includes(voterId)) {
                const existing = this.clusterConfig.endpoints[voterId];
                if (existing?.host === targetEndpoint.host && existing.port === targetEndpoint.port)
                    return;
                await this.appendConfigEntry({
                    voters: [...this.clusterConfig.voters],
                    workers: [...workersOf(this.clusterConfig)],
                    endpoints: { ...this.clusterConfig.endpoints, [voterId]: targetEndpoint },
                }, options.timeoutMs, metadata);
                return;
            }
            const oldVoters = [...this.clusterConfig.voters];
            const workers = [...workersOf(this.clusterConfig)];
            const endpoints = { ...this.clusterConfig.endpoints, [voterId]: targetEndpoint };
            this.learners.add(voterId);
            if (!this.peerState.has(voterId)) {
                this.peerState.set(voterId, {
                    nextIndex: this.lastLogIndex + 1,
                    matchIndex: 0,
                    dirty: true,
                    busy: false,
                });
            }
            else {
                const state = this.peerState.get(voterId);
                if (state !== undefined)
                    state.dirty = true;
            }
            this.kickPeer(voterId);
            await this.waitForMatch(voterId, this.lastLogIndex, options.timeoutMs);
            await this.appendConfigEntry({
                voters: [...oldVoters, voterId],
                jointWith: oldVoters,
                workers,
                endpoints,
            }, options.timeoutMs, metadata);
            await this.appendConfigEntry({ voters: [...oldVoters, voterId], workers, endpoints }, options.timeoutMs);
            this.learners.delete(voterId);
            this.syncPeerState();
        }
        finally {
            this.membershipBusy = false;
        }
    }
    /** Remove one voter through a joint consensus transition. */
    async removeVoter(voterId, timeoutOrOptions = DEFAULT_MEMBERSHIP_TIMEOUT_MS) {
        const options = parseMembershipOptions(timeoutOrOptions);
        if (this.stopped)
            throw new RaftError('stopped', `Raft node ${this.id} is stopped`);
        this.assertActiveLeader();
        if (typeof voterId !== 'string' || voterId.length === 0) {
            throw new RaftError('invalid-config', 'Raft voter id is invalid');
        }
        this.assertMembershipLeader();
        const command = buildMembershipChange('voter.remove', voterId, undefined, options.authorization);
        this.membershipBusy = true;
        try {
            await this.authorizeMembershipIngress(command);
            this.assertActiveLeader();
            if (this.clusterConfig.jointWith !== undefined) {
                await this.appendConfigEntry(this.configWithoutJoint(), options.timeoutMs);
            }
            const oldVoters = [...this.clusterConfig.voters];
            if (!oldVoters.includes(voterId))
                return;
            const newVoters = oldVoters.filter((voter) => voter !== voterId);
            if (newVoters.length === 0) {
                throw new RaftError('invalid-config', 'Raft cluster must retain at least one voter');
            }
            const workers = [...workersOf(this.clusterConfig)];
            const endpoints = { ...this.clusterConfig.endpoints };
            const metadata = this.membershipMetadata(command);
            await this.appendConfigEntry({ voters: newVoters, jointWith: oldVoters, workers, endpoints }, options.timeoutMs, metadata);
            this.retiring.add(voterId);
            try {
                await this.appendConfigEntry({ voters: newVoters, workers, endpoints }, options.timeoutMs);
            }
            finally {
                this.retiring.delete(voterId);
                this.syncPeerState();
            }
        }
        finally {
            this.membershipBusy = false;
        }
    }
    /** Add a worker to the replicated roster without changing voters or quorum. */
    async addWorker(workerId, endpoint, timeoutOrOptions = DEFAULT_MEMBERSHIP_TIMEOUT_MS) {
        const options = parseMembershipOptions(timeoutOrOptions);
        if (this.stopped)
            throw new RaftError('stopped', `Raft node ${this.id} is stopped`);
        this.assertActiveLeader();
        if (typeof workerId !== 'string' || workerId.length === 0) {
            throw new RaftError('invalid-config', 'Raft worker id is invalid');
        }
        const targetEndpoint = endpoint === undefined ? undefined : validatePeerEndpoint(endpoint, 'worker');
        this.assertMembershipLeader();
        const command = buildMembershipChange('worker.add', workerId, targetEndpoint, options.authorization);
        this.membershipBusy = true;
        try {
            await this.authorizeMembershipIngress(command);
            this.assertActiveLeader();
            if (this.clusterConfig.jointWith !== undefined) {
                await this.appendConfigEntry(this.configWithoutJoint(), options.timeoutMs);
            }
            const workers = workersOf(this.clusterConfig);
            const existingEndpoint = this.clusterConfig.endpoints[workerId];
            const endpointChanged = targetEndpoint !== undefined &&
                (existingEndpoint?.host !== targetEndpoint.host ||
                    existingEndpoint.port !== targetEndpoint.port);
            if (workers.includes(workerId)) {
                if (!endpointChanged || targetEndpoint === undefined)
                    return;
                await this.appendConfigEntry({
                    voters: [...this.clusterConfig.voters],
                    workers: [...workers],
                    endpoints: { ...this.clusterConfig.endpoints, [workerId]: targetEndpoint },
                }, options.timeoutMs, this.membershipMetadata(command));
                return;
            }
            await this.appendConfigEntry({
                voters: [...this.clusterConfig.voters],
                workers: [...workers, workerId],
                endpoints: {
                    ...this.clusterConfig.endpoints,
                    ...(targetEndpoint === undefined ? {} : { [workerId]: targetEndpoint }),
                },
            }, options.timeoutMs, this.membershipMetadata(command));
        }
        finally {
            this.membershipBusy = false;
        }
    }
    /** Remove a worker from the replicated roster without changing voters or quorum. */
    async removeWorker(workerId, timeoutOrOptions = DEFAULT_MEMBERSHIP_TIMEOUT_MS) {
        const options = parseMembershipOptions(timeoutOrOptions);
        if (this.stopped)
            throw new RaftError('stopped', `Raft node ${this.id} is stopped`);
        this.assertActiveLeader();
        if (typeof workerId !== 'string' || workerId.length === 0) {
            throw new RaftError('invalid-config', 'Raft worker id is invalid');
        }
        this.assertMembershipLeader();
        const command = buildMembershipChange('worker.remove', workerId, undefined, options.authorization);
        this.membershipBusy = true;
        try {
            await this.authorizeMembershipIngress(command);
            this.assertActiveLeader();
            if (this.clusterConfig.jointWith !== undefined) {
                await this.appendConfigEntry(this.configWithoutJoint(), options.timeoutMs);
            }
            const workers = workersOf(this.clusterConfig);
            if (!workers.includes(workerId))
                return;
            this.retiring.add(workerId);
            try {
                await this.appendConfigEntry({
                    voters: [...this.clusterConfig.voters],
                    workers: workers.filter((worker) => worker !== workerId),
                    endpoints: { ...this.clusterConfig.endpoints },
                }, options.timeoutMs, this.membershipMetadata(command));
            }
            finally {
                this.retiring.delete(workerId);
                this.syncPeerState();
            }
        }
        finally {
            this.membershipBusy = false;
        }
    }
    assertMembershipLeader() {
        if (!this.isQuorumMember(this.id)) {
            throw new RaftError('invalid-config', 'Only a voting member can change cluster membership');
        }
        if (this.membershipBusy) {
            throw new RaftError('invalid-config', 'A Raft membership change is already in progress');
        }
    }
    membershipMetadata(command) {
        if (command.authorization === undefined && this.membershipPolicy === undefined)
            return undefined;
        return command;
    }
    async authorizeMembershipIngress(command) {
        if (this.membershipPolicy === undefined)
            return;
        let result;
        try {
            result = await this.membershipPolicy.authorizeIngress(command, this.stateValue, this.wallClock());
        }
        catch (error) {
            throw new RaftError('unauthorized', 'Raft membership authorization failed', {
                cause: error,
            });
        }
        if (!result.ok) {
            throw new RaftError('unauthorized', `Raft membership rejected (${result.code}): ${result.message}`);
        }
    }
    configWithoutJoint() {
        return {
            voters: [...this.clusterConfig.voters],
            workers: [...workersOf(this.clusterConfig)],
            endpoints: { ...this.clusterConfig.endpoints },
        };
    }
    waitForMatch(peerId, targetIndex, timeoutMs) {
        if ((this.peerState.get(peerId)?.matchIndex ?? 0) >= targetIndex)
            return Promise.resolve();
        return new Promise((resolve, reject) => {
            const timer = this.clock.setTimeout(() => {
                const waiter = this.matchWaiters.get(peerId);
                if (waiter !== undefined && waiter.timer === timer) {
                    this.matchWaiters.delete(peerId);
                    reject(new RaftError('timeout', `Raft learner ${peerId} did not catch up`));
                }
            }, timeoutMs);
            this.matchWaiters.set(peerId, { targetIndex, resolve, reject, timer });
        });
    }
    async appendConfigEntry(config, timeoutMs, membership) {
        this.assertActiveLeader();
        if (!this.isQuorumMember(this.id)) {
            throw new RaftError('invalid-config', 'Only a voting member can change the configuration');
        }
        const term = this.currentTerm;
        const index = this.lastLogIndex + 1;
        const entry = {
            index,
            term,
            config: cloneClusterConfig(config),
            ...(membership === undefined ? {} : { membership: cloneMembershipChange(membership) }),
        };
        try {
            assertConfigTransition(this.clusterConfig, entry, false, this.membershipPolicy !== undefined);
        }
        catch (error) {
            throw new RaftError('invalid-config', error instanceof Error ? error.message : 'Raft configuration transition is invalid', { cause: error });
        }
        this.log.push(entry);
        this.refreshConfigFromLog();
        let resolvePending;
        let rejectPending;
        const promise = new Promise((resolve, reject) => {
            resolvePending = resolve;
            rejectPending = reject;
        });
        this.pending.set(index, { term, resolve: resolvePending, reject: rejectPending });
        const timer = this.clock.setTimeout(() => {
            const pending = this.pending.get(index);
            if (pending?.reject === rejectPending) {
                this.pending.delete(index);
                rejectPending(new RaftError('timeout', 'Raft configuration change timed out'));
            }
        }, timeoutMs);
        void promise.then(() => this.clock.clearTimeout(timer), () => this.clock.clearTimeout(timer));
        void (async () => {
            try {
                await this.persist();
            }
            catch (error) {
                this.failFatal('storage', error);
                return;
            }
            if (this.stopped) {
                rejectPending(new RaftError('stopped', `Raft node ${this.id} stopped`));
                return;
            }
            if (this.roleValue !== 'leader' || this.currentTerm !== term) {
                rejectPending(new RaftError('leadership-lost', `Raft node ${this.id} lost leadership in term ${term}`));
                return;
            }
            try {
                this.assertActiveLeader();
            }
            catch (error) {
                rejectPending(error);
                return;
            }
            if (this.quorum === 1)
                this.advanceCommit();
            for (const peer of this.replicationPeers())
                this.kickPeer(peer);
        })();
        return await promise;
    }
    /** Inbound authenticated RequestVote handler for Raft peers. */
    async handleRequestVote(input) {
        const request = validateVoteRequest(input);
        if (this.stopped)
            throw new RaftError('stopped', `Raft node ${this.id} is stopped`);
        const config = this.clusterConfig;
        const selfIsQuorumMember = config.voters.includes(this.id) || (config.jointWith?.includes(this.id) ?? false);
        if (this.learnerValue ||
            !selfIsQuorumMember ||
            !config.voters.includes(request.candidateId) ||
            request.candidateId === this.id) {
            return { term: this.currentTerm, voteGranted: false };
        }
        if (request.term < this.currentTerm)
            return { term: this.currentTerm, voteGranted: false };
        if (request.term > this.currentTerm) {
            await this.stepDown(request.term, null);
            if (this.stopped)
                throw this.fatalError ?? new RaftError('stopped', `Raft node ${this.id} stopped`);
            if (request.term < this.currentTerm)
                return { term: this.currentTerm, voteGranted: false };
        }
        const ownLastIndex = this.lastLogIndex;
        const ownLastTerm = this.termAt(ownLastIndex);
        const upToDate = request.lastLogTerm > ownLastTerm ||
            (request.lastLogTerm === ownLastTerm && request.lastLogIndex >= ownLastIndex);
        const canVote = (this.votedForValue === null || this.votedForValue === request.candidateId) && upToDate;
        if (!canVote)
            return { term: this.currentTerm, voteGranted: false };
        if (this.votedForValue !== request.candidateId)
            this.votedForValue = request.candidateId;
        this.leaderIdValue = null;
        this.resetElectionTimer();
        try {
            await this.persist();
        }
        catch (error) {
            this.failFatal('storage', error);
            throw this.fatalError ?? new RaftError('storage', 'Raft storage operation failed');
        }
        if (this.stopped)
            throw this.fatalError ?? new RaftError('stopped', `Raft node ${this.id} stopped`);
        if (this.currentTerm !== request.term || this.votedForValue !== request.candidateId) {
            return { term: this.currentTerm, voteGranted: false };
        }
        this.resetElectionTimer();
        return { term: this.currentTerm, voteGranted: true };
    }
    /** Inbound authenticated AppendEntries handler for Raft leaders. */
    async handleAppendEntries(input) {
        const request = validateAppendEntriesRequest(input);
        if (this.stopped)
            throw new RaftError('stopped', `Raft node ${this.id} is stopped`);
        const leaderIsMember = this.clusterConfig.voters.includes(request.leaderId) ||
            (this.clusterConfig.jointWith?.includes(request.leaderId) ?? false);
        const bootstrapLearner = this.learnerValue &&
            this.initialLearner &&
            clusterConfigsEqual(this.appliedConfigValue, this.initialConfig) &&
            this.initialConfig.voters.every((voter) => voter === this.id) &&
            workersOf(this.initialConfig).every((worker) => worker === this.id);
        if (request.leaderId === this.id || (!leaderIsMember && !bootstrapLearner)) {
            return { term: this.currentTerm, success: false };
        }
        if (request.term < this.currentTerm)
            return { term: this.currentTerm, success: false };
        if (request.term > this.currentTerm || this.roleValue !== 'follower') {
            await this.stepDown(request.term, request.leaderId);
        }
        else {
            this.leaderIdValue = request.leaderId;
        }
        if (this.stopped)
            throw this.fatalError ?? new RaftError('stopped', `Raft node ${this.id} stopped`);
        if (request.term !== this.currentTerm || this.roleValue !== 'follower') {
            return { term: this.currentTerm, success: false };
        }
        this.resetElectionTimer();
        let logChanged = false;
        if (request.snapshot !== undefined && request.snapshot.index > this.snapshotIndex) {
            const incoming = request.snapshot;
            if (incoming.index !== request.prevLogIndex ||
                incoming.term !== request.prevLogTerm ||
                incoming.index < 1) {
                return { term: this.currentTerm, success: false };
            }
            try {
                assertSnapshotSafe(incoming.state);
            }
            catch (error) {
                throw new RaftError('invalid-state', error instanceof Error ? error.message : 'Raft snapshot is unsafe', { cause: error });
            }
            this.snapshotValue = {
                index: incoming.index,
                term: incoming.term,
                config: validateRaftClusterConfig(incoming.config),
                state: incoming.state,
            };
            this.appliedConfigValue = cloneClusterConfig(this.snapshotValue.config);
            this.log = this.log.filter((entry) => entry.index > incoming.index);
            this.stateValue = incoming.state;
            this.lastAppliedValue = incoming.index;
            this.commitIndexValue = Math.max(this.commitIndexValue, incoming.index);
            this.refreshConfigFromLog();
            logChanged = true;
        }
        if (request.prevLogIndex < this.snapshotIndex) {
            return { term: this.currentTerm, success: false, conflictIndex: this.snapshotIndex + 1 };
        }
        if (request.prevLogIndex > this.lastLogIndex) {
            return { term: this.currentTerm, success: false, conflictIndex: this.lastLogIndex + 1 };
        }
        if (request.prevLogIndex > 0 && this.termAt(request.prevLogIndex) !== request.prevLogTerm) {
            const conflictTerm = this.termAt(request.prevLogIndex);
            let conflictIndex = request.prevLogIndex;
            while (conflictIndex > this.snapshotIndex + 1 &&
                this.termAt(conflictIndex - 1) === conflictTerm)
                conflictIndex -= 1;
            return { term: this.currentTerm, success: false, conflictIndex };
        }
        for (let position = 0; position < request.entries.length; position += 1) {
            const incoming = request.entries[position];
            if (incoming === undefined)
                continue;
            if (incoming.index <= this.snapshotIndex)
                continue;
            const existing = this.entryAt(incoming.index);
            if (existing !== undefined) {
                if (existing.term === incoming.term)
                    continue;
                this.log.length = Math.max(0, incoming.index - this.snapshotIndex - 1);
                for (let rest = position; rest < request.entries.length; rest += 1) {
                    const entry = request.entries[rest];
                    if (entry !== undefined)
                        this.log.push(cloneEntry(entry));
                }
                logChanged = true;
                break;
            }
            this.log.push(cloneEntry(incoming));
            logChanged = true;
        }
        const lastNewIndex = request.prevLogIndex + request.entries.length;
        const newCommit = Math.min(request.leaderCommit, lastNewIndex);
        let commitAdvanced = false;
        if (newCommit > this.commitIndexValue) {
            this.commitIndexValue = newCommit;
            commitAdvanced = true;
        }
        if (logChanged)
            this.refreshConfigFromLog();
        if (logChanged || commitAdvanced) {
            this.resetElectionTimer();
            try {
                await this.persist();
            }
            catch (error) {
                this.failFatal('storage', error);
                throw this.fatalError ?? new RaftError('storage', 'Raft storage operation failed');
            }
            if (commitAdvanced)
                this.kickApply();
        }
        if (this.stopped)
            throw this.fatalError ?? new RaftError('stopped', `Raft node ${this.id} stopped`);
        if (request.term !== this.currentTerm || this.roleValue !== 'follower') {
            return { term: this.currentTerm, success: false };
        }
        if (request.leaderActive === true) {
            this.lastActiveLeaderContact = {
                term: this.currentTerm,
                monoAt: this.clock.now(),
                wallAt: this.wallClock(),
                commit: request.leaderCommit,
                epoch: request.leaderEpoch ?? 0,
            };
        }
        if (logChanged)
            this.resetElectionTimer();
        return { term: this.currentTerm, success: true, matchIndex: lastNewIndex };
    }
    async doStart() {
        let loaded;
        try {
            loaded = await this.storage.load();
        }
        catch (error) {
            throw new RaftError('storage', 'Raft storage load failed', { cause: error });
        }
        let initial;
        try {
            initial = await this.initialState();
        }
        catch (error) {
            throw new RaftError('apply', 'Raft initialState failed', { cause: error });
        }
        if (this.stopped)
            throw new RaftError('stopped', `Raft node ${this.id} stopped`);
        const snapshotState = this.loadPersistedState(loaded);
        this.stateValue = snapshotState ?? initial;
        this.started = true;
        if (this.commitIndexValue > this.lastAppliedValue) {
            this.kickApply();
            if (this.applyingTask !== undefined)
                await this.applyingTask;
        }
        if (this.fatalError !== undefined)
            throw this.fatalError;
        if (this.stopped)
            throw new RaftError('stopped', `Raft node ${this.id} stopped`);
        this.resetElectionTimer();
    }
    loadPersistedState(loaded) {
        if (loaded === null) {
            this.currentTerm = 0;
            this.votedForValue = null;
            this.log = [];
            this.snapshotValue = null;
            this.clusterConfig = cloneClusterConfig(this.initialConfig);
            this.appliedConfigValue = cloneClusterConfig(this.initialConfig);
            this.learnerValue = this.initialLearner;
            this.durableLastIndex = 0;
            this.commitIndexValue = 0;
            this.lastAppliedValue = 0;
            return undefined;
        }
        if (!isRecord(loaded))
            throw new RaftError('invalid-state', 'Persisted Raft state must be an object or null');
        if (loaded.format !== undefined || loaded.version !== undefined) {
            if (loaded.format !== RAFT_STATE_FORMAT || loaded.version !== RAFT_STATE_VERSION) {
                throw new RaftError('invalid-state', 'Persisted Raft state format or version is unsupported');
            }
            const { currentTerm, votedFor, commitIndex, snapshot, entries } = loaded;
            if (!isInteger(currentTerm)) {
                throw new RaftError('invalid-state', 'Persisted Raft currentTerm is invalid');
            }
            if (!Array.isArray(entries)) {
                throw new RaftError('invalid-state', 'Persisted Raft entries must be an array');
            }
            let snapshotValue = null;
            if (snapshot !== null) {
                if (!isRecord(snapshot)) {
                    throw new RaftError('invalid-state', 'Persisted Raft snapshot must be an object or null');
                }
                if (!isInteger(snapshot.index, 1) || !isInteger(snapshot.term, 1)) {
                    throw new RaftError('invalid-state', 'Persisted Raft snapshot position is invalid');
                }
                if (snapshot.term > currentTerm) {
                    throw new RaftError('invalid-state', 'Persisted snapshot term exceeds currentTerm');
                }
                if (!('state' in snapshot)) {
                    throw new RaftError('invalid-state', 'Persisted Raft snapshot state is missing');
                }
                try {
                    assertSnapshotSafe(snapshot.state);
                }
                catch (error) {
                    throw new RaftError('invalid-state', error instanceof Error ? error.message : 'Persisted Raft snapshot is unsafe', { cause: error });
                }
                snapshotValue = {
                    index: snapshot.index,
                    term: snapshot.term,
                    config: validateRaftClusterConfig(snapshot.config),
                    state: snapshot.state,
                };
            }
            const snapshotIndex = snapshotValue?.index ?? 0;
            const parsedEntries = [];
            for (const [position, raw] of entries.entries()) {
                const entry = validateEntry(raw, snapshotIndex + position + 1);
                if (entry.term > currentTerm) {
                    throw new RaftError('invalid-state', 'Persisted log term exceeds currentTerm');
                }
                parsedEntries.push(entry);
            }
            const lastIndex = snapshotIndex + parsedEntries.length;
            if (!isInteger(commitIndex) || commitIndex < snapshotIndex || commitIndex > lastIndex) {
                throw new RaftError('invalid-state', 'Persisted Raft commitIndex is outside the log');
            }
            this.currentTerm = currentTerm;
            this.snapshotValue = snapshotValue;
            this.log = parsedEntries;
            this.refreshConfigFromLog();
            if (votedFor !== null && (typeof votedFor !== 'string' || votedFor.length === 0)) {
                throw new RaftError('invalid-state', 'Persisted Raft votedFor is invalid');
            }
            this.votedForValue = votedFor;
            this.durableLastIndex = lastIndex;
            this.commitIndexValue = commitIndex;
            this.lastAppliedValue = snapshotIndex;
            this.appliedConfigValue = cloneClusterConfig(snapshotValue?.config ?? this.initialConfig);
            return snapshotValue?.state;
        }
        const { currentTerm, votedFor, log, commitIndex } = loaded;
        if (!isInteger(currentTerm))
            throw new RaftError('invalid-state', 'Persisted Raft currentTerm is invalid');
        if (!Array.isArray(log))
            throw new RaftError('invalid-state', 'Persisted Raft log must be an array');
        const parsedLog = [];
        for (const [position, raw] of log.entries()) {
            const entry = validateEntry(raw, position + 1);
            if (entry.term > currentTerm)
                throw new RaftError('invalid-state', 'Persisted log term exceeds currentTerm');
            parsedLog.push(entry);
        }
        if (!isInteger(commitIndex) || commitIndex > parsedLog.length) {
            throw new RaftError('invalid-state', 'Persisted Raft commitIndex is outside the log');
        }
        this.currentTerm = currentTerm;
        this.snapshotValue = null;
        this.log = parsedLog;
        this.refreshConfigFromLog();
        if (votedFor !== null && (typeof votedFor !== 'string' || votedFor.length === 0)) {
            throw new RaftError('invalid-state', 'Persisted Raft votedFor is invalid');
        }
        this.votedForValue = votedFor;
        this.durableLastIndex = parsedLog.length;
        this.commitIndexValue = commitIndex;
        this.lastAppliedValue = 0;
        this.appliedConfigValue = cloneClusterConfig(this.initialConfig);
        return undefined;
    }
    persist() {
        let snapshotValue = null;
        if (this.snapshotValue !== null) {
            snapshotValue = {
                index: this.snapshotValue.index,
                term: this.snapshotValue.term,
                config: cloneClusterConfig(this.snapshotValue.config),
                state: this.snapshotValue.state,
            };
            try {
                assertSnapshotSafe(snapshotValue.state);
            }
            catch (error) {
                return Promise.reject(new RaftError('invalid-state', error instanceof Error ? error.message : 'Raft snapshot is unsafe', { cause: error }));
            }
        }
        const snapshot = {
            format: RAFT_STATE_FORMAT,
            version: RAFT_STATE_VERSION,
            currentTerm: this.currentTerm,
            votedFor: this.votedForValue,
            commitIndex: this.commitIndexValue,
            snapshot: snapshotValue,
            entries: this.log.map(cloneEntry),
        };
        const savedLastIndex = (snapshotValue?.index ?? 0) + snapshot.entries.length;
        const next = this.persistChain.then(async () => {
            await this.storage.save(snapshot);
            const grew = savedLastIndex > this.durableLastIndex;
            this.durableLastIndex = Math.max(this.durableLastIndex, savedLastIndex);
            if (grew && this.roleValue === 'leader' && !this.stopped) {
                for (const peer of this.replicationPeers())
                    this.kickPeer(peer);
            }
        });
        this.persistChain = next.then(() => undefined, () => undefined);
        return next;
    }
    failFatal(code, error) {
        if (this.stopped)
            return;
        let wrapped;
        if (error instanceof RaftError)
            wrapped = error;
        else if (code === 'storage')
            wrapped = new RaftError('storage', 'Raft storage operation failed', { cause: error });
        else if (code === 'apply')
            wrapped = new RaftError('apply', 'Raft apply callback failed', { cause: error });
        else
            wrapped = new RaftError('invalid-state', 'Raft state is invalid', { cause: error });
        this.fatalError = wrapped;
        try {
            this.onError?.(error);
        }
        catch {
            // An observer error must not hide the original failure.
        }
        this.stopped = true;
        this.clearElectionTimer();
        this.clearHeartbeatTimer();
        this.clearLeaseTimer();
        this.abortRpcs();
        this.active = false;
        this.roleValue = 'follower';
        this.leaderIdValue = null;
        this.retiring.clear();
        this.rejectAllPending(wrapped);
        this.rejectMatchWaiters(wrapped);
        this.membershipBusy = false;
    }
    rejectAllPending(error) {
        const pending = [...this.pending.values()];
        this.pending.clear();
        for (const proposal of pending)
            proposal.reject(error);
    }
    rejectPendingUncommitted(error) {
        for (const [index, proposal] of [...this.pending]) {
            if (index > this.commitIndexValue) {
                this.pending.delete(index);
                proposal.reject(error);
            }
        }
    }
    resolveApplied(index, entryTerm) {
        const proposal = this.pending.get(index);
        if (proposal === undefined)
            return;
        this.pending.delete(index);
        proposal.resolve({ index, term: entryTerm });
    }
    kickApply() {
        if (this.stopped || !this.started || this.applyingTask !== undefined)
            return;
        this.applyingTask = this.applyLoop().finally(() => {
            this.applyingTask = undefined;
            if (!this.stopped && this.started && this.lastAppliedValue < this.commitIndexValue)
                this.kickApply();
        });
    }
    async applyLoop() {
        while (!this.stopped && this.lastAppliedValue < this.commitIndexValue) {
            const nextIndex = this.lastAppliedValue + 1;
            const entry = this.entryAt(nextIndex);
            if (entry === undefined || entry.index !== nextIndex) {
                this.failFatal('invalid-state', new RaftError('invalid-state', 'Committed Raft log entry is missing'));
                return;
            }
            if (entry.config !== undefined) {
                try {
                    assertConfigTransition(this.appliedConfigValue, entry, this.initialLearner && clusterConfigsEqual(this.appliedConfigValue, this.initialConfig), this.membershipPolicy !== undefined);
                }
                catch (error) {
                    this.failFatal('invalid-state', error);
                    return;
                }
                const membership = entry.membership;
                if (membership !== undefined) {
                    if (this.membershipPolicy !== undefined) {
                        let result;
                        try {
                            result = await this.membershipPolicy.authorizeApply(membership, this.stateValue);
                        }
                        catch (error) {
                            this.failFatal('apply', error);
                            return;
                        }
                        if (!result.ok) {
                            this.failFatal('apply', new RaftError('apply', `Raft membership authorization failed (${result.code}): ${result.message}`));
                            return;
                        }
                    }
                    if (membership.authorization !== undefined) {
                        try {
                            this.stateValue = await this.onApply(this.stateValue, {
                                ...entry,
                                command: membership,
                            });
                        }
                        catch (error) {
                            this.failFatal('apply', error);
                            return;
                        }
                    }
                }
                this.appliedConfigValue = cloneClusterConfig(entry.config);
            }
            else if (entry.noop !== true) {
                try {
                    const nextState = await this.onApply(this.stateValue, entry);
                    this.stateValue = nextState;
                }
                catch (error) {
                    this.failFatal('apply', error);
                    return;
                }
            }
            this.lastAppliedValue = nextIndex;
            this.resolveApplied(nextIndex, entry.term);
            if (entry.config !== undefined &&
                entry.config.jointWith === undefined &&
                this.roleValue === 'leader' &&
                !this.clusterConfig.voters.includes(this.id)) {
                await this.stepDown(this.currentTerm, null);
            }
        }
        if (!this.stopped && this.log.length >= this.snapshotThreshold) {
            await this.compactLog();
        }
    }
    quorumMembers() {
        const config = this.clusterConfig;
        return [...new Set([...config.voters, ...(config.jointWith ?? [])])];
    }
    isQuorumMember(nodeId) {
        return (this.clusterConfig.voters.includes(nodeId) ||
            (this.clusterConfig.jointWith?.includes(nodeId) ?? false));
    }
    otherQuorumMembers() {
        return this.quorumMembers().filter((member) => member !== this.id);
    }
    /** Voters, joint voters, workers, learners and retiring nodes receive replication. */
    replicationTargets() {
        const config = this.clusterConfig;
        return [
            ...new Set([
                ...config.voters,
                ...(config.jointWith ?? []),
                ...workersOf(config),
                ...this.learners,
                ...this.retiring,
            ]),
        ];
    }
    replicationPeers() {
        return this.replicationTargets().filter((peer) => peer !== this.id);
    }
    syncPeerState() {
        if (this.stopped || this.roleValue !== 'leader')
            return;
        const targets = new Set(this.replicationTargets());
        for (const peer of [...this.peerState.keys()]) {
            if (!targets.has(peer)) {
                this.peerState.delete(peer);
                this.contacts.delete(peer);
            }
        }
        for (const peer of targets) {
            if (peer === this.id || this.peerState.has(peer))
                continue;
            this.peerState.set(peer, {
                nextIndex: this.lastLogIndex + 1,
                matchIndex: 0,
                dirty: true,
                busy: false,
            });
            this.kickPeer(peer);
        }
    }
    termAt(index) {
        if (index <= 0)
            return 0;
        if (this.snapshotValue !== null && index === this.snapshotValue.index) {
            return this.snapshotValue.term;
        }
        if (index < this.snapshotIndex)
            return 0;
        return this.entryAt(index)?.term ?? 0;
    }
    entryAt(index) {
        if (index <= this.snapshotIndex)
            return undefined;
        return this.log[index - this.snapshotIndex - 1];
    }
    configAt(index) {
        let config = cloneClusterConfig(this.snapshotValue?.config ?? this.initialConfig);
        for (const entry of this.log) {
            if (entry.index > index)
                break;
            if (entry.config !== undefined)
                config = cloneClusterConfig(entry.config);
        }
        return config;
    }
    async compactLog() {
        if (this.stopped ||
            this.lastAppliedValue <= this.snapshotIndex ||
            this.lastAppliedValue > this.commitIndexValue) {
            return;
        }
        const entry = this.entryAt(this.lastAppliedValue);
        if (entry === undefined) {
            this.failFatal('invalid-state', new RaftError('invalid-state', 'Applied Raft entry is missing before snapshot'));
            return;
        }
        const nextSnapshot = {
            index: this.lastAppliedValue,
            term: entry.term,
            config: this.configAt(this.lastAppliedValue),
            state: this.stateValue,
        };
        try {
            assertSnapshotSafe(nextSnapshot.state);
        }
        catch (error) {
            this.failFatal('invalid-state', error);
            return;
        }
        this.snapshotValue = nextSnapshot;
        this.log = this.log.filter((item) => item.index > nextSnapshot.index);
        this.refreshConfigFromLog();
        try {
            await this.persist();
        }
        catch (error) {
            this.failFatal('storage', error);
            return;
        }
        for (const peer of this.replicationPeers())
            this.kickPeer(peer);
    }
    quorumContactAt(now) {
        let limit = Number.POSITIVE_INFINITY;
        for (const voters of this.quorumSets()) {
            const needed = Math.floor(voters.length / 2) + 1;
            const times = [];
            for (const voter of voters) {
                if (voter === this.id)
                    times.push(now);
                else
                    times.push(this.contacts.get(voter) ?? Number.NEGATIVE_INFINITY);
            }
            times.sort((left, right) => right - left);
            const at = times[needed - 1] ?? Number.NEGATIVE_INFINITY;
            if (at < limit)
                limit = at;
        }
        return limit;
    }
    quorumSets() {
        const config = this.clusterConfig;
        return config.jointWith === undefined ? [config.voters] : [config.voters, config.jointWith];
    }
    hasQuorum(acks) {
        const received = new Set(acks);
        for (const voters of this.quorumSets()) {
            let count = 0;
            for (const voter of voters)
                if (received.has(voter))
                    count += 1;
            if (count < Math.floor(voters.length / 2) + 1)
                return false;
        }
        return true;
    }
    canCampaign() {
        return !this.learnerValue && this.clusterConfig.voters.includes(this.id);
    }
    configEquals(left, right) {
        if (left.voters.length !== right.voters.length)
            return false;
        if (left.voters.some((voter, index) => right.voters[index] !== voter))
            return false;
        const leftWorkers = workersOf(left);
        const rightWorkers = workersOf(right);
        if (leftWorkers.length !== rightWorkers.length)
            return false;
        if (leftWorkers.some((worker, index) => rightWorkers[index] !== worker))
            return false;
        const leftJoint = left.jointWith ?? [];
        const rightJoint = right.jointWith ?? [];
        if (leftJoint.length !== rightJoint.length)
            return false;
        if (leftJoint.some((voter, index) => rightJoint[index] !== voter))
            return false;
        const leftKeys = Object.keys(left.endpoints);
        const rightKeys = Object.keys(right.endpoints);
        if (leftKeys.length !== rightKeys.length)
            return false;
        return leftKeys.every((id) => {
            const a = left.endpoints[id];
            const b = right.endpoints[id];
            return a !== undefined && b !== undefined && a.host === b.host && a.port === b.port;
        });
    }
    refreshConfigFromLog() {
        let next = cloneClusterConfig(this.snapshotValue?.config ?? this.initialConfig);
        for (let index = this.log.length - 1; index >= 0; index -= 1) {
            const entry = this.log[index];
            if (entry?.config !== undefined) {
                next = cloneClusterConfig(entry.config);
                break;
            }
        }
        const includesSelf = (config) => config.voters.includes(this.id) || workersOf(config).includes(this.id);
        const wasVoter = !this.learnerValue && this.canCampaign();
        this.learnerValue =
            this.initialLearner &&
                !(this.snapshotValue !== null && includesSelf(this.snapshotValue.config)) &&
                !this.log.some((entry) => entry.config !== undefined && includesSelf(entry.config));
        const changed = !this.configEquals(this.clusterConfig, next);
        this.clusterConfig = next;
        if (changed)
            this.onConfigChange?.(cloneClusterConfig(next));
        if (this.roleValue === 'leader')
            this.syncPeerState();
        if (wasVoter !== this.canCampaign()) {
            if (this.canCampaign())
                this.resetElectionTimer();
            else
                this.clearElectionTimer();
        }
    }
    resolveMatchWaiter(peerId) {
        const waiter = this.matchWaiters.get(peerId);
        if (waiter === undefined)
            return;
        if ((this.peerState.get(peerId)?.matchIndex ?? 0) < waiter.targetIndex)
            return;
        this.matchWaiters.delete(peerId);
        this.clock.clearTimeout(waiter.timer);
        waiter.resolve();
    }
    rejectMatchWaiters(error) {
        for (const [peerId, waiter] of [...this.matchWaiters]) {
            this.matchWaiters.delete(peerId);
            this.clock.clearTimeout(waiter.timer);
            waiter.reject(error);
        }
    }
    refreshActivity(now) {
        if (this.stopped || this.roleValue !== 'leader') {
            this.active = false;
            this.clearLeaseTimer();
            return;
        }
        const leaseExpiresAt = this.quorumContactAt(now) + this.leaseDurationMs;
        const handoffAt = this.handoffUntilValue;
        const ready = now >= handoffAt && now < leaseExpiresAt;
        if (ready) {
            if (!this.active) {
                this.active = true;
                this.leaseEpoch += 1;
                this.activeSince = now;
            }
        }
        else if (this.active) {
            this.active = false;
            this.rejectPendingUncommitted(new RaftError('lease-expired', `Leader lease for ${this.id} expired without recent quorum contact`));
        }
        this.clearLeaseTimer();
        if (ready) {
            this.scheduleLeaseTimer(leaseExpiresAt - now);
        }
        else if (now < handoffAt && now < leaseExpiresAt) {
            this.scheduleLeaseTimer(handoffAt - now);
        }
    }
    scheduleLeaseTimer(delayMs) {
        this.clearLeaseTimer();
        if (this.stopped || !Number.isFinite(delayMs) || delayMs < 0)
            return;
        this.leaseTimer = this.clock.setTimeout(() => {
            this.leaseTimer = undefined;
            if (this.stopped || this.roleValue !== 'leader')
                return;
            this.refreshActivity(this.clock.now());
        }, Math.max(0, delayMs));
    }
    scheduleHeartbeat() {
        this.clearHeartbeatTimer();
        if (this.stopped || this.roleValue !== 'leader' || !this.started)
            return;
        this.heartbeatTimer = this.clock.setTimeout(() => {
            this.heartbeatTimer = undefined;
            if (this.stopped || this.roleValue !== 'leader')
                return;
            this.refreshActivity(this.clock.now());
            for (const peer of this.replicationPeers())
                this.kickPeer(peer);
            this.scheduleHeartbeat();
        }, this.heartbeatIntervalMs);
    }
    resetElectionTimer() {
        this.clearElectionTimer();
        if (this.stopped || !this.started || this.roleValue === 'leader' || !this.canCampaign())
            return;
        const sample = this.random();
        const bounded = Number.isFinite(sample) ? Math.min(Math.max(sample, 0), 0.999999) : 0;
        const delayMs = this.electionTimeoutMs + Math.floor(bounded * this.electionTimeoutMs);
        this.electionTimer = this.clock.setTimeout(() => {
            this.electionTimer = undefined;
            if (this.stopped || !this.started || this.roleValue === 'leader')
                return;
            void this.startElection();
        }, delayMs);
    }
    clearElectionTimer() {
        if (this.electionTimer !== undefined) {
            this.clock.clearTimeout(this.electionTimer);
            this.electionTimer = undefined;
        }
    }
    clearHeartbeatTimer() {
        if (this.heartbeatTimer !== undefined) {
            this.clock.clearTimeout(this.heartbeatTimer);
            this.heartbeatTimer = undefined;
        }
    }
    clearLeaseTimer() {
        if (this.leaseTimer !== undefined) {
            this.clock.clearTimeout(this.leaseTimer);
            this.leaseTimer = undefined;
        }
    }
    abortRpcs() {
        for (const cancel of [...this.rpcCancels])
            cancel();
    }
    reportError(error) {
        try {
            this.onError?.(error);
        }
        catch {
            // An observer error must not break the Raft loop.
        }
    }
    callWithTimeout(invoke) {
        return new Promise((resolve, reject) => {
            const controller = new AbortController();
            let settled = false;
            let timer;
            const finish = (complete) => {
                if (settled)
                    return;
                settled = true;
                if (timer !== undefined) {
                    this.clock.clearTimeout(timer);
                    timer = undefined;
                }
                this.rpcCancels.delete(cancel);
                complete();
            };
            const cancel = () => {
                controller.abort();
                finish(() => reject(new RaftError('stopped', `Raft node ${this.id} stopped`)));
            };
            this.rpcCancels.add(cancel);
            timer = this.clock.setTimeout(() => {
                controller.abort();
                finish(() => reject(new RaftError('timeout', `Raft RPC timed out after ${this.rpcTimeoutMs}ms`)));
            }, this.rpcTimeoutMs);
            let operation;
            try {
                operation = Promise.resolve(invoke(controller.signal));
            }
            catch (error) {
                finish(() => reject(error));
                return;
            }
            operation.then((value) => finish(() => resolve(value)), (error) => finish(() => reject(error)));
        });
    }
    async startElection() {
        if (this.stopped || this.roleValue === 'leader' || !this.canCampaign())
            return;
        this.clearElectionTimer();
        this.clearHeartbeatTimer();
        this.clearLeaseTimer();
        this.active = false;
        this.roleValue = 'candidate';
        this.leaderIdValue = null;
        this.currentTerm += 1;
        this.votedForValue = this.id;
        this.electionToken += 1;
        const token = this.electionToken;
        const term = this.currentTerm;
        this.electionVotes = new Set([this.id]);
        try {
            await this.persist();
        }
        catch (error) {
            this.failFatal('storage', error);
            return;
        }
        if (this.stopped ||
            this.roleValue !== 'candidate' ||
            this.currentTerm !== term ||
            this.electionToken !== token) {
            return;
        }
        this.resetElectionTimer();
        if (this.hasQuorum(this.electionVotes)) {
            await this.becomeLeader(term, token);
            return;
        }
        const lastLogIndex = this.lastLogIndex;
        const lastLogTerm = this.termAt(lastLogIndex);
        for (const peer of this.otherQuorumMembers()) {
            void this.callWithTimeout((signal) => this.transport.requestVote(peer, { term, candidateId: this.id, lastLogIndex, lastLogTerm }, signal))
                .then((response) => this.onRequestVoteResponse(peer, term, token, response))
                .catch(() => undefined);
        }
    }
    async onRequestVoteResponse(peer, term, token, response) {
        if (this.stopped)
            return;
        if (!isVoteResponse(response)) {
            this.reportError(new RaftError('invalid-rpc', `Invalid RequestVote response on node ${this.id}`));
            return;
        }
        if (response.term > this.currentTerm) {
            await this.stepDown(response.term, null);
            return;
        }
        if (this.roleValue !== 'candidate' || this.currentTerm !== term || this.electionToken !== token)
            return;
        if (!response.voteGranted)
            return;
        this.electionVotes.add(peer);
        if (this.hasQuorum(this.electionVotes))
            await this.becomeLeader(term, token);
    }
    async becomeLeader(term, token) {
        if (this.stopped ||
            this.roleValue !== 'candidate' ||
            this.currentTerm !== term ||
            this.electionToken !== token) {
            return;
        }
        this.roleValue = 'leader';
        this.leaderIdValue = this.id;
        this.clearElectionTimer();
        this.clearLeaseTimer();
        this.active = false;
        this.electedAt = this.clock.now();
        this.handoffUntilValue =
            this.electedAt +
                (this.clusterConfig.voters.length === 1 && this.clusterConfig.jointWith === undefined
                    ? 0
                    : this.handoffDelayMs);
        this.peerState.clear();
        this.learners.clear();
        this.retiring.clear();
        this.rejectMatchWaiters(new RaftError('leadership-lost', `Raft node ${this.id} lost leadership`));
        this.membershipBusy = false;
        this.contacts.clear();
        for (const peer of this.replicationTargets()) {
            if (peer === this.id)
                continue;
            this.peerState.set(peer, {
                nextIndex: this.lastLogIndex + 1,
                matchIndex: 0,
                dirty: false,
                busy: false,
            });
        }
        for (const voter of this.electionVotes) {
            if (voter !== this.id)
                this.contacts.set(voter, this.electedAt);
        }
        this.log.push({ index: this.lastLogIndex + 1, term, command: null, noop: true });
        try {
            await this.persist();
        }
        catch (error) {
            this.failFatal('storage', error);
            return;
        }
        if (this.stopped || this.roleValue !== 'leader' || this.currentTerm !== term)
            return;
        if (this.clusterConfig.jointWith !== undefined) {
            this.log.push({
                index: this.lastLogIndex + 1,
                term,
                config: {
                    voters: [...this.clusterConfig.voters],
                    workers: [...workersOf(this.clusterConfig)],
                    endpoints: { ...this.clusterConfig.endpoints },
                },
            });
            this.refreshConfigFromLog();
            try {
                await this.persist();
            }
            catch (error) {
                this.failFatal('storage', error);
                return;
            }
            if (this.stopped || this.roleValue !== 'leader' || this.currentTerm !== term)
                return;
        }
        this.scheduleHeartbeat();
        this.refreshActivity(this.clock.now());
        if (this.quorum === 1)
            this.advanceCommit();
        for (const peer of this.replicationPeers())
            this.kickPeer(peer);
    }
    async stepDown(newTerm, newLeaderId) {
        if (this.stopped || newTerm < this.currentTerm)
            return;
        const termChanged = newTerm > this.currentTerm;
        if (this.roleValue === 'leader') {
            this.rejectPendingUncommitted(new RaftError('leadership-lost', `Raft node ${this.id} lost leadership in term ${this.currentTerm}`));
        }
        this.clearHeartbeatTimer();
        this.clearLeaseTimer();
        this.active = false;
        if (termChanged) {
            this.currentTerm = newTerm;
            this.votedForValue = null;
        }
        this.roleValue = 'follower';
        this.leaderIdValue = newLeaderId;
        this.peerState.clear();
        this.learners.clear();
        this.retiring.clear();
        this.rejectMatchWaiters(new RaftError('leadership-lost', `Raft node ${this.id} lost leadership`));
        this.membershipBusy = false;
        this.contacts.clear();
        this.electionVotes.clear();
        this.lastActiveLeaderContact = undefined;
        this.resetElectionTimer();
        if (termChanged) {
            try {
                await this.persist();
            }
            catch (error) {
                this.failFatal('storage', error);
            }
        }
    }
    advanceCommit() {
        if (this.roleValue !== 'leader' || this.stopped)
            return;
        let nextCommit = this.commitIndexValue;
        for (let index = this.lastLogIndex; index > this.commitIndexValue; index -= 1) {
            const entry = this.entryAt(index);
            if (entry === undefined || entry.term !== this.currentTerm)
                break;
            const replicas = new Set();
            if (index <= this.durableLastIndex)
                replicas.add(this.id);
            for (const [peer, state] of this.peerState) {
                if (state.matchIndex >= index)
                    replicas.add(peer);
            }
            if (this.hasQuorum(replicas)) {
                nextCommit = index;
                break;
            }
        }
        if (nextCommit === this.commitIndexValue)
            return;
        this.commitIndexValue = nextCommit;
        void this.persist().catch((error) => this.failFatal('storage', error));
        this.kickApply();
        for (const peer of this.replicationPeers())
            this.kickPeer(peer);
    }
    kickPeer(peer) {
        const state = this.peerState.get(peer);
        if (state === undefined ||
            this.stopped ||
            this.roleValue !== 'leader' ||
            !this.replicationTargets().includes(peer)) {
            return;
        }
        state.dirty = true;
        if (state.busy)
            return;
        state.busy = true;
        void this.pumpPeer(peer, state)
            .catch((error) => this.reportError(error))
            .finally(() => {
            state.busy = false;
        });
    }
    async pumpPeer(peer, state) {
        while (!this.stopped &&
            this.roleValue === 'leader' &&
            state.dirty &&
            this.peerState.get(peer) === state &&
            this.replicationTargets().includes(peer)) {
            state.dirty = false;
            const term = this.currentTerm;
            const durableLimit = Math.min(this.lastLogIndex, this.durableLastIndex);
            let prevLogIndex;
            let entries;
            let snapshot;
            if (this.snapshotValue !== null && state.matchIndex < this.snapshotValue.index) {
                snapshot = this.snapshotValue;
                prevLogIndex = this.snapshotValue.index;
                entries = this.log.slice(0, this.maxEntriesPerAppend);
            }
            else {
                const nextIndex = Math.max(this.snapshotIndex + 1, Math.min(state.nextIndex, durableLimit + 1));
                prevLogIndex = nextIndex - 1;
                const tailOffset = nextIndex - this.snapshotIndex - 1;
                const tailLimit = Math.max(0, durableLimit - this.snapshotIndex);
                entries = this.log.slice(tailOffset, Math.min(tailOffset + this.maxEntriesPerAppend, tailLimit));
            }
            const request = {
                term,
                leaderId: this.id,
                prevLogIndex,
                prevLogTerm: this.termAt(prevLogIndex),
                entries,
                leaderCommit: this.commitIndexValue,
                leaderActive: this.active,
                ...(this.active ? { leaderEpoch: this.leaseEpoch } : {}),
                ...(snapshot === undefined ? {} : { snapshot }),
            };
            let response;
            try {
                response = await this.callWithTimeout((signal) => this.transport.appendEntries(peer, request, signal));
            }
            catch (error) {
                if (error instanceof RaftError && error.code === 'stopped')
                    return;
                return;
            }
            await this.onAppendEntriesResponse(peer, term, request, response);
        }
    }
    async onAppendEntriesResponse(peer, sentTerm, request, response) {
        if (this.stopped)
            return;
        if (!isAppendEntriesResponse(response)) {
            this.reportError(new RaftError('invalid-rpc', `Invalid AppendEntries response on node ${this.id}`));
            return;
        }
        if (response.term > this.currentTerm) {
            await this.stepDown(response.term, null);
            return;
        }
        if (this.roleValue !== 'leader' || this.currentTerm !== sentTerm)
            return;
        if (response.term < this.currentTerm)
            return;
        const state = this.peerState.get(peer);
        if (state === undefined)
            return;
        const now = this.clock.now();
        this.contacts.set(peer, now);
        if (response.success) {
            const matched = request.prevLogIndex + request.entries.length;
            state.matchIndex = Math.max(state.matchIndex, matched);
            state.nextIndex = Math.max(state.nextIndex, state.matchIndex + 1);
            if (Math.min(this.lastLogIndex, this.durableLastIndex) > state.matchIndex)
                state.dirty = true;
            this.refreshActivity(now);
            this.advanceCommit();
            this.resolveMatchWaiter(peer);
        }
        else {
            const fallback = Math.max(this.snapshotIndex + 1, state.nextIndex - 1);
            const hint = response.conflictIndex ?? fallback;
            state.nextIndex = Math.max(this.snapshotIndex + 1, Math.min(fallback, hint));
            state.dirty = true;
            this.refreshActivity(now);
        }
    }
}
