import {
  type BootstrapResult,
  type HindsightAuthority,
  type HindsightClusterSettingsPort,
  type HindsightCredentialStorePort,
  type HindsightCredentialView,
  type HindsightOwnerApprovalHandle,
  type HindsightOwnerApprovalPort,
  type HindsightOwnerApprovalRequest,
  type HindsightOwnerApprovalStatus,
  type HindsightRecoveryResult,
  HindsightSettingsStore,
  HindsightSettingsWorkflow,
  type HindsightStatusSource,
  type HindsightStatusSourceSnapshot,
} from '../lib/index.js'

export const VALID_SETTINGS = {
  schemaVersion: 1,
  enabled: true,
  remote: { url: 'https://github.com/acme/hindsight-memory.git', branch: 'cluster-memory' },
  backup: { scheduleMinutes: 15 },
  llm: { provider: 'deepseek', model: 'deepseek-chat' },
  failover: { absenceTimeoutMs: 300_000 },
  outage: { escalationThresholdMs: 10_800_000 },
}

export class MemorySettingsCluster implements HindsightClusterSettingsPort {
  configured = true
  nodeId = 'pc-1'
  clusterId = 'home'
  entry:
    | {
        namespace: string
        schemaVersion: number
        value: unknown
        revision: number
        updatedAt: number
        updatedBy: string
        proofId: string
      }
    | undefined
  writes: Array<Record<string, unknown>> = []

  constructor(initial?: Record<string, unknown>) {
    if (initial !== undefined) {
      this.entry = {
        namespace: 'hindsight-memory',
        schemaVersion: 1,
        value: initial,
        revision: 1,
        updatedAt: 1000,
        updatedBy: 'pc-1',
        proofId: 'initial-proof',
      }
    }
  }

  status() {
    return { configured: this.configured, clusterId: this.clusterId, nodeId: this.nodeId }
  }

  getPluginSettings<T = unknown>(namespace: string) {
    return this.entry?.namespace === namespace ? (this.entry as T as never) : undefined
  }

  async setPluginSettings(input: {
    namespace: string
    schemaVersion: number
    value: unknown
    expectedRevision: number
    proof: unknown
  }) {
    this.writes.push(input as unknown as Record<string, unknown>)
    this.entry = {
      namespace: input.namespace,
      schemaVersion: input.schemaVersion,
      value: JSON.parse(JSON.stringify(input.value)),
      revision: input.expectedRevision + 1,
      updatedAt: 2000,
      updatedBy: 'pc-1',
      proofId: `proof-${this.writes.length}`,
    }
    return this.entry
  }
}

export class FakeCredentialStore implements HindsightCredentialStorePort {
  readonly values = new Map<'llm' | 'git', string>()
  failWrite = false
  writeGate: Promise<void> | undefined
  writes: Array<'llm' | 'git'> = []

  status(kind: 'llm' | 'git'): HindsightCredentialView {
    const configured = this.values.has(kind)
    return {
      configured,
      writable: true,
      source: configured ? 'local' : 'none',
      ...(configured ? {} : { cause: 'Not configured' }),
    }
  }

  async write(kind: 'llm' | 'git', value: string): Promise<void> {
    this.writes.push(kind)
    if (this.writeGate !== undefined) await this.writeGate
    if (this.failWrite) throw new Error('synthetic credential store failure')
    this.values.set(kind, value)
  }
}

interface FakeApprovalRecord {
  readonly requestId: string
  readonly input: HindsightOwnerApprovalRequest
  state: 'pending' | 'approved' | 'denied' | 'cancelled' | 'expired' | 'failed'
  expiresAt: number
  consumed: boolean
  proof?: { proofId: string }
  error?: { code: string; message: string }
}

export class FakeOwnerBroker implements HindsightOwnerApprovalPort {
  readonly records = new Map<string, FakeApprovalRecord>()
  readonly beginCalls: HindsightOwnerApprovalRequest[] = []
  readonly authorizeCalls: string[] = []
  unavailableCode: string | undefined
  browserCode: string | undefined
  private sequence = 0

  beginApproval(input: HindsightOwnerApprovalRequest): HindsightOwnerApprovalHandle {
    if (this.unavailableCode !== undefined) {
      throw Object.assign(new Error('owner verification is unavailable'), {
        code: this.unavailableCode,
      })
    }
    this.beginCalls.push(JSON.parse(JSON.stringify(input)) as HindsightOwnerApprovalRequest)
    const requestId = `request-${++this.sequence}`
    const expiresAt = Date.now() + 120_000
    this.records.set(requestId, {
      requestId,
      input: JSON.parse(JSON.stringify(input)) as HindsightOwnerApprovalRequest,
      state: 'pending',
      expiresAt,
      consumed: false,
    })
    return {
      requestId,
      url: `http://127.0.0.1:9999/owner?request=${requestId}`,
      expiresAt,
      label: 'Owner laptop',
      action: input.action,
      targetNode: input.targetNode,
    }
  }

  approve(requestId: string): void {
    const record = this.records.get(requestId)
    if (record === undefined)
      throw Object.assign(new Error('unknown request'), { code: 'not-found' })
    record.state = 'approved'
    record.proof = { proofId: `proof-${requestId}` }
  }

  deny(requestId: string): void {
    const record = this.records.get(requestId)
    if (record === undefined)
      throw Object.assign(new Error('unknown request'), { code: 'not-found' })
    record.state = 'denied'
    record.error = { code: 'denied', message: 'The owner denied this request' }
  }

  expire(requestId: string): void {
    const record = this.records.get(requestId)
    if (record === undefined)
      throw Object.assign(new Error('unknown request'), { code: 'not-found' })
    record.state = 'expired'
    record.error = { code: 'timed-out', message: 'Owner approval expired' }
  }

  private view(record: FakeApprovalRecord): HindsightOwnerApprovalStatus {
    return {
      requestId: record.requestId,
      action: record.input.action,
      targetNode: record.input.targetNode,
      state: record.state,
      expiresAt: record.expiresAt,
      label: 'Owner laptop',
      consumed: record.consumed,
      ...(record.error === undefined ? {} : { error: { ...record.error } }),
    }
  }

  getApproval(requestId: string): HindsightOwnerApprovalStatus {
    const record = this.records.get(requestId)
    if (record === undefined)
      throw Object.assign(new Error('owner approval request is unknown'), { code: 'not-found' })
    return this.view(record)
  }

  cancelApproval(requestId: string): HindsightOwnerApprovalStatus {
    const record = this.records.get(requestId)
    if (record === undefined)
      throw Object.assign(new Error('owner approval request is unknown'), { code: 'not-found' })
    if (record.consumed)
      throw Object.assign(new Error('already consumed'), { code: 'proof-replayed' })
    record.state = 'cancelled'
    record.error = { code: 'cancelled', message: 'Owner approval was cancelled' }
    return this.view(record)
  }

  browserUnavailable(
    requestId: string,
    message = 'system browser is not available',
  ): HindsightOwnerApprovalStatus {
    const record = this.records.get(requestId)
    if (record === undefined)
      throw Object.assign(new Error('owner approval request is unknown'), { code: 'not-found' })
    if (this.browserCode !== undefined) {
      throw Object.assign(new Error('browser unavailable'), { code: this.browserCode })
    }
    record.state = 'failed'
    record.error = { code: 'missing-browser', message }
    return this.view(record)
  }

  async authorize<T>(
    requestId: string,
    expectedInput: HindsightOwnerApprovalRequest,
    operation: (proof: unknown) => T | Promise<T>,
  ): Promise<T> {
    this.authorizeCalls.push(requestId)
    const record = this.records.get(requestId)
    if (record === undefined)
      throw Object.assign(new Error('owner approval request is unknown'), { code: 'not-found' })
    if (record.consumed)
      throw Object.assign(new Error('proof was consumed'), { code: 'proof-replayed' })
    if (record.state === 'pending') {
      throw Object.assign(new Error('owner approval is still pending'), {
        code: 'owner-approval-pending',
      })
    }
    if (record.state === 'denied') {
      throw Object.assign(new Error('owner denied'), { code: 'owner-denied' })
    }
    if (record.state === 'cancelled') {
      throw Object.assign(new Error('owner cancelled'), { code: 'owner-approval-cancelled' })
    }
    if (record.state === 'expired') {
      throw Object.assign(new Error('owner approval expired'), { code: 'owner-approval-expired' })
    }
    if (record.state !== 'approved' || record.proof === undefined) {
      throw Object.assign(new Error(record.error?.message ?? 'verification failed'), {
        code: record.error?.code ?? 'owner-verification-failed',
      })
    }
    if (JSON.stringify(expectedInput) !== JSON.stringify(record.input)) {
      throw Object.assign(new Error('owner proof is for another operation'), {
        code: 'binding-mismatch',
      })
    }
    const deferred = expectedInput.action === 'hindsight.settings.update'
    if (!deferred) record.consumed = true
    const result = await operation(record.proof)
    if (deferred) record.consumed = true
    return result
  }
}

export class FakeStatusSource implements HindsightStatusSource {
  snapshot: HindsightStatusSourceSnapshot = {
    state: 'ready',
    ready: true,
    health: 'healthy',
    runtimeVersion: '1.4.1',
    apiVersion: '1.4.1',
    writer: { nodeId: 'pc-1', generation: 2, ownershipMode: 'normal' },
    lastCompleteRemoteGeneration: {
      commit: 'abc123',
      generationId: 'snap-1',
      completedAt: '2026-12-30T10:00:00Z',
      ageMs: 300_000,
    },
    mirror: { commit: 'abc123', inSync: true },
    unpushedCount: 0,
    webhooks: { total: 2, ready: 2, disabled: 0, redactedCount: 2 },
  }
  verifyResult: { ok: boolean; reason?: string } = { ok: true }
  backupResult: HindsightRecoveryResult = { ok: true, queued: true, remoteDurable: false }
  checkResult: HindsightRecoveryResult = { ok: true }
  restoreResult: HindsightRecoveryResult = { ok: true }
  backupGate: Promise<void> | undefined
  backupCalls = 0
  checkCalls = 0
  restoreCalls = 0

  async status(): Promise<HindsightStatusSourceSnapshot> {
    return this.snapshot
  }

  async verifyRepository(): Promise<{ ok: boolean; reason?: string }> {
    return this.verifyResult
  }

  async backupLocal(): Promise<HindsightRecoveryResult> {
    this.backupCalls += 1
    if (this.backupGate !== undefined) await this.backupGate
    return this.backupResult
  }

  async checkRemote(): Promise<HindsightRecoveryResult> {
    this.checkCalls += 1
    return this.checkResult
  }

  async retryRestore(): Promise<HindsightRecoveryResult> {
    this.restoreCalls += 1
    return this.restoreResult
  }
}

export function makeWorkflowHarness(
  rootDir: string,
  options: {
    standalone?: boolean
    owner?: boolean
    initialSettings?: Record<string, unknown>
    result?: 'ready' | 'blocked'
    blockReason?: string
    log?: (line: string) => void
  } = {},
) {
  const authority: HindsightAuthority & { owner: boolean } = {
    standalone: options.standalone === true,
    owner: options.owner ?? true,
    async isOwner() {
      return this.owner
    },
  }
  const cluster =
    options.standalone === true
      ? undefined
      : new MemorySettingsCluster(options.initialSettings ?? VALID_SETTINGS)
  const settingsStore = new HindsightSettingsStore({
    statePath: `${rootDir}/settings.json`,
    ...(cluster === undefined ? {} : { cluster }),
    ownerCheck: () => true,
  })
  const credentials = new FakeCredentialStore()
  const broker = new FakeOwnerBroker()
  const statusSource = new FakeStatusSource()
  if (options.standalone === true) {
    statusSource.snapshot = { state: 'standalone', ready: true, health: 'healthy' }
  }
  const initializeCalls: Array<{
    settings: Record<string, unknown>
    expectedRevision: number
    proof: unknown
  }> = []
  let initializeResult: BootstrapResult =
    options.result === 'blocked'
      ? {
          status: 'blocked',
          code: (options.blockReason ?? 'remote-unavailable') as never,
          reason: 'remote is unavailable; no empty database was opened',
          created: false,
          restored: false,
        }
      : {
          status: 'ready',
          created: false,
          restored: true,
          generationId: 'snap-existing',
        }
  const workflow = new HindsightSettingsWorkflow({
    authority,
    targetNodeId: 'pc-1',
    clusterId: 'home',
    settingsStore,
    credentials,
    ownerApprovals: broker,
    statusSource,
    initializeMemory: async (input) => {
      initializeCalls.push(input as never)
      return initializeResult
    },
    log: options.log ?? (() => undefined),
  })
  return {
    workflow,
    authority,
    cluster,
    settingsStore,
    credentials,
    broker,
    statusSource,
    initializeCalls,
    setInitializeResult(result: BootstrapResult) {
      initializeResult = result
    },
  }
}
