/** Capability-scoped Telegram Hub ownership over the shared failover policy. */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { CapabilityFailoverController, DEFAULT_CAPABILITY_TIMEOUT_MS, TELEGRAM_HUB_CAPABILITY, } from '@dsh-studio/mesh-core';
import { compareJournalCommands, } from './emergency-journal.js';
const EMERGENCY_LEASE_TERM_BASE = 1_000_000;
const DEFAULT_REFRESH_INTERVAL_MS = 200;
export const HUB_PARTITION_DISCLOSURE = 'Emergency Hub ownership is capability-scoped: during a network partition each isolated component can run one Hub polling the same bot, so duplicate notifications, getUpdates 409 conflicts, lost updates, duplicate topics and divergent interactions are possible; returning yield resolves authority only after reconnection and cannot undo partition actions. Strict single-consumer safety requires an external arbiter or gateway and is not claimed.';
const defaultFs = {
    exists: existsSync,
    readFile: (path) => readFileSync(path, 'utf8'),
    writeFile: (path, data) => writeFileSync(path, data, 'utf8'),
    rename: renameSync,
};
export function hubCapabilityStatePath(stateDir, nodeId) {
    return join(stateDir, `hub-capability-${nodeId}.json`);
}
function hubOwnership(snapshot) {
    return (snapshot.capabilities[TELEGRAM_HUB_CAPABILITY] ?? {
        capability: TELEGRAM_HUB_CAPABILITY,
        mode: 'none',
        ownerNodeId: null,
        localIsOwner: false,
        servingAllowed: false,
        generation: 0,
        term: null,
        epoch: null,
        emergency: false,
        emergencyEligible: false,
        reason: 'quorum-absent',
    });
}
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function validOwnership(value) {
    if (!isRecord(value))
        return false;
    if (typeof value.capability !== 'string')
        return false;
    if (typeof value.mode !== 'string')
        return false;
    if (typeof value.localIsOwner !== 'boolean' || typeof value.servingAllowed !== 'boolean')
        return false;
    return value.ownerNodeId === null || typeof value.ownerNodeId === 'string';
}
/** Shared-policy controller with Telegram-specific peer observation, durability and return rules. */
export class HubCapabilityManager {
    localNodeId;
    options;
    journal;
    controller;
    timeoutMs;
    nowMono;
    nowWall;
    fs;
    voters;
    role;
    lastSeenWall;
    emergencyLeaseTerm = 0;
    emergencyLeaseKey = '';
    lastObservedLeader = null;
    lastRaftTerm = 0;
    lastSnapshot;
    lastOwnership;
    lastLoggedKey = '';
    lastError;
    persistenceError;
    started = false;
    timer;
    refreshing = false;
    replaying = false;
    reconciliationBarrier = false;
    reconciliationPending = 0;
    reconciliationQueue = Promise.resolve();
    foreignBatchVersion = 0;
    pendingForeignBatch;
    lastForwardSyncAt = new Map();
    retryUnknownAfterReplay = false;
    yieldedTo;
    dynamicCheckPending = false;
    dynamicYieldedTo;
    isolatedSinceWall;
    syncedOwners = new Set();
    inboundPeers = new Map();
    lastPersistedFingerprint = '';
    tempCounter = 0;
    constructor(options) {
        this.options = options;
        this.localNodeId = options.localNodeId;
        this.journal = options.journal;
        this.timeoutMs = options.timeoutMs ?? DEFAULT_CAPABILITY_TIMEOUT_MS;
        this.nowMono = options.nowMono ?? (() => performance.now());
        this.nowWall = options.nowWall ?? (() => Date.now());
        this.fs = options.fs ?? defaultFs;
        this.voters = [...options.initialVoters];
        this.role = options.role ?? 'voter';
        const persisted = this.loadPersisted();
        this.lastSeenWall = options.lastSeenWall ?? persisted?.lastSeenWall;
        this.emergencyLeaseTerm = persisted?.emergencyLeaseTerm ?? 0;
        this.journal.setTopicPriority((nodeId) => this.priorityOf(nodeId));
        this.controller = new CapabilityFailoverController({
            localNodeId: this.localNodeId,
            voters: this.voters,
            role: this.role,
            timeoutMs: this.timeoutMs,
            startupMono: this.nowMono(),
            startupWall: this.nowWall(),
            ...(this.lastSeenWall === undefined ? {} : { lastSeenWall: this.lastSeenWall }),
            nowMono: this.nowMono,
            nowWall: this.nowWall,
        });
        this.controller.setDurableReady(TELEGRAM_HUB_CAPABILITY, this.journal.isHealthy);
        const leader = this.options.activeLeader();
        this.lastObservedLeader = leader;
        if (leader !== null)
            this.lastRaftTerm = Math.max(this.lastRaftTerm, leader.term);
        this.controller.observeActiveLeader(leader);
        this.lastSnapshot = this.controller.evaluate();
        this.lastOwnership = this.effectiveFrom(hubOwnership(this.lastSnapshot));
        this.updateEmergencyLease(this.lastOwnership);
        this.observeOwnershipTransition();
    }
    loadPersisted() {
        if (this.options.stateDir === undefined)
            return undefined;
        const path = hubCapabilityStatePath(this.options.stateDir, this.localNodeId);
        try {
            if (!this.fs.exists(path))
                return undefined;
            const parsed = JSON.parse(this.fs.readFile(path));
            if (!isRecord(parsed) || parsed.schema !== 1 || parsed.nodeId !== this.localNodeId)
                throw new Error('capability state schema or node id is invalid');
            if (parsed.lastSeenWall !== undefined &&
                (typeof parsed.lastSeenWall !== 'number' || !Number.isFinite(parsed.lastSeenWall)))
                throw new Error('capability state lastSeenWall is invalid');
            if (parsed.emergencyLeaseTerm !== undefined &&
                (typeof parsed.emergencyLeaseTerm !== 'number' ||
                    !Number.isSafeInteger(parsed.emergencyLeaseTerm) ||
                    parsed.emergencyLeaseTerm < 0))
                throw new Error('capability state emergencyLeaseTerm is invalid');
            return {
                schema: 1,
                nodeId: this.localNodeId,
                ...(parsed.lastSeenWall === undefined ? {} : { lastSeenWall: parsed.lastSeenWall }),
                ...(parsed.emergencyLeaseTerm === undefined
                    ? {}
                    : { emergencyLeaseTerm: parsed.emergencyLeaseTerm }),
            };
        }
        catch (error) {
            this.persistenceError =
                error instanceof Error ? error.message : 'capability state load failed';
            this.options.logger?.warn(`telegram mesh capability: could not read persisted ownership state: ${this.persistenceError}`);
            return undefined;
        }
    }
    persistState() {
        if (this.options.stateDir === undefined)
            return;
        const path = hubCapabilityStatePath(this.options.stateDir, this.localNodeId);
        const document = {
            schema: 1,
            nodeId: this.localNodeId,
            ...(this.lastSeenWall === undefined ? {} : { lastSeenWall: this.lastSeenWall }),
            emergencyLeaseTerm: this.emergencyLeaseTerm,
        };
        const serialized = JSON.stringify(document);
        if (serialized === this.lastPersistedFingerprint)
            return;
        try {
            mkdirSync(dirname(path), { recursive: true });
            this.tempCounter += 1;
            const temporary = `${path}.${process.pid}.${this.tempCounter}.tmp`;
            this.fs.writeFile(temporary, `${serialized}\n`);
            this.fs.rename(temporary, path);
            this.lastPersistedFingerprint = serialized;
            this.persistenceError = undefined;
        }
        catch (error) {
            this.persistenceError =
                error instanceof Error ? error.message : 'capability state write failed';
            this.lastError = `capability state write failed: ${this.persistenceError}`;
            this.options.logger?.warn(`telegram mesh capability: ${this.lastError}`);
        }
    }
    priorityOf(nodeId) {
        const index = this.voters.indexOf(nodeId);
        return index >= 0 ? index : Number.MAX_SAFE_INTEGER;
    }
    updateEmergencyLease(ownership) {
        if (!ownership.localIsOwner)
            return;
        if (ownership.mode !== 'emergency' && ownership.mode !== 'direct')
            return;
        const key = `${ownership.mode}:${ownership.generation}`;
        if (this.emergencyLeaseKey === key && this.emergencyLeaseTerm > 0)
            return;
        this.emergencyLeaseTerm = Math.max(this.emergencyLeaseTerm + 1, EMERGENCY_LEASE_TERM_BASE + 1, this.lastRaftTerm + 1);
        this.emergencyLeaseKey = key;
        this.persistState();
    }
    effectiveFrom(ownership) {
        if (this.dynamicCheckPending) {
            return {
                ...ownership,
                mode: 'none',
                ownerNodeId: null,
                localIsOwner: false,
                servingAllowed: false,
                reason: 'returning-check-required',
            };
        }
        if (this.dynamicYieldedTo !== undefined && this.dynamicYieldedTo !== this.localNodeId) {
            return {
                ...ownership,
                mode: 'none',
                ownerNodeId: this.dynamicYieldedTo,
                localIsOwner: false,
                servingAllowed: false,
                reason: 'yielded-to-current-owner',
            };
        }
        if (this.reconciliationBarrier) {
            return { ...ownership, servingAllowed: false };
        }
        if (ownership.localIsOwner &&
            this.pendingForeignBatch === undefined &&
            this.reconciliationPending === 0 &&
            this.journal.pendingCount === 0 &&
            this.journal.reconciliationId !== undefined) {
            return { ...ownership, servingAllowed: false };
        }
        if (ownership.localIsOwner &&
            ownership.mode === 'raft-leader' &&
            (this.journal.pendingCount > 0 || this.replaying)) {
            return { ...ownership, servingAllowed: false };
        }
        return ownership;
    }
    observeOwnershipTransition() {
        const key = `${this.lastOwnership.mode}:${this.lastOwnership.ownerNodeId ?? ''}:${this.lastOwnership.localIsOwner ? 'local' : 'remote'}:${this.lastOwnership.generation}`;
        if (key === this.lastLoggedKey)
            return;
        this.lastLoggedKey = key;
        if (this.lastOwnership.mode === 'emergency') {
            this.options.logger?.warn(`telegram mesh hub: emergency ownership active on ${this.lastOwnership.ownerNodeId ?? 'unknown'} (${this.lastOwnership.localIsOwner ? 'local' : 'remote'}); ${HUB_PARTITION_DISCLOSURE}`);
        }
        else if (this.lastOwnership.mode === 'raft-leader' && this.lastOwnership.localIsOwner) {
            this.options.logger?.info?.('telegram mesh hub: normal Raft leadership active');
        }
    }
    get durableReady() {
        return this.journal.isHealthy;
    }
    ownership() {
        const snapshot = this.controller.evaluate();
        const ownership = this.effectiveFrom(hubOwnership(snapshot));
        this.updateEmergencyLease(ownership);
        return ownership;
    }
    applyMembership() {
        if (this.options.membership === undefined)
            return;
        const membership = this.options.membership();
        const voters = [
            ...new Set(membership.voters.filter((id) => typeof id === 'string' && id !== '')),
        ];
        if (voters.length === 0)
            voters.push(this.localNodeId);
        this.voters = voters;
        if (membership.role !== undefined)
            this.role = membership.role;
        this.controller.updateMembership({ voters, role: this.role });
        this.journal.setTopicPriority((nodeId) => this.priorityOf(nodeId));
    }
    async exchangePeers() {
        const reachable = [];
        const payloads = [];
        const observedOwners = {};
        let remoteLeader = null;
        const localIsVoter = this.role !== 'worker' && this.voters.includes(this.localNodeId);
        if (localIsVoter)
            reachable.push(this.localNodeId);
        if (this.options.exchange === undefined)
            return { reachable, payloads, observedOwners, remoteLeader };
        const payload = this.exchangePayload();
        const peers = this.voters.filter((voter) => voter !== this.localNodeId);
        const results = await Promise.allSettled(peers.map(async (peer) => ({
            peer,
            response: await this.options.exchange.exchange(peer, payload),
        })));
        const accompanied = new Set();
        for (const result of results) {
            if (result.status !== 'fulfilled')
                continue;
            const { peer, response } = result.value;
            if (!isRecord(response) || response.nodeId !== peer)
                continue;
            const candidate = response;
            accompanied.add(peer);
            if (this.voters.includes(peer))
                reachable.push(peer);
            payloads.push(candidate);
            if (candidate.activeLeader !== null &&
                candidate.activeLeader !== undefined &&
                candidate.activeLeader.nodeId !== this.localNodeId) {
                if (remoteLeader === null || candidate.activeLeader.term > remoteLeader.term)
                    remoteLeader = candidate.activeLeader;
            }
            const ownership = candidate.ownership;
            if (validOwnership(ownership) &&
                ownership.mode !== 'none' &&
                ownership.ownerNodeId !== null) {
                observedOwners[ownership.capability] = {
                    ownerNodeId: ownership.ownerNodeId,
                    ...(ownership.generation === undefined ? {} : { generation: ownership.generation }),
                };
            }
        }
        const inboundFresh = Math.max(this.options.refreshIntervalMs ?? DEFAULT_REFRESH_INTERVAL_MS, 250) * 4;
        for (const [peer, entry] of this.inboundPeers) {
            if (accompanied.has(peer) || this.nowWall() - entry.wallAt > inboundFresh)
                continue;
            if (entry.payload.nodeId !== peer)
                continue;
            if (!this.voters.includes(peer))
                continue;
            reachable.push(peer);
            payloads.push(entry.payload);
            const ownership = entry.payload.ownership;
            if (validOwnership(ownership) &&
                ownership.mode !== 'none' &&
                ownership.ownerNodeId !== null) {
                observedOwners[ownership.capability] = {
                    ownerNodeId: ownership.ownerNodeId,
                    ...(ownership.generation === undefined ? {} : { generation: ownership.generation }),
                };
            }
            if (entry.payload.activeLeader !== null &&
                entry.payload.activeLeader !== undefined &&
                entry.payload.activeLeader.nodeId !== this.localNodeId) {
                if (remoteLeader === null || entry.payload.activeLeader.term > remoteLeader.term)
                    remoteLeader = entry.payload.activeLeader;
            }
        }
        return { reachable, payloads, observedOwners, remoteLeader };
    }
    async syncOwner(ownerNodeId) {
        if (this.options.syncFromOwner === undefined)
            return;
        if (this.syncedOwners.has(ownerNodeId))
            return;
        try {
            await this.options.syncFromOwner(ownerNodeId);
            this.syncedOwners.add(ownerNodeId);
            this.lastError = undefined;
        }
        catch (error) {
            this.lastError = `state sync from ${ownerNodeId} failed: ${error instanceof Error ? error.message : 'unknown error'}`;
            this.options.logger?.warn(`telegram mesh capability: ${this.lastError}`);
        }
    }
    commandForRaft(record, batchId) {
        const command = record.command;
        if (command.type !== 'topic.bind')
            return command;
        if (command.topic.originNodeId === undefined)
            return command;
        const reconciliationId = record.reconciliationId ?? batchId;
        return {
            ...command,
            topic: { ...command.topic, reconciliationId },
        };
    }
    async replayPendingToRaft() {
        if (this.options.proposeRaft === undefined) {
            this.lastError = 'no Raft proposer is available for journal replay';
            return false;
        }
        const pending = this.journal.pendingCommands();
        if (pending.length === 0)
            return true;
        this.replaying = true;
        try {
            const batchId = this.journal.ensureReconciliationId(this.options.baseState());
            for (const record of pending) {
                const leader = this.lastObservedLeader;
                if (leader === null || leader.nodeId !== this.localNodeId) {
                    this.lastError = 'lost Raft leadership before emergency journal replay finished';
                    return false;
                }
                await this.options.proposeRaft(this.commandForRaft(record, batchId));
                this.journal.markConfirmed([record.id], this.options.baseState());
            }
            this.retryUnknownAfterReplay = true;
            return true;
        }
        catch (error) {
            this.lastError = `emergency journal replay failed: ${error instanceof Error ? error.message : 'unknown error'}`;
            this.options.logger?.warn(`telegram mesh capability: ${this.lastError}`);
            return false;
        }
        finally {
            this.replaying = false;
        }
    }
    async replayPendingToOwner(ownerNodeId, forceSync = false, keepLocalBarrier = false) {
        if (this.options.replayToOwner === undefined)
            return false;
        const pending = this.journal.pendingCommands();
        if (pending.length === 0)
            return true;
        const toSend = forceSync
            ? pending
            : pending.filter((record) => !(record.status === 'forwarded' && record.forwardedTo === ownerNodeId));
        if (toSend.length === 0) {
            await this.syncForwardedBranch(ownerNodeId, forceSync);
            return true;
        }
        this.replaying = true;
        let transferred = false;
        try {
            const result = await this.options.replayToOwner(ownerNodeId, toSend, this.journal.reconciliationId);
            const acknowledgement = Array.isArray(result)
                ? undefined
                : result;
            const accepted = acknowledgement === undefined
                ? [...result]
                : [...acknowledgement.accepted];
            const raftApplied = acknowledgement === undefined ? [] : [...acknowledgement.raftApplied];
            const acceptedIds = new Set(accepted);
            const forwarded = toSend
                .filter((record) => acceptedIds.has(record.id))
                .map((record) => record.id);
            if (forwarded.length > 0) {
                this.journal.markForwarded(forwarded, ownerNodeId, this.options.baseState());
            }
            const appliedIds = raftApplied.filter((id) => acceptedIds.has(id));
            if (appliedIds.length > 0) {
                this.journal.markConfirmed(appliedIds, this.options.baseState());
                this.retryUnknownAfterReplay = true;
            }
            if (accepted.length === 0) {
                this.lastError = `current Hub owner ${ownerNodeId} did not accept the emergency journal`;
                transferred = false;
            }
            else {
                transferred = true;
            }
            if (transferred && appliedIds.length < accepted.length && forceSync) {
                await this.syncForwardedBranch(ownerNodeId, true);
            }
        }
        catch (error) {
            this.lastError = `emergency journal replay to ${ownerNodeId} failed: ${error instanceof Error ? error.message : 'unknown error'}`;
            this.options.logger?.warn(`telegram mesh capability: ${this.lastError}`);
            transferred = false;
        }
        finally {
            this.replaying = false;
        }
        if (transferred && !keepLocalBarrier)
            this.maybeCompleteReconciliation();
        return transferred;
    }
    async syncForwardedBranch(ownerNodeId, force = false) {
        if (this.options.syncFromOwner === undefined)
            return;
        const now = this.nowMono();
        const last = this.lastForwardSyncAt.get(ownerNodeId);
        if (!force && last !== undefined && now - last < 1000)
            return;
        this.lastForwardSyncAt.set(ownerNodeId, now);
        try {
            await this.options.syncFromOwner(ownerNodeId);
            this.lastError = undefined;
            this.maybeCompleteReconciliation();
        }
        catch (error) {
            this.lastError = `forwarded branch sync from ${ownerNodeId} failed: ${error instanceof Error ? error.message : 'unknown error'}`;
            this.options.logger?.warn(`telegram mesh capability: ${this.lastError}`);
        }
    }
    maybeCompleteReconciliation() {
        if (this.pendingForeignBatch !== undefined)
            return;
        if (this.reconciliationPending > 0 || this.reconciliationBarrier)
            return;
        if (this.journal.pendingCount !== 0 || this.journal.reconciliationId === undefined)
            return;
        try {
            this.journal.completeReconciliation(this.options.baseState());
        }
        catch (error) {
            this.lastError = `could not clear reconciliation identity: ${error instanceof Error ? error.message : 'unknown error'}`;
            this.options.logger?.warn(`telegram mesh capability: ${this.lastError}`);
        }
    }
    mergeForeignBatch(records, reconciliationId) {
        const merged = new Map();
        for (const record of this.pendingForeignBatch ?? [])
            merged.set(record.id, record);
        for (const record of records) {
            const recordId = typeof record.reconciliationId === 'string' && record.reconciliationId !== ''
                ? record.reconciliationId
                : undefined;
            const originId = recordId ?? reconciliationId;
            merged.set(record.id, originId === undefined ? record : { ...record, reconciliationId: originId });
        }
        this.pendingForeignBatch = [...merged.values()].sort(compareJournalCommands);
        this.foreignBatchVersion += 1;
        return this.pendingForeignBatch;
    }
    serializeReconciliation(task) {
        this.reconciliationPending += 1;
        const run = this.reconciliationQueue.then(task);
        this.reconciliationQueue = run.then(() => undefined, () => undefined);
        return run.finally(() => {
            this.reconciliationPending -= 1;
        });
    }
    async drainForeignBatch() {
        const batch = this.pendingForeignBatch;
        if (batch === undefined)
            return undefined;
        const raw = hubOwnership(this.controller.evaluate());
        if (!raw.localIsOwner) {
            throw Object.assign(new Error('not the active Hub owner'), { code: 'not-leader' });
        }
        const versionAtStart = this.foreignBatchVersion;
        const result = await this.applyForeignBatch(batch);
        if (versionAtStart === this.foreignBatchVersion) {
            this.reconciliationBarrier = false;
            this.pendingForeignBatch = undefined;
            if (this.journal.pendingCount === 0) {
                try {
                    this.journal.completeReconciliation(this.options.baseState());
                }
                catch (error) {
                    this.lastError = `could not clear reconciliation identity: ${error instanceof Error ? error.message : 'unknown error'}`;
                    this.options.logger?.warn(`telegram mesh capability: ${this.lastError}`);
                }
            }
        }
        return result;
    }
    absorbForeignBatchToJournal() {
        const batch = this.pendingForeignBatch;
        if (batch === undefined)
            return;
        for (const record of batch) {
            this.journal.stage(record.command, this.options.baseState(), {
                id: record.id,
                seq: record.seq,
                recordedAt: record.recordedAt,
                ...(record.reconciliationId === undefined
                    ? {}
                    : { reconciliationId: record.reconciliationId }),
            });
        }
        this.pendingForeignBatch = undefined;
        this.foreignBatchVersion += 1;
    }
    async applyForeignBatch(records) {
        const raw = hubOwnership(this.controller.evaluate());
        if (!raw.localIsOwner) {
            throw Object.assign(new Error('not the active Hub owner'), { code: 'not-leader' });
        }
        if (raw.mode === 'raft-leader') {
            const live = this.options.activeLeader();
            if (live === null ||
                live.nodeId !== this.localNodeId ||
                live.term !== this.lastObservedLeader?.term ||
                live.epoch !== this.lastObservedLeader?.epoch) {
                throw Object.assign(new Error('the active Raft Hub lease is no longer valid'), {
                    code: 'not-leader',
                });
            }
            if (this.options.proposeRaft === undefined)
                throw new Error('no Raft proposer is available');
        }
        for (const record of records) {
            const baseState = this.options.baseState();
            this.journal.stage(record.command, baseState, {
                id: record.id,
                seq: record.seq,
                recordedAt: record.recordedAt,
                ...(record.reconciliationId === undefined
                    ? {}
                    : { reconciliationId: record.reconciliationId }),
            });
        }
        if (raw.mode === 'raft-leader') {
            const replayed = await this.replayPendingToRaft();
            if (!replayed || this.journal.pendingCount > 0) {
                throw new Error(this.lastError ?? 'emergency journal replay did not complete');
            }
        }
        const byId = new Map(this.journal.allCommands().map((record) => [record.id, record]));
        const accepted = records.map((record) => record.id);
        const raftApplied = records
            .filter((record) => byId.get(record.id)?.status === 'confirmed')
            .map((record) => record.id);
        return { accepted, raftApplied };
    }
    /** Refresh leadership observation, reachable voters, return check and journal replay. */
    async refresh() {
        if (this.refreshing)
            return this.lastSnapshot;
        this.refreshing = true;
        try {
            this.applyMembership();
            const leader = this.options.activeLeader();
            this.lastObservedLeader = leader;
            if (leader !== null)
                this.lastRaftTerm = Math.max(this.lastRaftTerm, leader.term);
            this.controller.observeActiveLeader(leader);
            this.controller.setDurableReady(TELEGRAM_HUB_CAPABILITY, this.journal.isHealthy);
            const { reachable, payloads, observedOwners, remoteLeader } = await this.exchangePeers();
            this.controller.observeReachableVoters(reachable);
            const ineligible = {};
            for (const payload of payloads) {
                const ownership = payload.ownership;
                if (validOwnership(ownership) && ownership.emergencyEligible === false) {
                    const list = ineligible[ownership.capability] ?? [];
                    list.push(payload.nodeId);
                    ineligible[ownership.capability] = list;
                }
            }
            this.controller.observeEmergencyIneligible(ineligible);
            let snapshot = this.controller.evaluate();
            const wallNow = this.nowWall();
            const multiVoter = this.voters.length > 1;
            const connected = leader !== null || payloads.length > 0;
            if (multiVoter) {
                if (connected) {
                    if (this.isolatedSinceWall !== undefined) {
                        const absentMs = wallNow - this.isolatedSinceWall;
                        this.isolatedSinceWall = undefined;
                        if (absentMs > this.timeoutMs) {
                            this.dynamicCheckPending = true;
                            this.dynamicYieldedTo = undefined;
                        }
                    }
                }
                else if (this.isolatedSinceWall === undefined) {
                    this.isolatedSinceWall = wallNow;
                }
            }
            const remoteOwner = () => {
                if (remoteLeader !== null && remoteLeader.nodeId !== this.localNodeId)
                    return remoteLeader.nodeId;
                const observed = observedOwners[TELEGRAM_HUB_CAPABILITY];
                if (observed?.ownerNodeId !== undefined &&
                    observed.ownerNodeId !== null &&
                    observed.ownerNodeId !== this.localNodeId)
                    return observed.ownerNodeId;
                for (const payload of payloads) {
                    const ownership = payload.ownership;
                    if (validOwnership(ownership) &&
                        ownership.mode !== 'none' &&
                        ownership.ownerNodeId !== null &&
                        ownership.ownerNodeId !== this.localNodeId)
                        return ownership.ownerNodeId;
                }
                return undefined;
            };
            const startupReturning = snapshot.returning.required && !snapshot.returning.checked;
            if (startupReturning) {
                const target = remoteOwner();
                if (target !== undefined) {
                    await this.syncOwner(target);
                    this.controller.completeReturnCheck({
                        owners: { [TELEGRAM_HUB_CAPABILITY]: { ownerNodeId: target } },
                        ...(remoteLeader !== null && remoteLeader.nodeId !== this.localNodeId
                            ? { newerLeader: true }
                            : {}),
                    });
                    this.yieldedTo = target;
                }
                else {
                    this.controller.completeReturnCheck({
                        ...(remoteLeader !== null && remoteLeader.nodeId !== this.localNodeId
                            ? { newerLeader: true }
                            : {}),
                    });
                }
                snapshot = this.controller.evaluate();
            }
            if (this.dynamicCheckPending) {
                const target = remoteOwner();
                if (target !== undefined) {
                    await this.syncOwner(target);
                    this.dynamicYieldedTo = target;
                }
                this.dynamicCheckPending = false;
            }
            if (this.yieldedTo !== undefined) {
                const owner = this.yieldedTo;
                const stillOwner = observedOwners[TELEGRAM_HUB_CAPABILITY]?.ownerNodeId === owner ||
                    remoteLeader?.nodeId === owner ||
                    payloads.some((payload) => validOwnership(payload.ownership) &&
                        payload.ownership.ownerNodeId === owner &&
                        payload.ownership.mode !== 'none');
                if ((leader !== null && leader.nodeId === this.localNodeId) ||
                    !stillOwner ||
                    !this.voters.includes(owner)) {
                    this.controller.completeReconciliation(TELEGRAM_HUB_CAPABILITY);
                    this.yieldedTo = undefined;
                    this.syncedOwners.delete(owner);
                }
                else {
                    await this.syncOwner(owner);
                }
            }
            if (this.dynamicYieldedTo !== undefined) {
                const owner = this.dynamicYieldedTo;
                const stillOwner = observedOwners[TELEGRAM_HUB_CAPABILITY]?.ownerNodeId === owner ||
                    remoteLeader?.nodeId === owner ||
                    payloads.some((payload) => validOwnership(payload.ownership) &&
                        payload.ownership.ownerNodeId === owner &&
                        payload.ownership.mode !== 'none');
                if ((leader !== null && leader.nodeId === this.localNodeId) ||
                    !stillOwner ||
                    !this.voters.includes(owner)) {
                    this.dynamicYieldedTo = undefined;
                    this.syncedOwners.delete(owner);
                }
                else {
                    await this.syncOwner(owner);
                }
            }
            snapshot = this.controller.evaluate();
            if (this.reconciliationPending === 0) {
                if (this.pendingForeignBatch !== undefined) {
                    const raw = hubOwnership(snapshot);
                    if (raw.localIsOwner) {
                        try {
                            await this.serializeReconciliation(async () => {
                                await this.drainForeignBatch();
                            });
                        }
                        catch (error) {
                            this.lastError = `foreign journal replay failed: ${error instanceof Error ? error.message : 'unknown error'}`;
                            this.options.logger?.warn(`telegram mesh capability: ${this.lastError}`);
                        }
                        snapshot = this.controller.evaluate();
                    }
                }
                this.maybeCompleteReconciliation();
                let ownership = this.effectiveFrom(hubOwnership(snapshot));
                this.updateEmergencyLease(ownership);
                const remoteOwner = ownership.ownerNodeId !== null && ownership.ownerNodeId !== this.localNodeId
                    ? ownership.ownerNodeId
                    : undefined;
                if (!ownership.localIsOwner &&
                    remoteOwner !== undefined &&
                    (this.journal.pendingCount > 0 || this.pendingForeignBatch !== undefined)) {
                    let canTransfer = true;
                    let absorbed = false;
                    const versionBeforeAbsorb = this.foreignBatchVersion;
                    if (this.reconciliationBarrier && this.pendingForeignBatch !== undefined) {
                        try {
                            this.absorbForeignBatchToJournal();
                            absorbed = true;
                        }
                        catch (error) {
                            this.lastError = `could not stage accumulated journal for transfer: ${error instanceof Error ? error.message : 'unknown error'}`;
                            this.options.logger?.warn(`telegram mesh capability: ${this.lastError}`);
                            canTransfer = false;
                        }
                    }
                    if (canTransfer && this.journal.pendingCount > 0) {
                        const hadBarrier = this.reconciliationBarrier;
                        const transferred = await this.replayPendingToOwner(remoteOwner, ownership.mode === 'raft-leader' || hadBarrier, hadBarrier);
                        if (transferred) {
                            if (hadBarrier)
                                this.reconciliationBarrier = false;
                            this.maybeCompleteReconciliation();
                            snapshot = this.controller.evaluate();
                            ownership = this.effectiveFrom(hubOwnership(snapshot));
                        }
                    }
                    else if (absorbed &&
                        canTransfer &&
                        this.reconciliationBarrier &&
                        this.reconciliationPending === 0 &&
                        this.pendingForeignBatch === undefined &&
                        this.journal.pendingCount === 0 &&
                        this.foreignBatchVersion === versionBeforeAbsorb + 1) {
                        this.reconciliationBarrier = false;
                        this.maybeCompleteReconciliation();
                        snapshot = this.controller.evaluate();
                        ownership = this.effectiveFrom(hubOwnership(snapshot));
                    }
                }
                else if (!this.reconciliationBarrier) {
                    if (ownership.localIsOwner &&
                        ownership.mode === 'raft-leader' &&
                        this.journal.pendingCount > 0) {
                        const versionAtStart = this.foreignBatchVersion;
                        await this.serializeReconciliation(async () => {
                            const replayed = await this.replayPendingToRaft();
                            if (replayed &&
                                this.journal.pendingCount === 0 &&
                                this.pendingForeignBatch === undefined &&
                                versionAtStart === this.foreignBatchVersion) {
                                try {
                                    this.journal.completeReconciliation(this.options.baseState());
                                }
                                catch (error) {
                                    this.lastError = `could not clear reconciliation identity: ${error instanceof Error ? error.message : 'unknown error'}`;
                                    this.options.logger?.warn(`telegram mesh capability: ${this.lastError}`);
                                }
                            }
                        });
                        snapshot = this.controller.evaluate();
                        ownership = this.effectiveFrom(hubOwnership(snapshot));
                    }
                }
                this.lastOwnership = ownership;
                this.lastSnapshot = snapshot;
            }
            else {
                this.lastSnapshot = snapshot;
                this.lastOwnership = this.effectiveFrom(hubOwnership(snapshot));
            }
            this.lastSeenWall = wallNow;
            this.persistState();
            this.observeOwnershipTransition();
            this.options.onSnapshot?.(snapshot, this.lastOwnership);
            return snapshot;
        }
        catch (error) {
            this.lastError = `capability refresh failed: ${error instanceof Error ? error.message : 'unknown error'}`;
            this.options.logger?.warn(`telegram mesh capability: ${this.lastError}`);
            return this.lastSnapshot;
        }
        finally {
            this.refreshing = false;
        }
    }
    async start() {
        if (this.started)
            return;
        this.started = true;
        await this.refresh();
        const interval = this.options.refreshIntervalMs ?? DEFAULT_REFRESH_INTERVAL_MS;
        if (interval > 0) {
            this.timer = setInterval(() => {
                void this.refresh().catch(() => undefined);
            }, interval);
            this.timer.unref?.();
        }
    }
    stop() {
        this.started = false;
        if (this.timer !== undefined)
            clearInterval(this.timer);
        this.timer = undefined;
        if (this.lastSeenWall === undefined)
            this.lastSeenWall = this.nowWall();
        this.persistState();
    }
    exchangePayload() {
        const snapshot = this.controller.evaluate();
        return {
            nodeId: this.localNodeId,
            ownership: this.effectiveFrom(hubOwnership(snapshot)),
            activeLeader: this.lastObservedLeader,
            returning: { required: snapshot.returning.required, checked: snapshot.returning.checked },
        };
    }
    handleExchange(from, params) {
        if (!isRecord(params))
            throw new Error('capability exchange payload is invalid');
        if (params.nodeId !== from) {
            throw new Error('capability exchange node id does not match authenticated peer');
        }
        const ownership = params.ownership;
        if (ownership !== null && !validOwnership(ownership)) {
            throw new Error('capability exchange ownership is invalid');
        }
        const leader = params.activeLeader;
        let activeLeader = null;
        if (leader !== null && leader !== undefined) {
            if (!isRecord(leader) ||
                typeof leader.nodeId !== 'string' ||
                typeof leader.term !== 'number' ||
                typeof leader.epoch !== 'number') {
                throw new Error('capability exchange active leader is invalid');
            }
            activeLeader = { nodeId: leader.nodeId, term: leader.term, epoch: leader.epoch };
        }
        const returningRaw = params.returning;
        let returning;
        if (returningRaw !== undefined) {
            if (!isRecord(returningRaw) ||
                typeof returningRaw.required !== 'boolean' ||
                typeof returningRaw.checked !== 'boolean') {
                throw new Error('capability exchange returning state is invalid');
            }
            returning = { required: returningRaw.required, checked: returningRaw.checked };
        }
        const inbound = {
            nodeId: from,
            ownership: ownership === null ? null : { ...ownership },
            activeLeader,
            ...(returning === undefined ? {} : { returning }),
        };
        this.inboundPeers.set(from, { payload: inbound, wallAt: this.nowWall() });
        return this.exchangePayload();
    }
    /** Called by the authenticated mesh RPC handler of the current Hub owner. */
    async acceptReplay(records, reconciliationId) {
        const sorted = [...records].sort(compareJournalCommands);
        if (sorted.length === 0)
            return { accepted: [], raftApplied: [] };
        const pre = this.effectiveFrom(hubOwnership(this.controller.evaluate()));
        if (!pre.localIsOwner) {
            throw Object.assign(new Error('not the active Hub owner'), { code: 'not-leader' });
        }
        const batchId = reconciliationId === undefined || reconciliationId === '' ? undefined : reconciliationId;
        if (batchId !== undefined) {
            this.journal.adoptReconciliationId(batchId, this.options.baseState());
        }
        this.mergeForeignBatch(sorted, batchId);
        this.reconciliationBarrier = true;
        return await this.serializeReconciliation(async () => {
            try {
                const result = await this.drainForeignBatch();
                if (result !== undefined) {
                    const acceptedSet = new Set(result.accepted);
                    const appliedSet = new Set(result.raftApplied);
                    const ids = sorted.map((record) => record.id);
                    return {
                        accepted: ids.filter((id) => acceptedSet.has(id)),
                        raftApplied: ids.filter((id) => appliedSet.has(id)),
                    };
                }
                const byId = new Map(this.journal.allCommands().map((record) => [record.id, record]));
                const accepted = sorted.map((record) => record.id);
                return {
                    accepted,
                    raftApplied: sorted
                        .filter((record) => byId.get(record.id)?.status === 'confirmed')
                        .map((record) => record.id),
                };
            }
            catch (error) {
                this.lastError = `foreign journal replay failed: ${error instanceof Error ? error.message : 'unknown error'}`;
                this.options.logger?.warn(`telegram mesh capability: ${this.lastError}`);
                throw error;
            }
        });
    }
    leadership() {
        return {
            isActiveLeader: () => {
                const ownership = this.ownership();
                if (!ownership.localIsOwner || !ownership.servingAllowed)
                    return false;
                if (ownership.mode === 'raft-leader') {
                    const live = this.options.activeLeader();
                    return (live !== null &&
                        live.nodeId === this.localNodeId &&
                        live.term === this.lastObservedLeader?.term &&
                        live.epoch === this.lastObservedLeader?.epoch);
                }
                return true;
            },
            activeLease: () => {
                const ownership = this.ownership();
                if (!ownership.localIsOwner || !ownership.servingAllowed)
                    return undefined;
                if (ownership.mode === 'raft-leader') {
                    const live = this.options.activeLeader();
                    if (live === null ||
                        live.nodeId !== this.localNodeId ||
                        live.term !== this.lastObservedLeader?.term ||
                        live.epoch !== this.lastObservedLeader?.epoch)
                        return undefined;
                    return { term: live.term, epoch: live.epoch };
                }
                if (ownership.mode === 'emergency' || ownership.mode === 'direct') {
                    this.updateEmergencyLease(ownership);
                    return { term: this.emergencyLeaseTerm, epoch: ownership.generation };
                }
                return undefined;
            },
            term: () => {
                const lease = this.leadership().activeLease();
                if (lease !== undefined)
                    return lease.term;
                return this.lastObservedLeader?.term ?? this.lastRaftTerm ?? 1;
            },
            emergency: () => this.ownership().mode === 'emergency',
            retryUnknownOutbox: () => {
                const ownership = this.ownership();
                return (ownership.mode === 'emergency' ||
                    ownership.mode === 'direct' ||
                    this.retryUnknownAfterReplay);
            },
            onLeaseRecovered: () => {
                this.retryUnknownAfterReplay = false;
            },
            ownerNodeId: () => this.ownership().ownerNodeId,
            returning: () => {
                const snapshot = this.controller.evaluate();
                return (this.dynamicCheckPending || (snapshot.returning.required && !snapshot.returning.checked));
            },
        };
    }
    proposer() {
        return {
            propose: async (command) => {
                const ownership = this.ownership();
                if (!ownership.localIsOwner || !ownership.servingAllowed) {
                    throw Object.assign(new Error('not the active Hub owner'), { code: 'not-leader' });
                }
                if (ownership.mode === 'raft-leader') {
                    if (!this.leadership().isActiveLeader()) {
                        throw Object.assign(new Error('the active Raft Hub lease is no longer valid'), {
                            code: 'not-leader',
                        });
                    }
                    if (this.options.proposeRaft === undefined)
                        throw new Error('no Raft proposer is available');
                    return await this.options.proposeRaft(command);
                }
                const record = this.journal.stage(command, this.options.baseState());
                return { index: record.seq, term: this.emergencyLeaseTerm };
            },
        };
    }
    snapshot() {
        return this.controller.evaluate();
    }
    status() {
        const snapshot = this.controller.evaluate();
        const ownership = this.effectiveFrom(hubOwnership(snapshot));
        return {
            localNodeId: this.localNodeId,
            ownership,
            voterCount: snapshot.voterCount,
            activeLeader: snapshot.activeLeader,
            emergencyActive: ownership.mode === 'emergency',
            partition: {
                partitioned: snapshot.partition.partitioned,
                unreachableVoters: snapshot.partition.unreachableVoters,
                possibleConcurrentOwners: snapshot.partition.possibleConcurrentOwners,
            },
            returning: snapshot.returning,
            durableReady: this.journal.isHealthy,
            pendingJournalCommands: this.journal.pendingCount,
            ...(this.lastError === undefined && this.persistenceError === undefined
                ? {}
                : { lastError: this.lastError ?? this.persistenceError }),
            disclosure: HUB_PARTITION_DISCLOSURE,
        };
    }
}
