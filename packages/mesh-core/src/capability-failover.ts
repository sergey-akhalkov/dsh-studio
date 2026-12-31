/** Shared capability ownership policy over fixed voter membership. */

export type CapabilityNodeRole = 'voter' | 'worker' | 'both'

export interface CapabilityDefinition {
  readonly capability: string
  /** Emergency ownership is considered only when this predicate accepts the voter count. */
  readonly allowsEmergency: (voterCount: number) => boolean
  readonly requiresDurableState?: boolean
}

export const MEMORY_WRITER_CAPABILITY = 'memory-writer'
export const TELEGRAM_HUB_CAPABILITY = 'telegram-hub'

export const DEFAULT_CAPABILITY_DEFINITIONS: readonly CapabilityDefinition[] = [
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
]

export type CapabilityOwnershipMode = 'direct' | 'raft-leader' | 'emergency' | 'none'

export interface ActiveQuorumLeader {
  readonly nodeId: string
  readonly term: number
  readonly epoch: number
}

export interface ObservedCapabilityOwner {
  readonly ownerNodeId: string | null
  readonly generation?: number
  readonly term?: number
  readonly epoch?: number
}

export interface ReturningObservation {
  readonly owners?: Readonly<Record<string, ObservedCapabilityOwner>>
  readonly newerLeader?: boolean
}

export interface CapabilityOwnership {
  readonly capability: string
  readonly mode: CapabilityOwnershipMode
  readonly ownerNodeId: string | null
  readonly localIsOwner: boolean
  readonly servingAllowed: boolean
  readonly generation: number
  readonly term: number | null
  readonly epoch: number | null
  readonly emergency: boolean
  readonly emergencyEligible: boolean
  readonly reason?:
    | 'quorum-absent'
    | 'emergency-disabled'
    | 'durable-state-required'
    | 'worker-only'
    | 'returning-check-required'
    | 'yielded-to-current-owner'
  readonly candidates?: readonly string[]
}

export interface CapabilityFailoverSnapshot {
  readonly localNodeId: string
  readonly role: CapabilityNodeRole
  readonly voterCount: number
  readonly roster: readonly string[]
  readonly activeLeader: ActiveQuorumLeader | null
  readonly absence: {
    readonly sinceMono: number | null
    readonly elapsedMs: number
    readonly remainingMs: number
    readonly expired: boolean
  }
  readonly reachableVoters: readonly string[]
  readonly partition: {
    readonly partitioned: boolean
    readonly unreachableVoters: readonly string[]
    readonly possibleConcurrentOwners: boolean
  }
  readonly returning: {
    readonly required: boolean
    readonly checked: boolean
    readonly absentMs: number
  }
  readonly capabilities: Readonly<Record<string, CapabilityOwnership>>
}

export interface CapabilityFailoverControllerOptions {
  readonly localNodeId: string
  readonly voters: readonly string[]
  readonly role?: CapabilityNodeRole
  readonly definitions?: readonly CapabilityDefinition[]
  readonly timeoutMs?: number
  readonly startupMono?: number
  readonly startupWall?: number
  readonly lastSeenWall?: number
  readonly nowMono?: () => number
  readonly nowWall?: () => number
}

export const DEFAULT_CAPABILITY_TIMEOUT_MS = 5 * 60_000

function uniqueNodeIds(values: readonly string[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const value of values) {
    if (typeof value !== 'string' || value.trim() === '' || seen.has(value)) continue
    seen.add(value)
    result.push(value)
  }
  return result
}

/**
 * Deterministic capability ownership state machine. Time is monotonic except
 * for persisted wall-clock absence used by the returning-node check; peer
 * contact updates the connected component but never cancels the absence timer.
 */
export class CapabilityFailoverController {
  private readonly definitions: readonly CapabilityDefinition[]
  private readonly timeoutMs: number
  private readonly nowMono: () => number
  private readonly nowWall: () => number
  private localNodeId: string
  private role: CapabilityNodeRole
  private roster: string[]
  private activeLeader: ActiveQuorumLeader | null = null
  private absenceSinceMono: number
  private reachable: string[]
  private durableReady = new Set<string>()
  private emergencyIneligible = new Map<string, Set<string>>()
  private readonly generations = new Map<string, number>()
  private readonly lastOwnershipKeys = new Map<string, string>()
  private readonly lastSeenWall: number | undefined
  private readonly returningRequired: boolean
  private returningChecked = false
  private readonly returningOwners = new Map<string, ObservedCapabilityOwner>()

  constructor(options: CapabilityFailoverControllerOptions) {
    this.definitions = options.definitions ?? DEFAULT_CAPABILITY_DEFINITIONS
    this.timeoutMs = options.timeoutMs ?? DEFAULT_CAPABILITY_TIMEOUT_MS
    if (!Number.isFinite(this.timeoutMs) || this.timeoutMs <= 0) {
      throw new Error('capability failover timeout must be a positive number')
    }
    this.nowMono = options.nowMono ?? (() => performance.now())
    this.nowWall = options.nowWall ?? (() => Date.now())
    this.localNodeId = options.localNodeId
    this.role = options.role ?? 'voter'
    this.roster = uniqueNodeIds(options.voters)
    const startupMono = options.startupMono ?? this.nowMono()
    this.absenceSinceMono = startupMono
    this.reachable = this.isVoter(this.localNodeId) ? [this.localNodeId] : []
    this.lastSeenWall = options.lastSeenWall
    const startupWall = options.startupWall ?? this.nowWall()
    this.returningRequired =
      this.lastSeenWall !== undefined && startupWall - this.lastSeenWall > this.timeoutMs
  }

  observeActiveLeader(leader: ActiveQuorumLeader | null): void {
    const now = this.nowMono()
    if (leader === null) {
      if (this.activeLeader !== null) {
        this.activeLeader = null
        this.absenceSinceMono = now
      }
      return
    }
    this.activeLeader = { ...leader }
    this.absenceSinceMono = now
    this.returningOwners.clear()
  }

  /** Peer contact only informs selection; it never moves absenceSinceMono. */
  observeReachableVoters(voters: readonly string[]): void {
    const allowed = new Set(this.roster)
    const connected = new Set(
      uniqueNodeIds(voters).filter((nodeId) => allowed.has(nodeId) && this.isVoterNode(nodeId)),
    )
    if (this.isVoter(this.localNodeId)) connected.add(this.localNodeId)
    this.reachable = [...connected]
  }

  /** Peer-reported voters that are returning/yielding for a capability cannot be selected. */
  observeEmergencyIneligible(
    votersByCapability: Readonly<Record<string, readonly string[]>>,
  ): void {
    this.emergencyIneligible = new Map(
      Object.entries(votersByCapability).map(([capability, voters]) => [
        capability,
        new Set(voters),
      ]),
    )
  }

  updateMembership(input: {
    readonly voters: readonly string[]
    readonly role?: CapabilityNodeRole
    readonly localNodeId?: string
  }): void {
    this.roster = uniqueNodeIds(input.voters)
    if (input.role !== undefined) this.role = input.role
    if (input.localNodeId !== undefined) this.localNodeId = input.localNodeId
    this.reachable = this.reachable.filter(
      (nodeId) => this.roster.includes(nodeId) && this.isVoterNode(nodeId),
    )
    if (this.isVoter(this.localNodeId) && !this.reachable.includes(this.localNodeId)) {
      this.reachable.push(this.localNodeId)
    }
    if (this.activeLeader === null) {
      // Membership changes do not reset an already running timer.
      this.absenceSinceMono = Math.min(this.absenceSinceMono, this.nowMono())
    }
    for (const [capability, owner] of [...this.returningOwners.entries()]) {
      if (owner.ownerNodeId === null || !this.roster.includes(owner.ownerNodeId)) {
        this.returningOwners.delete(capability)
      }
    }
  }

  setDurableReady(capability: string, ready: boolean): void {
    if (ready) this.durableReady.add(capability)
    else this.durableReady.delete(capability)
  }

  completeReturnCheck(observation: ReturningObservation = {}): void {
    this.returningChecked = true
    this.returningOwners.clear()
    for (const [capability, owner] of Object.entries(observation.owners ?? {})) {
      this.returningOwners.set(capability, { ...owner })
    }
    if (observation.newerLeader === true) {
      for (const definition of this.definitions) {
        if (!this.returningOwners.has(definition.capability)) {
          this.returningOwners.set(definition.capability, {
            ownerNodeId: 'newer-leader',
          })
        }
      }
    }
  }

  /** Clear temporary returning yield once the node has reconciled with the current owner. */
  completeReconciliation(capability?: string): void {
    if (capability === undefined) this.returningOwners.clear()
    else this.returningOwners.delete(capability)
  }

  evaluate(): CapabilityFailoverSnapshot {
    const nowMono = this.nowMono()
    const nowWall = this.nowWall()
    const voterCount = this.roster.length
    const absentMs = this.lastSeenWall === undefined ? 0 : Math.max(0, nowWall - this.lastSeenWall)
    const returningBlocked = this.returningRequired && !this.returningChecked
    const elapsedMs = Math.max(0, nowMono - this.absenceSinceMono)
    const expired = this.activeLeader === null && elapsedMs >= this.timeoutMs
    const remainingMs =
      this.activeLeader === null ? Math.max(0, this.timeoutMs - elapsedMs) : this.timeoutMs

    const eligibleVoters = new Set(this.roster)
    const connected = new Set(
      this.reachable.filter((nodeId) => eligibleVoters.has(nodeId) && this.isVoterNode(nodeId)),
    )
    if (this.isVoter(this.localNodeId)) connected.add(this.localNodeId)
    const reachableVoters = this.roster.filter((nodeId) => connected.has(nodeId))
    const unreachableVoters = this.roster.filter((nodeId) => !connected.has(nodeId))
    const partitioned = voterCount > 1 && reachableVoters.length < voterCount
    const capabilities: Record<string, CapabilityOwnership> = {}
    const possibleConcurrentOwners =
      partitioned &&
      expired &&
      this.definitions.some((definition) => definition.allowsEmergency(voterCount))

    for (const definition of this.definitions) {
      const ownership = this.ownershipFor({
        definition,
        voterCount,
        nowMono,
        expired,
        reachableVoters,
        returningBlocked,
      })
      capabilities[definition.capability] = ownership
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
    }
  }

  private isVoterNode(nodeId: string): boolean {
    // Role is local to this controller; known remote roster members are voters by definition.
    if (nodeId === this.localNodeId) return this.isVoter(nodeId)
    return true
  }

  private isVoter(nodeId: string): boolean {
    return this.role !== 'worker' && this.roster.includes(nodeId)
  }

  private ownershipFor(input: {
    readonly definition: CapabilityDefinition
    readonly voterCount: number
    readonly nowMono: number
    readonly expired: boolean
    readonly reachableVoters: readonly string[]
    readonly returningBlocked: boolean
  }): CapabilityOwnership {
    const { definition, voterCount, expired, reachableVoters, returningBlocked } = input
    const base = {
      capability: definition.capability,
      generation: this.generations.get(definition.capability) ?? 0,
      term: this.activeLeader?.term ?? null,
      epoch: this.activeLeader?.epoch ?? null,
      emergency: false as const,
    }

    if (returningBlocked) {
      return this.record(definition.capability, {
        ...base,
        mode: 'none',
        ownerNodeId: null,
        localIsOwner: false,
        servingAllowed: false,
        reason: 'returning-check-required',
      })
    }

    const yielded = this.returningOwners.get(definition.capability)
    if (
      this.returningRequired &&
      this.returningChecked &&
      yielded !== undefined &&
      yielded.ownerNodeId !== null &&
      yielded.ownerNodeId !== this.localNodeId
    ) {
      return this.record(definition.capability, {
        ...base,
        mode: 'none',
        ownerNodeId: yielded.ownerNodeId,
        localIsOwner: false,
        servingAllowed: false,
        reason: 'yielded-to-current-owner',
      })
    }

    if (this.activeLeader !== null) {
      const localIsOwner = this.activeLeader.nodeId === this.localNodeId
      return this.record(definition.capability, {
        ...base,
        mode: 'raft-leader',
        ownerNodeId: this.activeLeader.nodeId,
        localIsOwner,
        servingAllowed: localIsOwner,
        term: this.activeLeader.term,
        epoch: this.activeLeader.epoch,
      })
    }

    const localIsVoter = this.isVoter(this.localNodeId)
    if (voterCount === 1 && localIsVoter) {
      return this.record(definition.capability, {
        ...base,
        mode: 'direct',
        ownerNodeId: this.localNodeId,
        localIsOwner: true,
        servingAllowed: true,
      })
    }

    if (!localIsVoter) {
      return this.record(definition.capability, {
        ...base,
        mode: 'none',
        ownerNodeId: null,
        localIsOwner: false,
        servingAllowed: false,
        reason: 'worker-only',
      })
    }

    if (!expired) {
      return this.record(definition.capability, {
        ...base,
        mode: 'none',
        ownerNodeId: null,
        localIsOwner: false,
        servingAllowed: false,
        reason: 'quorum-absent',
      })
    }

    if (!definition.allowsEmergency(voterCount)) {
      return this.record(definition.capability, {
        ...base,
        mode: 'none',
        ownerNodeId: null,
        localIsOwner: false,
        servingAllowed: false,
        reason: 'emergency-disabled',
      })
    }

    const candidates = this.selectCandidates(definition.capability, reachableVoters)
    const selected = candidates[0]
    if (selected === undefined) {
      return this.record(definition.capability, {
        ...base,
        mode: 'none',
        ownerNodeId: null,
        localIsOwner: false,
        servingAllowed: false,
        reason: 'quorum-absent',
      })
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
      })
    }
    if (
      definition.requiresDurableState !== false &&
      !this.durableReady.has(definition.capability)
    ) {
      return this.record(definition.capability, {
        ...base,
        mode: 'none',
        ownerNodeId: null,
        localIsOwner: false,
        servingAllowed: false,
        reason: 'durable-state-required',
        candidates,
      })
    }
    return this.record(definition.capability, {
      ...base,
      mode: 'emergency',
      ownerNodeId: this.localNodeId,
      localIsOwner: true,
      servingAllowed: true,
      emergency: true,
      candidates,
    })
  }

  private selectCandidates(capability: string, reachableVoters: readonly string[]): string[] {
    const reachable = new Set(reachableVoters)
    const ineligible = this.emergencyIneligible.get(capability)
    return [...this.roster]
      .filter((nodeId) => reachable.has(nodeId) && !(ineligible?.has(nodeId) ?? false))
      .map((nodeId, index) => ({ nodeId, index }))
      .sort((left, right) => left.index - right.index || left.nodeId.localeCompare(right.nodeId))
      .map((entry) => entry.nodeId)
  }

  private record(
    capability: string,
    ownership: Omit<CapabilityOwnership, 'emergencyEligible'>,
  ): CapabilityOwnership {
    const key = `${ownership.mode}:${ownership.ownerNodeId ?? ''}:${ownership.term ?? ''}:${ownership.epoch ?? ''}`
    let generation = this.generations.get(capability) ?? 0
    if (this.lastOwnershipKeys.get(capability) !== key) {
      if (ownership.mode === 'raft-leader' && ownership.term !== null) {
        // Deterministic across voters observing the same replicated leader/term/epoch.
        const normal =
          ownership.term * 1_000_000_000 + Math.max(0, ownership.epoch ?? 0) * 1_000_000
        generation = Math.max(normal, generation + 1)
      } else {
        generation += 1
      }
      this.lastOwnershipKeys.set(capability, key)
      this.generations.set(capability, generation)
    }
    return { ...ownership, generation, emergencyEligible: this.canOwnEmergency(capability) }
  }

  private canOwnEmergency(capability: string): boolean {
    if (!this.isVoter(this.localNodeId)) return false
    if (this.returningRequired && !this.returningChecked) return false
    const yielded = this.returningOwners.get(capability)
    return yielded === undefined || yielded.ownerNodeId === this.localNodeId
  }
}

export function evaluateCapabilityFailover(
  options: CapabilityFailoverControllerOptions,
): CapabilityFailoverSnapshot {
  return new CapabilityFailoverController(options).evaluate()
}
