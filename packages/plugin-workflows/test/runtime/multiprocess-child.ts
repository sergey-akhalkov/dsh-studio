import { existsSync } from 'node:fs'
import { appendFile } from 'node:fs/promises'
import {
  type GateRequest,
  preparedDecisionAllows,
  type RuntimeLease,
} from '../../src/host/runtime/contracts.ts'
import { LeaseBusyError, LeaseFenceError, LeaseManager } from '../../src/host/runtime/leases.ts'
import {
  type ProducerFrontier,
  ProjectionExchange,
  ProjectionFrontierError,
  type RequiredProducerFrontier,
} from '../../src/host/runtime/projection-exchange.ts'
import {
  type PreparedProjectionDelta,
  ProjectionStore,
} from '../../src/host/runtime/projections.ts'

const role = process.argv[2] ?? ''
const args = JSON.parse(process.argv[3] ?? '{}') as Record<string, unknown>

const sleep = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, milliseconds))

function send(message: Record<string, unknown>): Promise<void> {
  return new Promise((resolve) => {
    if (process.send === undefined) {
      resolve()
      return
    }
    process.send(message, () => resolve())
  })
}

function requireString(source: Record<string, unknown>, key: string): string {
  const value = source[key]
  if (typeof value !== 'string') throw new Error(`child arg ${key} must be a string`)
  return value
}

function requireNumber(source: Record<string, unknown>, key: string): number {
  const value = source[key]
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`child arg ${key} must be a number`)
  }
  return value
}

function keyFromEnv(): Buffer {
  const keyHex = process.env.WORKFLOWS_TEST_PROJECTION_KEY
  if (keyHex === undefined) throw new Error('missing WORKFLOWS_TEST_PROJECTION_KEY')
  return Buffer.from(keyHex, 'hex')
}

async function contend(): Promise<void> {
  const leaseDir = requireString(args, 'leaseDir')
  const ownerId = requireString(args, 'ownerId')
  const markerFile = requireString(args, 'markerFile')
  const ttlMs = requireNumber(args, 'ttlMs')
  const manager = new LeaseManager(leaseDir, ownerId, { ttlMs })
  const releaseWaiters = new Map<number, () => void>()
  process.on('message', (raw: unknown) => {
    if (typeof raw !== 'object' || raw === null) return
    const message = raw as Record<string, unknown>
    if (message.type === 'release' && typeof message.round === 'number') {
      releaseWaiters.get(message.round)?.()
      releaseWaiters.delete(message.round)
      return
    }
    if (message.type !== 'round' || typeof message.round !== 'number') return
    const round = message.round
    void (async () => {
      const lease = await manager.acquire()
      if (lease === undefined) {
        await send({ type: 'result', round, won: false, ownerId, pid: process.pid })
        return
      }
      let committed = false
      await manager.withFence(lease, async () => {
        await sleep(5)
        await appendFile(markerFile, `${String(round)}:${ownerId}:${String(lease.epoch)}\n`, 'utf8')
        committed = true
      })
      let signalRelease: (() => void) | undefined
      const releaseGate = new Promise<void>((resolve) => {
        signalRelease = resolve
      })
      releaseWaiters.set(round, () => signalRelease?.())
      await send({
        type: 'result',
        round,
        won: true,
        ownerId,
        epoch: lease.epoch,
        committed,
        pid: process.pid,
      })
      await releaseGate
      const released = await manager.release(lease)
      await send({ type: 'released', round, released, ownerId, pid: process.pid })
    })().catch(async (error: unknown) => {
      await send({
        type: 'child-error',
        round,
        message: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
      })
    })
  })
  await send({ type: 'ready', pid: process.pid, ownerId })
}

async function paused(): Promise<void> {
  const leaseDir = requireString(args, 'leaseDir')
  const ownerId = requireString(args, 'ownerId')
  const resumeFile = requireString(args, 'resumeFile')
  const markerFile = requireString(args, 'markerFile')
  const ttlMs = requireNumber(args, 'ttlMs')
  const manager = new LeaseManager(leaseDir, ownerId, { ttlMs })
  const lease = await manager.acquire()
  if (lease === undefined) throw new Error('paused owner could not acquire lease')
  await send({ type: 'acquired', lease })
  // Block the JS thread while staying alive, like a frozen/resumed owner process.
  const waitView = new Int32Array(new SharedArrayBuffer(4))
  const deadline = Date.now() + 15_000
  while (!existsSync(resumeFile) && Date.now() < deadline) {
    Atomics.wait(waitView, 0, 0, 10)
  }
  const verify = await manager.verifyFence(lease)
  const current = await manager.isCurrent(lease)
  const renewed = await manager.renew(lease)
  let fenceErrorName: string | null = null
  let fenceIsLeaseFenceError = false
  let mutated = false
  try {
    await manager.withFence(lease, async () => {
      mutated = true
      await appendFile(markerFile, `stale:${ownerId}:${String(lease.epoch)}\n`, 'utf8')
    })
  } catch (error) {
    fenceErrorName = error instanceof Error ? error.name : 'unknown'
    fenceIsLeaseFenceError = error instanceof LeaseFenceError
  }
  const released = await manager.release(lease)
  await send({
    type: 'resumed',
    lease,
    verify,
    current,
    renewed: renewed ?? null,
    fenceErrorName,
    fenceIsLeaseFenceError,
    mutated,
    released,
  })
  process.disconnect()
}

async function successor(): Promise<void> {
  const leaseDir = requireString(args, 'leaseDir')
  const ownerId = requireString(args, 'ownerId')
  const markerFile = requireString(args, 'markerFile')
  const ttlMs = requireNumber(args, 'ttlMs')
  const manager = new LeaseManager(leaseDir, ownerId, { ttlMs })
  const deadline = Date.now() + 10_000
  let candidate: RuntimeLease | undefined
  while (Date.now() < deadline) {
    candidate = await manager.acquire()
    if (candidate !== undefined) break
    await sleep(10)
  }
  if (candidate === undefined) throw new Error('successor could not acquire lease')
  const lease = candidate
  await manager.withFence(lease, async () => {
    await appendFile(markerFile, `committed:${ownerId}:${String(lease.epoch)}\n`, 'utf8')
  })
  await send({ type: 'successor-committed', lease })
  const released = await manager.release(lease)
  await send({ type: 'successor-released', released })
  process.disconnect()
}

async function lockHolder(): Promise<void> {
  const leaseDir = requireString(args, 'leaseDir')
  const ownerId = requireString(args, 'ownerId')
  const markerFile = requireString(args, 'markerFile')
  const ttlMs = requireNumber(args, 'ttlMs')
  const manager = new LeaseManager(leaseDir, ownerId, { ttlMs })
  let releaseLock: (() => void) | undefined
  const lockGate = new Promise<void>((resolve) => {
    releaseLock = resolve
  })
  let releaseLease: (() => void) | undefined
  const leaseGate = new Promise<void>((resolve) => {
    releaseLease = resolve
  })
  process.on('message', (raw: unknown) => {
    if (typeof raw !== 'object' || raw === null) return
    const message = raw as Record<string, unknown>
    if (message.type === 'release-lock') releaseLock?.()
    if (message.type === 'release-lease') releaseLease?.()
  })
  const lease = await manager.acquire()
  if (lease === undefined) throw new Error('lock holder could not acquire lease')
  await send({ type: 'acquired', lease })
  await manager.withFence(lease, async () => {
    await send({ type: 'lock-held', lease })
    await lockGate
    await appendFile(markerFile, `holder:${ownerId}:${String(lease.epoch)}\n`, 'utf8')
  })
  await send({ type: 'lock-released', lease })
  await leaseGate
  const released = await manager.release(lease)
  await send({ type: 'done', released })
  process.disconnect()
}

async function busyContender(): Promise<void> {
  const leaseDir = requireString(args, 'leaseDir')
  const ownerId = requireString(args, 'ownerId')
  const markerFile = requireString(args, 'markerFile')
  const ttlMs = requireNumber(args, 'ttlMs')
  const lockWaitMs = requireNumber(args, 'lockWaitMs')
  const maxAttempts = requireNumber(args, 'maxAttempts')
  const manager = new LeaseManager(leaseDir, ownerId, { ttlMs, lockWaitMs })
  let lease: RuntimeLease | undefined
  const readDeadline = Date.now() + 2000
  while (lease === undefined && Date.now() < readDeadline) {
    lease = await manager.read()
    if (lease === undefined) await sleep(5)
  }
  if (lease === undefined) throw new Error('contender could not read holder lease')
  const candidate = lease
  let busyCount = 0
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const started = Date.now()
    try {
      const result = await manager.withFence(candidate, async () => {
        await appendFile(markerFile, `contender:${ownerId}:${String(candidate.epoch)}\n`, 'utf8')
        return 'contender-committed'
      })
      await send({
        type: 'contender-done',
        busyCount,
        result,
        lease: candidate,
        pid: process.pid,
      })
      process.disconnect()
      return
    } catch (error) {
      if (error instanceof LeaseBusyError) {
        busyCount += 1
        if (busyCount === 1) {
          await send({
            type: 'lock-busy',
            retryable: error.retryable,
            elapsedMs: Date.now() - started,
            pid: process.pid,
          })
        }
        await sleep(40)
        continue
      }
      throw error
    }
  }
  throw new Error('contender exhausted busy-lock retries')
}

async function acquireProbe(): Promise<void> {
  const leaseDir = requireString(args, 'leaseDir')
  const ownerId = requireString(args, 'ownerId')
  const ttlMs = requireNumber(args, 'ttlMs')
  const manager = new LeaseManager(leaseDir, ownerId, { ttlMs })
  process.on('message', (raw: unknown) => {
    if (typeof raw !== 'object' || raw === null) return
    if ((raw as Record<string, unknown>).type !== 'retry-acquire') return
    void (async () => {
      const second = await manager.acquire()
      await send({
        type: 'probe-second',
        lease: second ?? null,
        acquired: second !== undefined,
        pid: process.pid,
      })
      process.disconnect()
    })().catch(async (error: unknown) => {
      await send({
        type: 'child-error',
        message: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
      })
      process.disconnect()
    })
  })
  const started = Date.now()
  const first = await manager.acquire()
  await send({
    type: 'probe-first',
    acquired: first !== undefined,
    elapsedMs: Date.now() - started,
    pid: process.pid,
  })
}

async function publishProjection(): Promise<void> {
  const directory = requireString(args, 'directory')
  const workspaceId = requireString(args, 'workspaceId')
  const publisherId = requireString(args, 'publisherId')
  const publisherEpoch = requireNumber(args, 'publisherEpoch')
  const generation = requireNumber(args, 'generation')
  const frontiers = args.frontiers as readonly ProducerFrontier[]
  const delta = args.delta as PreparedProjectionDelta
  const publishedAt = args.publishedAt
  const exchange = new ProjectionExchange({
    directory,
    workspaceId,
    hmacKey: keyFromEnv(),
  })
  const signed = await exchange.publish({
    publisherId,
    publisherEpoch,
    generation,
    frontiers,
    delta,
    ...(typeof publishedAt === 'number' ? { publishedAt } : {}),
  })
  await send({
    type: 'published',
    publisherEpoch: signed.publisherEpoch,
    generation: signed.generation,
    hmac: signed.hmac,
    workspaceId: signed.workspaceId,
    pid: process.pid,
  })
  process.disconnect()
}

async function consumeProjection(): Promise<void> {
  const directory = requireString(args, 'directory')
  const workspaceId = requireString(args, 'workspaceId')
  const request = args.request as GateRequest
  const requiredFrontiers = Array.isArray(args.requiredFrontiers)
    ? (args.requiredFrontiers as readonly RequiredProducerFrontier[])
    : undefined
  const minimumPublisherEpoch =
    typeof args.minimumPublisherEpoch === 'number' ? args.minimumPublisherEpoch : undefined
  const expectedPublisherId =
    typeof args.expectedPublisherId === 'string' ? args.expectedPublisherId : undefined
  const exchange = new ProjectionExchange({
    directory,
    workspaceId,
    hmacKey: keyFromEnv(),
  })
  const store = new ProjectionStore()
  try {
    const document = await exchange.accept({
      projections: store,
      ...(requiredFrontiers === undefined ? {} : { requiredFrontiers }),
      ...(minimumPublisherEpoch === undefined ? {} : { minimumPublisherEpoch }),
      ...(expectedPublisherId === undefined ? {} : { expectedPublisherId }),
    })
    const decision = store.lookupDecision(workspaceId, request)
    await send({
      type: 'consumed',
      ok: true,
      publisherEpoch: document.publisherEpoch,
      generation: document.generation,
      allowed: preparedDecisionAllows(decision, request),
      decision: decision ?? null,
      pid: process.pid,
    })
  } catch (error) {
    const decision = store.lookupDecision(workspaceId, request)
    await send({
      type: 'consumed',
      ok: false,
      errorName: error instanceof Error ? error.name : 'Error',
      errorMessage: error instanceof Error ? error.message : String(error),
      gaps: error instanceof ProjectionFrontierError ? error.gaps : [],
      allowed: preparedDecisionAllows(decision, request),
      decision: decision ?? null,
      pid: process.pid,
    })
  }
  process.disconnect()
}

async function main(): Promise<void> {
  switch (role) {
    case 'contend':
      await contend()
      return
    case 'paused':
      await paused()
      return
    case 'successor':
      await successor()
      return
    case 'lock-holder':
      await lockHolder()
      return
    case 'busy-contender':
      await busyContender()
      return
    case 'acquire-probe':
      await acquireProbe()
      return
    case 'publish-projection':
      await publishProjection()
      return
    case 'consume-projection':
      await consumeProjection()
      return
    default:
      throw new Error(`unknown child role: ${role}`)
  }
}

void main().catch(async (error: unknown) => {
  await send({
    type: 'child-error',
    role,
    message: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
  })
  process.exitCode = 1
  process.disconnect?.()
})
