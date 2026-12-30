/** Shared capability ownership policy over fixed voter membership. */
export const MEMORY_WRITER_CAPABILITY = 'memory-writer';
export const TELEGRAM_HUB_CAPABILITY = 'telegram-hub';
export const DEFAULT_CAPABILITY_DEFINITIONS = [
    {
        capability: MEMORY_WRITER_CAPABILITY,
        allowsEmergency: (voterCount) => voterCount === 2,
        requiresDurableState: true,
    },
    {
        capability: TELEGRAM_HUB_CAPABILITY,
        allowsEmergency: () => true,
        requiresDurableState: true,
    },
];
export const DEFAULT_CAPABILITY_TIMEOUT_MS = 5 * 60_000;
function uniqueNodeIds(values) {
    const seen = new Set();
    const result = [];
    for (const value of values) {
        if (typeof value !== 'string' || value.trim() === '' || seen.has(value))
            continue;
        seen.add(value);
        result.push(value);
    }
    return result;
}
/**
 * Deterministic capability ownership state machine. Time is monotonic except
 * for persisted wall-clock absence used by the returning-node check; peer
 * contact updates the connected component but never cancels the absence timer.
 */
export class CapabilityFailoverController {
    definitions;
    timeoutMs;
    nowMono;
    nowWall;
    localNodeId;
    role;
    roster;
    activeLeader = null;
    absenceSinceMono;
    reachable;
    durableReady = new Set();
    emergencyIneligible = new Map();
    generations = new Map();
    lastOwnershipKeys = new Map();
    lastSeenWall;
    returningRequired;
    returningChecked = false;
    returningOwners = new Map();
    constructor(options) {
        this.definitions = options.definitions ?? DEFAULT_CAPABILITY_DEFINITIONS;
        this.timeoutMs = options.timeoutMs ?? DEFAULT_CAPABILITY_TIMEOUT_MS;
        if (!Number.isFinite(this.timeoutMs) || this.timeoutMs <= 0) {
            throw new Error('capability failover timeout must be a positive number');
        }
        this.nowMono = options.nowMono ?? (() => performance.now());
        this.nowWall = options.nowWall ?? (() => Date.now());
        this.localNodeId = options.localNodeId;
        this.role = options.role ?? 'voter';
        this.roster = uniqueNodeIds(options.voters);
        const startupMono = options.startupMono ?? this.nowMono();
        this.absenceSinceMono = startupMono;
        this.reachable = this.isVoter(this.localNodeId) ? [this.localNodeId] : [];
        this.lastSeenWall = options.lastSeenWall;
        const startupWall = options.startupWall ?? this.nowWall();
        this.returningRequired =
            this.lastSeenWall !== undefined && startupWall - this.lastSeenWall > this.timeoutMs;
    }
    observeActiveLeader(leader) {
        const now = this.nowMono();
        if (leader === null) {
            if (this.activeLeader !== null) {
                this.activeLeader = null;
                this.absenceSinceMono = now;
            }
            return;
        }
        this.activeLeader = { ...leader };
        this.absenceSinceMono = now;
        this.returningOwners.clear();
    }
    /** Peer contact only informs selection; it never moves absenceSinceMono. */
    observeReachableVoters(voters) {
        const allowed = new Set(this.roster);
        const connected = new Set(uniqueNodeIds(voters).filter((nodeId) => allowed.has(nodeId) && this.isVoterNode(nodeId)));
        if (this.isVoter(this.localNodeId))
            connected.add(this.localNodeId);
        this.reachable = [...connected];
    }
    /** Peer-reported voters that are returning/yielding for a capability cannot be selected. */
    observeEmergencyIneligible(votersByCapability) {
        this.emergencyIneligible = new Map(Object.entries(votersByCapability).map(([capability, voters]) => [
            capability,
            new Set(voters),
        ]));
    }
    updateMembership(input) {
        this.roster = uniqueNodeIds(input.voters);
        if (input.role !== undefined)
            this.role = input.role;
        if (input.localNodeId !== undefined)
            this.localNodeId = input.localNodeId;
        this.reachable = this.reachable.filter((nodeId) => this.roster.includes(nodeId) && this.isVoterNode(nodeId));
        if (this.isVoter(this.localNodeId) && !this.reachable.includes(this.localNodeId)) {
            this.reachable.push(this.localNodeId);
        }
        if (this.activeLeader === null) {
            // Membership changes do not reset an already running timer.
            this.absenceSinceMono = Math.min(this.absenceSinceMono, this.nowMono());
        }
        for (const [capability, owner] of [...this.returningOwners.entries()]) {
            if (owner.ownerNodeId === null || !this.roster.includes(owner.ownerNodeId)) {
                this.returningOwners.delete(capability);
            }
        }
    }
    setDurableReady(capability, ready) {
        if (ready)
            this.durableReady.add(capability);
        else
            this.durableReady.delete(capability);
    }
    completeReturnCheck(observation = {}) {
        this.returningChecked = true;
        this.returningOwners.clear();
        for (const [capability, owner] of Object.entries(observation.owners ?? {})) {
            this.returningOwners.set(capability, { ...owner });
        }
        if (observation.newerLeader === true) {
            for (const definition of this.definitions) {
                if (!this.returningOwners.has(definition.capability)) {
                    this.returningOwners.set(definition.capability, {
                        ownerNodeId: 'newer-leader',
                    });
                }
            }
        }
    }
    /** Clear temporary returning yield once the node has reconciled with the current owner. */
    completeReconciliation(capability) {
        if (capability === undefined)
            this.returningOwners.clear();
        else
            this.returningOwners.delete(capability);
    }
    evaluate() {
        const nowMono = this.nowMono();
        const nowWall = this.nowWall();
        const voterCount = this.roster.length;
        const absentMs = this.lastSeenWall === undefined ? 0 : Math.max(0, nowWall - this.lastSeenWall);
        const returningBlocked = this.returningRequired && !this.returningChecked;
        const elapsedMs = Math.max(0, nowMono - this.absenceSinceMono);
        const expired = this.activeLeader === null && elapsedMs >= this.timeoutMs;
        const remainingMs = this.activeLeader === null ? Math.max(0, this.timeoutMs - elapsedMs) : this.timeoutMs;
        const eligibleVoters = new Set(this.roster);
        const connected = new Set(this.reachable.filter((nodeId) => eligibleVoters.has(nodeId) && this.isVoterNode(nodeId)));
        if (this.isVoter(this.localNodeId))
            connected.add(this.localNodeId);
        const reachableVoters = this.roster.filter((nodeId) => connected.has(nodeId));
        const unreachableVoters = this.roster.filter((nodeId) => !connected.has(nodeId));
        const partitioned = voterCount > 1 && reachableVoters.length < voterCount;
        const capabilities = {};
        const possibleConcurrentOwners = partitioned &&
            expired &&
            this.definitions.some((definition) => definition.allowsEmergency(voterCount));
        for (const definition of this.definitions) {
            const ownership = this.ownershipFor({
                definition,
                voterCount,
                nowMono,
                expired,
                reachableVoters,
                returningBlocked,
            });
            capabilities[definition.capability] = ownership;
        }
        return {
            localNodeId: this.localNodeId,
            role: this.role,
            voterCount,
            roster: [...this.roster],
            activeLeader: this.activeLeader === null ? null : { ...this.activeLeader },
            absence: {
                sinceMono: this.activeLeader === null ? this.absenceSinceMono : null,
                elapsedMs,
                remainingMs,
                expired,
            },
            reachableVoters,
            partition: {
                partitioned,
                unreachableVoters,
                possibleConcurrentOwners,
            },
            returning: {
                required: this.returningRequired,
                checked: this.returningChecked,
                absentMs,
            },
            capabilities,
        };
    }
    isVoterNode(nodeId) {
        // Role is local to this controller; known remote roster members are voters by definition.
        if (nodeId === this.localNodeId)
            return this.isVoter(nodeId);
        return true;
    }
    isVoter(nodeId) {
        return this.role !== 'worker' && this.roster.includes(nodeId);
    }
    ownershipFor(input) {
        const { definition, voterCount, expired, reachableVoters, returningBlocked } = input;
        const base = {
            capability: definition.capability,
            generation: this.generations.get(definition.capability) ?? 0,
            term: this.activeLeader?.term ?? null,
            epoch: this.activeLeader?.epoch ?? null,
            emergency: false,
        };
        if (returningBlocked) {
            return this.record(definition.capability, {
                ...base,
                mode: 'none',
                ownerNodeId: null,
                localIsOwner: false,
                servingAllowed: false,
                reason: 'returning-check-required',
            });
        }
        const yielded = this.returningOwners.get(definition.capability);
        if (this.returningRequired &&
            this.returningChecked &&
            yielded !== undefined &&
            yielded.ownerNodeId !== null &&
            yielded.ownerNodeId !== this.localNodeId) {
            return this.record(definition.capability, {
                ...base,
                mode: 'none',
                ownerNodeId: yielded.ownerNodeId,
                localIsOwner: false,
                servingAllowed: false,
                reason: 'yielded-to-current-owner',
            });
        }
        if (this.activeLeader !== null) {
            const localIsOwner = this.activeLeader.nodeId === this.localNodeId;
            return this.record(definition.capability, {
                ...base,
                mode: 'raft-leader',
                ownerNodeId: this.activeLeader.nodeId,
                localIsOwner,
                servingAllowed: localIsOwner,
                term: this.activeLeader.term,
                epoch: this.activeLeader.epoch,
            });
        }
        const localIsVoter = this.isVoter(this.localNodeId);
        if (voterCount === 1 && localIsVoter) {
            return this.record(definition.capability, {
                ...base,
                mode: 'direct',
                ownerNodeId: this.localNodeId,
                localIsOwner: true,
                servingAllowed: true,
            });
        }
        if (!localIsVoter) {
            return this.record(definition.capability, {
                ...base,
                mode: 'none',
                ownerNodeId: null,
                localIsOwner: false,
                servingAllowed: false,
                reason: 'worker-only',
            });
        }
        if (!expired) {
            return this.record(definition.capability, {
                ...base,
                mode: 'none',
                ownerNodeId: null,
                localIsOwner: false,
                servingAllowed: false,
                reason: 'quorum-absent',
            });
        }
        if (!definition.allowsEmergency(voterCount)) {
            return this.record(definition.capability, {
                ...base,
                mode: 'none',
                ownerNodeId: null,
                localIsOwner: false,
                servingAllowed: false,
                reason: 'emergency-disabled',
            });
        }
        const candidates = this.selectCandidates(definition.capability, reachableVoters);
        const selected = candidates[0];
        if (selected === undefined) {
            return this.record(definition.capability, {
                ...base,
                mode: 'none',
                ownerNodeId: null,
                localIsOwner: false,
                servingAllowed: false,
                reason: 'quorum-absent',
            });
        }
        if (selected !== this.localNodeId) {
            return this.record(definition.capability, {
                ...base,
                mode: 'emergency',
                ownerNodeId: selected,
                localIsOwner: false,
                servingAllowed: false,
                emergency: true,
                candidates,
            });
        }
        if (definition.requiresDurableState !== false &&
            !this.durableReady.has(definition.capability)) {
            return this.record(definition.capability, {
                ...base,
                mode: 'none',
                ownerNodeId: null,
                localIsOwner: false,
                servingAllowed: false,
                reason: 'durable-state-required',
                candidates,
            });
        }
        return this.record(definition.capability, {
            ...base,
            mode: 'emergency',
            ownerNodeId: this.localNodeId,
            localIsOwner: true,
            servingAllowed: true,
            emergency: true,
            candidates,
        });
    }
    selectCandidates(capability, reachableVoters) {
        const reachable = new Set(reachableVoters);
        const ineligible = this.emergencyIneligible.get(capability);
        return [...this.roster]
            .filter((nodeId) => reachable.has(nodeId) && !(ineligible?.has(nodeId) ?? false))
            .map((nodeId, index) => ({ nodeId, index }))
            .sort((left, right) => left.index - right.index || left.nodeId.localeCompare(right.nodeId))
            .map((entry) => entry.nodeId);
    }
    record(capability, ownership) {
        const key = `${ownership.mode}:${ownership.ownerNodeId ?? ''}:${ownership.term ?? ''}:${ownership.epoch ?? ''}`;
        let generation = this.generations.get(capability) ?? 0;
        if (this.lastOwnershipKeys.get(capability) !== key) {
            if (ownership.mode === 'raft-leader' && ownership.term !== null) {
                // Deterministic across voters observing the same replicated leader/term/epoch.
                const normal = ownership.term * 1_000_000_000 + Math.max(0, ownership.epoch ?? 0) * 1_000_000;
                generation = Math.max(normal, generation + 1);
            }
            else {
                generation += 1;
            }
            this.lastOwnershipKeys.set(capability, key);
            this.generations.set(capability, generation);
        }
        return { ...ownership, generation, emergencyEligible: this.canOwnEmergency(capability) };
    }
    canOwnEmergency(capability) {
        if (!this.isVoter(this.localNodeId))
            return false;
        if (this.returningRequired && !this.returningChecked)
            return false;
        const yielded = this.returningOwners.get(capability);
        return yielded === undefined || yielded.ownerNodeId === this.localNodeId;
    }
}
export function evaluateCapabilityFailover(options) {
    return new CapabilityFailoverController(options).evaluate();
}
