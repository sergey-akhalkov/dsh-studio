/**
 * Small Raft core for a fixed set of voting Hub candidates on a trusted LAN.
 *
 * Safety and timing contract:
 * - Voters are static; quorum is a strict majority. A 2-node cluster never
 *   fails over while one node is down (quorum 2), a 3-node cluster does (quorum 2),
 *   and a single-node cluster elects itself immediately (handoff is skipped).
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
 * - shortcut: the Raft log is never compacted or snapshotted, so durable storage
 *   and restart replay grow without bound; upgrade by adding snapshot install
 *   and log compaction when mesh command volume warrants it. The reducer-shaped
 *   state and `RaftPersistedState` are the extension points for that snapshot.
 */
import { performance } from 'node:perf_hooks'

export type RaftRole = 'follower' | 'candidate' | 'leader'

export type RaftErrorCode =
  | 'invalid-config'
  | 'invalid-state'
  | 'invalid-rpc'
  | 'storage'
  | 'apply'
  | 'not-leader'
  | 'handoff'
  | 'lease-expired'
  | 'leadership-lost'
  | 'stopped'
  | 'timeout'

export class RaftError extends Error {
  override readonly name = 'RaftError'

  constructor(
    readonly code: RaftErrorCode,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options)
  }
}

export interface LogEntry {
  readonly index: number
  readonly term: number
  readonly command: unknown
  readonly noop?: true
}

export interface ProposalResult {
  readonly index: number
  readonly term: number
}

export interface RequestVoteRequest {
  readonly term: number
  readonly candidateId: string
  readonly lastLogIndex: number
  readonly lastLogTerm: number
}

export interface RequestVoteResponse {
  readonly term: number
  readonly voteGranted: boolean
}

export interface AppendEntriesRequest {
  readonly term: number
  readonly leaderId: string
  readonly prevLogIndex: number
  readonly prevLogTerm: number
  readonly entries: readonly LogEntry[]
  readonly leaderCommit: number
}

export interface AppendEntriesResponse {
  readonly term: number
  readonly success: boolean
  readonly conflictIndex?: number
  readonly matchIndex?: number
}

/** Raft peer RPCs; `raft-transport.ts` adapts the authenticated mesh transport. */
export interface RaftTransport {
  requestVote(
    peer: string,
    request: RequestVoteRequest,
    signal?: AbortSignal,
  ): Promise<RequestVoteResponse>
  appendEntries(
    peer: string,
    request: AppendEntriesRequest,
    signal?: AbortSignal,
  ): Promise<AppendEntriesResponse>
}

/** Monotonic clock and timer seam. Tests inject a manual implementation. */
export interface RaftClock {
  now(): number
  setTimeout(callback: () => void, delayMs: number): unknown
  clearTimeout(handle: unknown): void
}

/** Production clock: monotonic time and unref'd timers so Raft never pins a process. */
export const systemRaftClock: RaftClock = {
  now: () => performance.now(),
  setTimeout: (callback, delayMs) => {
    const handle = setTimeout(callback, Math.max(0, delayMs))
    handle.unref()
    return handle
  },
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
}

/** The durable slice the injected storage must round-trip as JSON. */
export interface RaftPersistedState {
  readonly currentTerm: number
  readonly votedFor: string | null
  readonly log: readonly LogEntry[]
  readonly commitIndex: number
}

export interface RaftStorage {
  load(): RaftPersistedState | null | Promise<RaftPersistedState | null>
  save(state: RaftPersistedState): void | Promise<void>
}

/** Fencing lease held only while this node is the active leader. */
export interface LeaderLease {
  readonly leaderId: string
  readonly term: number
  /** Strictly increasing on every activation of this node; compare across I/O. */
  readonly epoch: number
  /** Monotonic time at which the current activation was observed. */
  readonly acquiredAt: number
  /** Monotonic deadline after which the lease is void without a new quorum contact. */
  readonly expiresAt: number
}

export interface RaftStatus {
  readonly id: string
  readonly role: RaftRole
  readonly term: number
  readonly leaderId: string | null
  readonly voters: readonly string[]
  readonly quorum: number
  readonly commitIndex: number
  readonly lastApplied: number
  readonly lastLogIndex: number
  readonly activeLeader: boolean
  readonly lease: LeaderLease | null
  /** Monotonic time when the handoff delay ends; null when not leader. */
  readonly handoffUntil: number | null
  readonly stopped: boolean
}

export interface RaftOptions<TState> {
  readonly id: string
  readonly voters: readonly string[]
  readonly transport: RaftTransport
  readonly storage: RaftStorage
  /** Builds the empty replicated state; committed entries are replayed onto it. */
  readonly initialState: () => TState | Promise<TState>
  /** Deterministic reducer for committed, non-no-op entries in index order. */
  readonly onApply: (state: TState, entry: LogEntry) => TState | Promise<TState>
  readonly clock?: RaftClock
  readonly random?: () => number
  readonly heartbeatIntervalMs?: number
  readonly electionTimeoutMs?: number
  readonly leaseDurationMs?: number
  readonly handoffDelayMs?: number
  readonly rpcTimeoutMs?: number
  readonly maxEntriesPerAppend?: number
  /** Observes fatal storage/apply/protocol errors; never pass secrets to a logger. */
  readonly onError?: (error: unknown) => void
}

const DEFAULT_HEARTBEAT_INTERVAL_MS = 250
const DEFAULT_ELECTION_TIMEOUT_MS = 2000
const DEFAULT_LEASE_DURATION_MS = 1500
const DEFAULT_HANDOFF_DELAY_MS = 3000
const DEFAULT_RPC_TIMEOUT_MS = 1000
const DEFAULT_MAX_ENTRIES_PER_APPEND = 128

interface PeerReplicationState {
  nextIndex: number
  matchIndex: number
  dirty: boolean
  busy: boolean
}

interface PendingProposal {
  readonly term: number
  readonly resolve: (result: ProposalResult) => void
  readonly reject: (error: unknown) => void
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isInteger(value: unknown, minimum = 0): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum
}

function isPositiveNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

function cloneEntry(entry: LogEntry): LogEntry {
  return entry.noop === true
    ? { index: entry.index, term: entry.term, command: entry.command, noop: true }
    : { index: entry.index, term: entry.term, command: entry.command }
}

function validateEntry(value: unknown, expectedIndex?: number): LogEntry {
  if (!isRecord(value)) throw new RaftError('invalid-state', 'Raft log entry must be an object')
  const { index, term, command } = value
  if (!isInteger(index, 1) || !isInteger(term, 1)) {
    throw new RaftError('invalid-state', 'Raft log entry index and term must be positive integers')
  }
  if (expectedIndex !== undefined && index !== expectedIndex) {
    throw new RaftError(
      'invalid-state',
      `Raft log entry index ${index} does not match expected ${expectedIndex}`,
    )
  }
  if (value.noop !== undefined && value.noop !== true) {
    throw new RaftError('invalid-state', 'Raft log entry noop flag must be true when present')
  }
  return value.noop === true ? { index, term, command, noop: true } : { index, term, command }
}

function validateVoteRequest(value: unknown): RequestVoteRequest {
  if (!isRecord(value)) throw new RaftError('invalid-rpc', 'RequestVote body must be an object')
  const { term, candidateId, lastLogIndex, lastLogTerm } = value
  if (!isInteger(term) || typeof candidateId !== 'string' || candidateId.length === 0) {
    throw new RaftError('invalid-rpc', 'RequestVote term and candidateId are invalid')
  }
  if (!isInteger(lastLogIndex) || !isInteger(lastLogTerm) || lastLogTerm > term) {
    throw new RaftError('invalid-rpc', 'RequestVote log position is invalid')
  }
  return { term, candidateId, lastLogIndex, lastLogTerm }
}

function validateAppendEntriesRequest(value: unknown): AppendEntriesRequest {
  if (!isRecord(value)) throw new RaftError('invalid-rpc', 'AppendEntries body must be an object')
  const { term, leaderId, prevLogIndex, prevLogTerm, entries, leaderCommit } = value
  if (!isInteger(term) || typeof leaderId !== 'string' || leaderId.length === 0) {
    throw new RaftError('invalid-rpc', 'AppendEntries term and leaderId are invalid')
  }
  if (!isInteger(prevLogIndex) || !isInteger(prevLogTerm) || !isInteger(leaderCommit)) {
    throw new RaftError('invalid-rpc', 'AppendEntries positions are invalid')
  }
  if (prevLogIndex === 0 && prevLogTerm !== 0) {
    throw new RaftError(
      'invalid-rpc',
      'AppendEntries prevLogTerm must be zero when prevLogIndex is zero',
    )
  }
  if (!Array.isArray(entries))
    throw new RaftError('invalid-rpc', 'AppendEntries entries must be an array')
  const parsed: LogEntry[] = []
  for (const [position, raw] of entries.entries()) {
    let entry: LogEntry
    try {
      entry = validateEntry(raw, prevLogIndex + 1 + position)
    } catch (error) {
      throw new RaftError(
        'invalid-rpc',
        error instanceof Error ? error.message : 'Invalid AppendEntries log entry',
      )
    }
    if (entry.term > term)
      throw new RaftError('invalid-rpc', 'AppendEntries entry term exceeds leader term')
    parsed.push(entry)
  }
  return { term, leaderId, prevLogIndex, prevLogTerm, entries: parsed, leaderCommit }
}

function isVoteResponse(value: unknown): value is RequestVoteResponse {
  return isRecord(value) && isInteger(value.term) && typeof value.voteGranted === 'boolean'
}

function isAppendEntriesResponse(value: unknown): value is AppendEntriesResponse {
  if (!isRecord(value) || !isInteger(value.term) || typeof value.success !== 'boolean') return false
  if (value.conflictIndex !== undefined && !isInteger(value.conflictIndex, 1)) return false
  if (value.matchIndex !== undefined && !isInteger(value.matchIndex)) return false
  return true
}

export class RaftNode<TState> {
  readonly id: string
  readonly voters: readonly string[]
  readonly quorum: number

  private readonly transport: RaftTransport
  private readonly storage: RaftStorage
  private readonly initialState: () => TState | Promise<TState>
  private readonly onApply: (state: TState, entry: LogEntry) => TState | Promise<TState>
  private readonly clock: RaftClock
  private readonly random: () => number
  private readonly heartbeatIntervalMs: number
  private readonly electionTimeoutMs: number
  private readonly leaseDurationMs: number
  private readonly handoffDelayMs: number
  private readonly rpcTimeoutMs: number
  private readonly maxEntriesPerAppend: number
  private readonly onError: ((error: unknown) => void) | undefined

  private roleValue: RaftRole = 'follower'
  private currentTerm = 0
  private votedForValue: string | null = null
  private log: LogEntry[] = []
  /** Log entries known to be durable; leaders never replicate or count beyond this. */
  private durableLogLength = 0
  private commitIndexValue = 0
  private lastAppliedValue = 0
  private leaderIdValue: string | null = null
  private stateValue!: TState

  private started = false
  private stopped = false
  private startPromise: Promise<void> | undefined
  private stopPromise: Promise<void> | undefined
  private fatalError: RaftError | undefined

  private persistChain: Promise<void> = Promise.resolve()
  private applyingTask: Promise<void> | undefined

  private electionTimer: unknown
  private heartbeatTimer: unknown
  private leaseTimer: unknown

  private electionToken = 0
  private electionVotes = new Set<string>()
  private electedAt = 0
  private active = false
  private leaseEpoch = 0
  private activeSince = 0

  private readonly peerState = new Map<string, PeerReplicationState>()
  private readonly contacts = new Map<string, number>()
  private readonly pending = new Map<number, PendingProposal>()
  private readonly rpcCancels = new Set<() => void>()

  constructor(options: RaftOptions<TState>) {
    const {
      id,
      voters,
      transport,
      storage,
      initialState,
      onApply,
      clock = systemRaftClock,
      random = Math.random,
      heartbeatIntervalMs = DEFAULT_HEARTBEAT_INTERVAL_MS,
      electionTimeoutMs = DEFAULT_ELECTION_TIMEOUT_MS,
      leaseDurationMs = DEFAULT_LEASE_DURATION_MS,
      handoffDelayMs = DEFAULT_HANDOFF_DELAY_MS,
      rpcTimeoutMs = DEFAULT_RPC_TIMEOUT_MS,
      maxEntriesPerAppend = DEFAULT_MAX_ENTRIES_PER_APPEND,
      onError,
    } = options

    if (typeof id !== 'string' || id.length === 0)
      throw new RaftError('invalid-config', 'Raft node id is required')
    if (!Array.isArray(voters) || voters.length === 0) {
      throw new RaftError('invalid-config', 'Raft voters must contain at least one node')
    }
    if (new Set(voters).size !== voters.length)
      throw new RaftError('invalid-config', 'Raft voters must be unique')
    if (voters.some((voter) => typeof voter !== 'string' || voter.length === 0)) {
      throw new RaftError('invalid-config', 'Raft voter ids must be non-empty strings')
    }
    if (!voters.includes(id))
      throw new RaftError('invalid-config', 'Raft node id must be one of the voters')
    if (!isPositiveNumber(heartbeatIntervalMs) || !isPositiveNumber(electionTimeoutMs)) {
      throw new RaftError(
        'invalid-config',
        'Raft heartbeat and election timeouts must be positive numbers',
      )
    }
    if (!isPositiveNumber(leaseDurationMs)) {
      throw new RaftError('invalid-config', 'Raft lease duration must be a positive number')
    }
    if (electionTimeoutMs < leaseDurationMs) {
      throw new RaftError(
        'invalid-config',
        'Raft electionTimeoutMs must be at least leaseDurationMs',
      )
    }
    if (
      !(
        typeof handoffDelayMs === 'number' &&
        Number.isFinite(handoffDelayMs) &&
        handoffDelayMs >= 0
      )
    ) {
      throw new RaftError('invalid-config', 'Raft handoffDelayMs must be a non-negative number')
    }
    if (!isPositiveNumber(rpcTimeoutMs))
      throw new RaftError('invalid-config', 'Raft rpcTimeoutMs must be positive')
    if (!isInteger(maxEntriesPerAppend, 1)) {
      throw new RaftError('invalid-config', 'Raft maxEntriesPerAppend must be a positive integer')
    }
    if (typeof initialState !== 'function' || typeof onApply !== 'function') {
      throw new RaftError('invalid-config', 'Raft initialState and onApply callbacks are required')
    }

    this.id = id
    this.voters = [...voters]
    this.quorum = Math.floor(voters.length / 2) + 1
    this.transport = transport
    this.storage = storage
    this.initialState = initialState
    this.onApply = onApply
    this.clock = clock
    this.random = random
    this.heartbeatIntervalMs = heartbeatIntervalMs
    this.electionTimeoutMs = electionTimeoutMs
    this.leaseDurationMs = leaseDurationMs
    this.handoffDelayMs = handoffDelayMs
    this.rpcTimeoutMs = rpcTimeoutMs
    this.maxEntriesPerAppend = maxEntriesPerAppend
    this.onError = onError
  }

  get role(): RaftRole {
    return this.roleValue
  }

  get term(): number {
    return this.currentTerm
  }

  get leaderId(): string | null {
    return this.leaderIdValue
  }

  get commitIndex(): number {
    return this.commitIndexValue
  }

  get lastApplied(): number {
    return this.lastAppliedValue
  }

  get lastLogIndex(): number {
    return this.log.length
  }

  get state(): TState {
    return this.stateValue
  }

  get isStopped(): boolean {
    return this.stopped
  }

  /** Loads durable state, applies committed entries, then starts election timers. */
  start(): Promise<void> {
    if (this.stopped)
      return Promise.reject(new RaftError('stopped', `Raft node ${this.id} is stopped`))
    if (this.startPromise !== undefined) return this.startPromise
    this.startPromise = this.doStart()
    return this.startPromise
  }

  /** Cancels timers and RPCs and rejects every pending proposal deterministically. */
  stop(): Promise<void> {
    if (this.stopPromise !== undefined) return this.stopPromise
    this.stopped = true
    this.clearElectionTimer()
    this.clearHeartbeatTimer()
    this.clearLeaseTimer()
    this.abortRpcs()
    this.active = false
    this.roleValue = 'follower'
    this.leaderIdValue = null
    this.rejectAllPending(new RaftError('stopped', `Raft node ${this.id} stopped`))
    this.stopPromise = Promise.resolve()
    return this.stopPromise
  }

  /**
   * Committed by a majority and applied locally. Rejects with `not-leader`,
   * `handoff`, `lease-expired`, `leadership-lost`, `stopped` or `storage`.
   * A rejected proposal may still be in the replicated log if leadership was
   * lost after it was appended; callers should make commands idempotent.
   */
  propose(command: unknown): Promise<ProposalResult> {
    if (this.stopped)
      return Promise.reject(new RaftError('stopped', `Raft node ${this.id} is stopped`))
    let lease: LeaderLease
    try {
      lease = this.assertActiveLeader()
    } catch (error) {
      return Promise.reject(error)
    }
    if (this.roleValue !== 'leader' || lease.term !== this.currentTerm) {
      return Promise.reject(new RaftError('not-leader', `Raft node ${this.id} is not the leader`))
    }

    const term = this.currentTerm
    const index = this.log.length + 1
    this.log.push({ index, term, command })
    let resolvePending!: (result: ProposalResult) => void
    let rejectPending!: (error: unknown) => void
    const promise = new Promise<ProposalResult>((resolve, reject) => {
      resolvePending = resolve
      rejectPending = reject
    })
    this.pending.set(index, { term, resolve: resolvePending, reject: rejectPending })

    const rejectThis = (error: RaftError): void => {
      const pending = this.pending.get(index)
      if (pending?.reject === rejectPending) {
        this.pending.delete(index)
        pending.reject(error)
      }
    }

    void (async () => {
      try {
        await this.persist()
      } catch (error) {
        this.failFatal('storage', error)
        return
      }
      if (this.stopped) {
        rejectThis(new RaftError('stopped', `Raft node ${this.id} stopped`))
        return
      }
      if (this.roleValue !== 'leader' || this.currentTerm !== term) {
        rejectThis(
          new RaftError('leadership-lost', `Raft node ${this.id} lost leadership in term ${term}`),
        )
        return
      }
      try {
        this.assertActiveLeader()
      } catch (error) {
        rejectThis(
          error instanceof RaftError
            ? error
            : new RaftError('lease-expired', 'Leader lease is not active'),
        )
        return
      }
      // With no peers the self-ack is the whole quorum; commit immediately.
      if (this.quorum === 1) this.advanceCommit()
      for (const peer of this.otherVoters()) this.kickPeer(peer)
    })()

    return promise
  }

  isActiveLeader(): boolean {
    return this.activeLease() !== null
  }

  /** Current fencing lease, or null when this node is not the active leader. */
  activeLease(): LeaderLease | null {
    if (this.stopped) return null
    const now = this.clock.now()
    this.refreshActivity(now)
    if (!this.active || this.roleValue !== 'leader') return null
    const expiresAt = this.quorumContactAt(now) + this.leaseDurationMs
    if (now >= expiresAt) return null
    return {
      leaderId: this.id,
      term: this.currentTerm,
      epoch: this.leaseEpoch,
      acquiredAt: this.activeSince,
      expiresAt,
    }
  }

  /**
   * Throws unless this node is the active leader. Capture the returned lease
   * before external I/O and require the same `epoch` and `term` after it.
   */
  assertActiveLeader(): LeaderLease {
    if (this.stopped) throw new RaftError('stopped', `Raft node ${this.id} is stopped`)
    const now = this.clock.now()
    const lease = this.activeLease()
    if (lease !== null) return lease
    if (this.roleValue !== 'leader') {
      throw new RaftError(
        'not-leader',
        `Raft node ${this.id} is not the leader (role ${this.roleValue})`,
      )
    }
    const expiresAt = this.quorumContactAt(now) + this.leaseDurationMs
    if (now >= expiresAt) {
      throw new RaftError(
        'lease-expired',
        `Leader lease for ${this.id} expired without recent quorum contact`,
      )
    }
    if (now < this.electedAt + this.handoffDelayForCluster()) {
      throw new RaftError('handoff', `Leader ${this.id} is waiting for the handoff safety delay`)
    }
    throw new RaftError('lease-expired', `Leader lease for ${this.id} is not active`)
  }

  status(): RaftStatus {
    const lease = this.activeLease()
    return {
      id: this.id,
      role: this.roleValue,
      term: this.currentTerm,
      leaderId: this.leaderIdValue,
      voters: [...this.voters],
      quorum: this.quorum,
      commitIndex: this.commitIndexValue,
      lastApplied: this.lastAppliedValue,
      lastLogIndex: this.log.length,
      activeLeader: lease !== null,
      lease,
      handoffUntil:
        this.roleValue === 'leader' && !this.stopped
          ? this.electedAt + this.handoffDelayForCluster()
          : null,
      stopped: this.stopped,
    }
  }

  /** Inbound authenticated RequestVote handler for Raft peers. */
  async handleRequestVote(input: RequestVoteRequest): Promise<RequestVoteResponse> {
    const request = validateVoteRequest(input)
    if (this.stopped) throw new RaftError('stopped', `Raft node ${this.id} is stopped`)
    if (!this.voters.includes(request.candidateId) || request.candidateId === this.id) {
      return { term: this.currentTerm, voteGranted: false }
    }
    if (request.term < this.currentTerm) return { term: this.currentTerm, voteGranted: false }
    if (request.term > this.currentTerm) {
      await this.stepDown(request.term, null)
      if (this.stopped)
        throw this.fatalError ?? new RaftError('stopped', `Raft node ${this.id} stopped`)
      if (request.term < this.currentTerm) return { term: this.currentTerm, voteGranted: false }
    }

    const ownLastIndex = this.lastLogIndex
    const ownLastTerm = this.termAt(ownLastIndex)
    const upToDate =
      request.lastLogTerm > ownLastTerm ||
      (request.lastLogTerm === ownLastTerm && request.lastLogIndex >= ownLastIndex)
    const canVote =
      (this.votedForValue === null || this.votedForValue === request.candidateId) && upToDate
    if (!canVote) return { term: this.currentTerm, voteGranted: false }

    if (this.votedForValue !== request.candidateId) this.votedForValue = request.candidateId
    this.leaderIdValue = null
    this.resetElectionTimer()
    try {
      await this.persist()
    } catch (error) {
      this.failFatal('storage', error)
      throw this.fatalError ?? new RaftError('storage', 'Raft storage operation failed')
    }
    if (this.stopped)
      throw this.fatalError ?? new RaftError('stopped', `Raft node ${this.id} stopped`)
    if (this.currentTerm !== request.term || this.votedForValue !== request.candidateId) {
      return { term: this.currentTerm, voteGranted: false }
    }
    this.resetElectionTimer()
    return { term: this.currentTerm, voteGranted: true }
  }

  /** Inbound authenticated AppendEntries handler for Raft leaders. */
  async handleAppendEntries(input: AppendEntriesRequest): Promise<AppendEntriesResponse> {
    const request = validateAppendEntriesRequest(input)
    if (this.stopped) throw new RaftError('stopped', `Raft node ${this.id} is stopped`)
    if (!this.voters.includes(request.leaderId) || request.leaderId === this.id) {
      return { term: this.currentTerm, success: false }
    }
    if (request.term < this.currentTerm) return { term: this.currentTerm, success: false }
    if (request.term > this.currentTerm || this.roleValue !== 'follower') {
      await this.stepDown(request.term, request.leaderId)
    } else {
      this.leaderIdValue = request.leaderId
    }
    if (this.stopped)
      throw this.fatalError ?? new RaftError('stopped', `Raft node ${this.id} stopped`)
    if (request.term !== this.currentTerm || this.roleValue !== 'follower') {
      return { term: this.currentTerm, success: false }
    }
    this.resetElectionTimer()

    if (request.prevLogIndex > this.lastLogIndex) {
      return { term: this.currentTerm, success: false, conflictIndex: this.lastLogIndex + 1 }
    }
    if (request.prevLogIndex > 0 && this.termAt(request.prevLogIndex) !== request.prevLogTerm) {
      const conflictTerm = this.termAt(request.prevLogIndex)
      let conflictIndex = request.prevLogIndex
      while (conflictIndex > 1 && this.termAt(conflictIndex - 1) === conflictTerm)
        conflictIndex -= 1
      return { term: this.currentTerm, success: false, conflictIndex }
    }

    let logChanged = false
    for (let position = 0; position < request.entries.length; position += 1) {
      const incoming = request.entries[position]
      if (incoming === undefined) continue
      const existing = this.log[incoming.index - 1]
      if (existing !== undefined) {
        if (existing.term === incoming.term) continue
        this.log.length = incoming.index - 1
        for (let rest = position; rest < request.entries.length; rest += 1) {
          const entry = request.entries[rest]
          if (entry !== undefined) this.log.push(cloneEntry(entry))
        }
        logChanged = true
        break
      }
      this.log.push(cloneEntry(incoming))
      logChanged = true
    }

    const lastNewIndex = request.prevLogIndex + request.entries.length
    const newCommit = Math.min(request.leaderCommit, lastNewIndex)
    let commitAdvanced = false
    if (newCommit > this.commitIndexValue) {
      this.commitIndexValue = newCommit
      commitAdvanced = true
    }

    if (logChanged || commitAdvanced) {
      this.resetElectionTimer()
      try {
        await this.persist()
      } catch (error) {
        this.failFatal('storage', error)
        throw this.fatalError ?? new RaftError('storage', 'Raft storage operation failed')
      }
      if (commitAdvanced) this.kickApply()
    }
    if (this.stopped)
      throw this.fatalError ?? new RaftError('stopped', `Raft node ${this.id} stopped`)
    if (request.term !== this.currentTerm || this.roleValue !== 'follower') {
      return { term: this.currentTerm, success: false }
    }
    if (logChanged) this.resetElectionTimer()
    return { term: this.currentTerm, success: true, matchIndex: lastNewIndex }
  }

  private async doStart(): Promise<void> {
    let loaded: RaftPersistedState | null
    try {
      loaded = await this.storage.load()
    } catch (error) {
      throw new RaftError('storage', 'Raft storage load failed', { cause: error })
    }
    let initial: TState
    try {
      initial = await this.initialState()
    } catch (error) {
      throw new RaftError('apply', 'Raft initialState failed', { cause: error })
    }
    if (this.stopped) throw new RaftError('stopped', `Raft node ${this.id} stopped`)
    this.loadPersistedState(loaded)
    this.stateValue = initial
    this.started = true
    if (this.commitIndexValue > this.lastAppliedValue) {
      this.kickApply()
      if (this.applyingTask !== undefined) await this.applyingTask
    }
    if (this.fatalError !== undefined) throw this.fatalError
    if (this.stopped) throw new RaftError('stopped', `Raft node ${this.id} stopped`)
    this.resetElectionTimer()
  }

  private loadPersistedState(loaded: RaftPersistedState | null): void {
    if (loaded === null) {
      this.currentTerm = 0
      this.votedForValue = null
      this.log = []
      this.durableLogLength = 0
      this.commitIndexValue = 0
      this.lastAppliedValue = 0
      return
    }
    if (!isRecord(loaded))
      throw new RaftError('invalid-state', 'Persisted Raft state must be an object or null')
    const { currentTerm, votedFor, log, commitIndex } = loaded
    if (!isInteger(currentTerm))
      throw new RaftError('invalid-state', 'Persisted Raft currentTerm is invalid')
    if (votedFor !== null && (typeof votedFor !== 'string' || !this.voters.includes(votedFor))) {
      throw new RaftError('invalid-state', 'Persisted Raft votedFor is not a configured voter')
    }
    if (!Array.isArray(log))
      throw new RaftError('invalid-state', 'Persisted Raft log must be an array')
    const parsedLog: LogEntry[] = []
    for (const [position, raw] of log.entries()) {
      const entry = validateEntry(raw, position + 1)
      if (entry.term > currentTerm)
        throw new RaftError('invalid-state', 'Persisted log term exceeds currentTerm')
      parsedLog.push(entry)
    }
    if (!isInteger(commitIndex) || commitIndex > parsedLog.length) {
      throw new RaftError('invalid-state', 'Persisted Raft commitIndex is outside the log')
    }
    this.currentTerm = currentTerm
    this.votedForValue = votedFor
    this.log = parsedLog
    this.durableLogLength = parsedLog.length
    this.commitIndexValue = commitIndex
    this.lastAppliedValue = 0
  }

  private persist(): Promise<void> {
    const snapshot: RaftPersistedState = {
      currentTerm: this.currentTerm,
      votedFor: this.votedForValue,
      log: this.log.map(cloneEntry),
      commitIndex: this.commitIndexValue,
    }
    const next = this.persistChain.then(async () => {
      await this.storage.save(snapshot)
      const grew = snapshot.log.length > this.durableLogLength
      this.durableLogLength = snapshot.log.length
      if (grew && this.roleValue === 'leader' && !this.stopped) {
        for (const peer of this.otherVoters()) this.kickPeer(peer)
      }
    })
    this.persistChain = next.then(
      () => undefined,
      () => undefined,
    )
    return next
  }

  private failFatal(code: 'storage' | 'apply' | 'invalid-state', error: unknown): void {
    if (this.stopped) return
    let wrapped: RaftError
    if (error instanceof RaftError) wrapped = error
    else if (code === 'storage')
      wrapped = new RaftError('storage', 'Raft storage operation failed', { cause: error })
    else if (code === 'apply')
      wrapped = new RaftError('apply', 'Raft apply callback failed', { cause: error })
    else wrapped = new RaftError('invalid-state', 'Raft state is invalid', { cause: error })
    this.fatalError = wrapped
    try {
      this.onError?.(error)
    } catch {
      // An observer error must not hide the original failure.
    }
    this.stopped = true
    this.clearElectionTimer()
    this.clearHeartbeatTimer()
    this.clearLeaseTimer()
    this.abortRpcs()
    this.active = false
    this.roleValue = 'follower'
    this.leaderIdValue = null
    this.rejectAllPending(wrapped)
  }

  private rejectAllPending(error: RaftError): void {
    const pending = [...this.pending.values()]
    this.pending.clear()
    for (const proposal of pending) proposal.reject(error)
  }

  private rejectPendingUncommitted(error: RaftError): void {
    for (const [index, proposal] of [...this.pending]) {
      if (index > this.commitIndexValue) {
        this.pending.delete(index)
        proposal.reject(error)
      }
    }
  }

  private resolveApplied(index: number, entryTerm: number): void {
    const proposal = this.pending.get(index)
    if (proposal === undefined) return
    this.pending.delete(index)
    proposal.resolve({ index, term: entryTerm })
  }

  private kickApply(): void {
    if (this.stopped || !this.started || this.applyingTask !== undefined) return
    this.applyingTask = this.applyLoop().finally(() => {
      this.applyingTask = undefined
      if (!this.stopped && this.started && this.lastAppliedValue < this.commitIndexValue)
        this.kickApply()
    })
  }

  private async applyLoop(): Promise<void> {
    while (!this.stopped && this.lastAppliedValue < this.commitIndexValue) {
      const nextIndex = this.lastAppliedValue + 1
      const entry = this.log[nextIndex - 1]
      if (entry === undefined || entry.index !== nextIndex) {
        this.failFatal(
          'invalid-state',
          new RaftError('invalid-state', 'Committed Raft log entry is missing'),
        )
        return
      }
      if (entry.noop !== true) {
        try {
          const nextState = await this.onApply(this.stateValue, entry)
          this.stateValue = nextState
        } catch (error) {
          this.failFatal('apply', error)
          return
        }
      }
      this.lastAppliedValue = nextIndex
      this.resolveApplied(nextIndex, entry.term)
    }
  }

  private otherVoters(): readonly string[] {
    return this.voters.filter((voter) => voter !== this.id)
  }

  private handoffDelayForCluster(): number {
    return this.voters.length === 1 ? 0 : this.handoffDelayMs
  }

  private termAt(index: number): number {
    if (index <= 0) return 0
    return this.log[index - 1]?.term ?? 0
  }

  private quorumContactAt(now: number): number {
    const times: number[] = [now]
    for (const voter of this.voters) {
      if (voter !== this.id) times.push(this.contacts.get(voter) ?? Number.NEGATIVE_INFINITY)
    }
    times.sort((left, right) => right - left)
    return times[this.quorum - 1] ?? Number.NEGATIVE_INFINITY
  }

  private refreshActivity(now: number): void {
    if (this.stopped || this.roleValue !== 'leader') {
      this.active = false
      this.clearLeaseTimer()
      return
    }
    const leaseExpiresAt = this.quorumContactAt(now) + this.leaseDurationMs
    const handoffAt = this.electedAt + this.handoffDelayForCluster()
    const ready = now >= handoffAt && now < leaseExpiresAt
    if (ready) {
      if (!this.active) {
        this.active = true
        this.leaseEpoch += 1
        this.activeSince = now
      }
    } else if (this.active) {
      this.active = false
      this.rejectPendingUncommitted(
        new RaftError(
          'lease-expired',
          `Leader lease for ${this.id} expired without recent quorum contact`,
        ),
      )
    }
    this.clearLeaseTimer()
    if (ready) {
      this.scheduleLeaseTimer(leaseExpiresAt - now)
    } else if (now < handoffAt && now < leaseExpiresAt) {
      this.scheduleLeaseTimer(handoffAt - now)
    }
  }

  private scheduleLeaseTimer(delayMs: number): void {
    this.clearLeaseTimer()
    if (this.stopped || !Number.isFinite(delayMs) || delayMs < 0) return
    this.leaseTimer = this.clock.setTimeout(
      () => {
        this.leaseTimer = undefined
        if (this.stopped || this.roleValue !== 'leader') return
        this.refreshActivity(this.clock.now())
      },
      Math.max(0, delayMs),
    )
  }

  private scheduleHeartbeat(): void {
    this.clearHeartbeatTimer()
    if (this.stopped || this.roleValue !== 'leader' || !this.started) return
    this.heartbeatTimer = this.clock.setTimeout(() => {
      this.heartbeatTimer = undefined
      if (this.stopped || this.roleValue !== 'leader') return
      this.refreshActivity(this.clock.now())
      for (const peer of this.otherVoters()) this.kickPeer(peer)
      this.scheduleHeartbeat()
    }, this.heartbeatIntervalMs)
  }

  private resetElectionTimer(): void {
    this.clearElectionTimer()
    if (this.stopped || !this.started || this.roleValue === 'leader') return
    const sample = this.random()
    const bounded = Number.isFinite(sample) ? Math.min(Math.max(sample, 0), 0.999999) : 0
    const delayMs = this.electionTimeoutMs + Math.floor(bounded * this.electionTimeoutMs)
    this.electionTimer = this.clock.setTimeout(() => {
      this.electionTimer = undefined
      if (this.stopped || !this.started || this.roleValue === 'leader') return
      void this.startElection()
    }, delayMs)
  }

  private clearElectionTimer(): void {
    if (this.electionTimer !== undefined) {
      this.clock.clearTimeout(this.electionTimer)
      this.electionTimer = undefined
    }
  }

  private clearHeartbeatTimer(): void {
    if (this.heartbeatTimer !== undefined) {
      this.clock.clearTimeout(this.heartbeatTimer)
      this.heartbeatTimer = undefined
    }
  }

  private clearLeaseTimer(): void {
    if (this.leaseTimer !== undefined) {
      this.clock.clearTimeout(this.leaseTimer)
      this.leaseTimer = undefined
    }
  }

  private abortRpcs(): void {
    for (const cancel of [...this.rpcCancels]) cancel()
  }

  private reportError(error: unknown): void {
    try {
      this.onError?.(error)
    } catch {
      // An observer error must not break the Raft loop.
    }
  }

  private callWithTimeout<T>(invoke: (signal: AbortSignal) => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const controller = new AbortController()
      let settled = false
      let timer: unknown
      const finish = (complete: () => void): void => {
        if (settled) return
        settled = true
        if (timer !== undefined) {
          this.clock.clearTimeout(timer)
          timer = undefined
        }
        this.rpcCancels.delete(cancel)
        complete()
      }
      const cancel = (): void => {
        controller.abort()
        finish(() => reject(new RaftError('stopped', `Raft node ${this.id} stopped`)))
      }
      this.rpcCancels.add(cancel)
      timer = this.clock.setTimeout(() => {
        controller.abort()
        finish(() =>
          reject(new RaftError('timeout', `Raft RPC timed out after ${this.rpcTimeoutMs}ms`)),
        )
      }, this.rpcTimeoutMs)
      let operation: Promise<T>
      try {
        operation = Promise.resolve(invoke(controller.signal))
      } catch (error) {
        finish(() => reject(error))
        return
      }
      operation.then(
        (value) => finish(() => resolve(value)),
        (error) => finish(() => reject(error)),
      )
    })
  }

  private async startElection(): Promise<void> {
    if (this.stopped || this.roleValue === 'leader') return
    this.clearElectionTimer()
    this.clearHeartbeatTimer()
    this.clearLeaseTimer()
    this.active = false
    this.roleValue = 'candidate'
    this.leaderIdValue = null
    this.currentTerm += 1
    this.votedForValue = this.id
    this.electionToken += 1
    const token = this.electionToken
    const term = this.currentTerm
    this.electionVotes = new Set([this.id])
    try {
      await this.persist()
    } catch (error) {
      this.failFatal('storage', error)
      return
    }
    if (
      this.stopped ||
      this.roleValue !== 'candidate' ||
      this.currentTerm !== term ||
      this.electionToken !== token
    ) {
      return
    }
    this.resetElectionTimer()
    if (this.quorum === 1) {
      await this.becomeLeader(term, token)
      return
    }
    const lastLogIndex = this.lastLogIndex
    const lastLogTerm = this.termAt(lastLogIndex)
    for (const peer of this.otherVoters()) {
      void this.callWithTimeout((signal) =>
        this.transport.requestVote(
          peer,
          { term, candidateId: this.id, lastLogIndex, lastLogTerm },
          signal,
        ),
      )
        .then((response) => this.onRequestVoteResponse(peer, term, token, response))
        .catch(() => undefined)
    }
  }

  private async onRequestVoteResponse(
    peer: string,
    term: number,
    token: number,
    response: RequestVoteResponse,
  ): Promise<void> {
    if (this.stopped) return
    if (!isVoteResponse(response)) {
      this.reportError(
        new RaftError('invalid-rpc', `Invalid RequestVote response on node ${this.id}`),
      )
      return
    }
    if (response.term > this.currentTerm) {
      await this.stepDown(response.term, null)
      return
    }
    if (this.roleValue !== 'candidate' || this.currentTerm !== term || this.electionToken !== token)
      return
    if (!response.voteGranted) return
    this.electionVotes.add(peer)
    if (this.electionVotes.size >= this.quorum) await this.becomeLeader(term, token)
  }

  private async becomeLeader(term: number, token: number): Promise<void> {
    if (
      this.stopped ||
      this.roleValue !== 'candidate' ||
      this.currentTerm !== term ||
      this.electionToken !== token
    ) {
      return
    }
    this.roleValue = 'leader'
    this.leaderIdValue = this.id
    this.clearElectionTimer()
    this.clearLeaseTimer()
    this.active = false
    this.electedAt = this.clock.now()
    this.peerState.clear()
    this.contacts.clear()
    for (const voter of this.voters) {
      if (voter === this.id) continue
      this.peerState.set(voter, {
        nextIndex: this.lastLogIndex + 1,
        matchIndex: 0,
        dirty: false,
        busy: false,
      })
    }
    for (const voter of this.electionVotes) {
      if (voter !== this.id) this.contacts.set(voter, this.electedAt)
    }

    this.log.push({ index: this.lastLogIndex + 1, term, command: null, noop: true })
    try {
      await this.persist()
    } catch (error) {
      this.failFatal('storage', error)
      return
    }
    if (this.stopped || this.roleValue !== 'leader' || this.currentTerm !== term) return

    this.scheduleHeartbeat()
    this.refreshActivity(this.clock.now())
    if (this.quorum === 1) this.advanceCommit()
    for (const peer of this.otherVoters()) this.kickPeer(peer)
  }

  private async stepDown(newTerm: number, newLeaderId: string | null): Promise<void> {
    if (this.stopped || newTerm < this.currentTerm) return
    const termChanged = newTerm > this.currentTerm
    if (this.roleValue === 'leader') {
      this.rejectPendingUncommitted(
        new RaftError(
          'leadership-lost',
          `Raft node ${this.id} lost leadership in term ${this.currentTerm}`,
        ),
      )
    }
    this.clearHeartbeatTimer()
    this.clearLeaseTimer()
    this.active = false
    if (termChanged) {
      this.currentTerm = newTerm
      this.votedForValue = null
    }
    this.roleValue = 'follower'
    this.leaderIdValue = newLeaderId
    this.peerState.clear()
    this.contacts.clear()
    this.electionVotes.clear()
    this.resetElectionTimer()
    if (termChanged) {
      try {
        await this.persist()
      } catch (error) {
        this.failFatal('storage', error)
      }
    }
  }

  private advanceCommit(): void {
    if (this.roleValue !== 'leader' || this.stopped) return
    let nextCommit = this.commitIndexValue
    for (let index = this.log.length; index > this.commitIndexValue; index -= 1) {
      const entry = this.log[index - 1]
      if (entry === undefined || entry.term !== this.currentTerm) break
      let replicas = index <= this.durableLogLength ? 1 : 0
      for (const peer of this.otherVoters()) {
        if ((this.peerState.get(peer)?.matchIndex ?? 0) >= index) replicas += 1
      }
      if (replicas >= this.quorum) {
        nextCommit = index
        break
      }
    }
    if (nextCommit === this.commitIndexValue) return
    this.commitIndexValue = nextCommit
    void this.persist().catch((error: unknown) => this.failFatal('storage', error))
    this.kickApply()
    for (const peer of this.otherVoters()) this.kickPeer(peer)
  }

  private kickPeer(peer: string): void {
    const state = this.peerState.get(peer)
    if (state === undefined || this.stopped || this.roleValue !== 'leader') return
    state.dirty = true
    if (state.busy) return
    state.busy = true
    void this.pumpPeer(peer, state)
      .catch((error: unknown) => this.reportError(error))
      .finally(() => {
        state.busy = false
      })
  }

  private async pumpPeer(peer: string, state: PeerReplicationState): Promise<void> {
    while (!this.stopped && this.roleValue === 'leader' && state.dirty) {
      state.dirty = false
      const term = this.currentTerm
      const durableLimit = Math.min(this.lastLogIndex, this.durableLogLength)
      const nextIndex = Math.min(state.nextIndex, durableLimit + 1)
      const prevLogIndex = nextIndex - 1
      const request: AppendEntriesRequest = {
        term,
        leaderId: this.id,
        prevLogIndex,
        prevLogTerm: this.termAt(prevLogIndex),
        entries: this.log.slice(
          nextIndex - 1,
          Math.min(nextIndex - 1 + this.maxEntriesPerAppend, durableLimit),
        ),
        leaderCommit: this.commitIndexValue,
      }
      let response: AppendEntriesResponse
      try {
        response = await this.callWithTimeout((signal) =>
          this.transport.appendEntries(peer, request, signal),
        )
      } catch (error) {
        if (error instanceof RaftError && error.code === 'stopped') return
        return
      }
      await this.onAppendEntriesResponse(peer, term, request, response)
    }
  }

  private async onAppendEntriesResponse(
    peer: string,
    sentTerm: number,
    request: AppendEntriesRequest,
    response: AppendEntriesResponse,
  ): Promise<void> {
    if (this.stopped) return
    if (!isAppendEntriesResponse(response)) {
      this.reportError(
        new RaftError('invalid-rpc', `Invalid AppendEntries response on node ${this.id}`),
      )
      return
    }
    if (response.term > this.currentTerm) {
      await this.stepDown(response.term, null)
      return
    }
    if (this.roleValue !== 'leader' || this.currentTerm !== sentTerm) return
    if (response.term < this.currentTerm) return
    const state = this.peerState.get(peer)
    if (state === undefined) return
    const now = this.clock.now()
    this.contacts.set(peer, now)
    if (response.success) {
      const matched = request.prevLogIndex + request.entries.length
      state.matchIndex = Math.max(state.matchIndex, matched)
      state.nextIndex = Math.max(state.nextIndex, state.matchIndex + 1)
      if (Math.min(this.lastLogIndex, this.durableLogLength) > state.matchIndex) state.dirty = true
      this.refreshActivity(now)
      this.advanceCommit()
    } else {
      const fallback = Math.max(1, state.nextIndex - 1)
      const hint = response.conflictIndex ?? fallback
      state.nextIndex = Math.max(1, Math.min(fallback, hint))
      state.dirty = true
      this.refreshActivity(now)
    }
  }
}
