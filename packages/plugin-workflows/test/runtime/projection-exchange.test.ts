import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import {
  type DecisionBoundaries,
  type GateRequest,
  type PreparedDecision,
  preparedDecisionAllows,
} from '../../src/host/runtime/contracts.ts'
import {
  type ProducerFrontier,
  ProjectionExchange,
  ProjectionFrontierError,
  ProjectionIntegrityError,
  ProjectionStaleError,
  signProjection,
  validateProducerFrontiers,
  verifySignedProjection,
} from '../../src/host/runtime/projection-exchange.ts'
import {
  type PreparedProjectionDelta,
  ProjectionStore,
} from '../../src/host/runtime/projections.ts'
import {
  bundleRuntimeChild,
  spawnRuntimeChild,
  stopRuntimeChildren,
} from './multiprocess-harness.ts'

const workspaceId = 'ws-exchange'
const key = Buffer.from('0123456789abcdef0123456789abcdef', 'utf8')
const keyEnv = { WORKFLOWS_TEST_PROJECTION_KEY: key.toString('hex') }
const boundaries: DecisionBoundaries = {
  runtimeEpoch: 2,
  workspaceGeneration: 1,
  definitionsRevision: 'defs-1',
  storeRevision: 'store-1',
  changeRevision: 'change-1',
  evidenceRevision: 'evidence-1',
  ownerFrontier: 1,
  evaluatedThrough: 5,
}
const decision: PreparedDecision = {
  scopeId: 'scope-1',
  operation: 'workflows-start',
  verdict: 'ALLOW',
  reason: 'ready',
  boundaries,
  operationFingerprint: 'op-1',
  expiresAt: 10_000,
  authorizationId: 'auth-1',
}
const request: GateRequest = {
  scopeId: 'scope-1',
  operation: 'workflows-start',
  operationFingerprint: 'op-1',
  boundaries,
  now: 1000,
}

let bundleDir = ''
let childBundle = ''
const directories: string[] = []

async function tempDir(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'workflows-projection-exchange-'))
  directories.push(directory)
  return directory
}

function frontier(producerId: string, sequence: number, producerEpoch = 1): ProducerFrontier {
  return { producerId, producerEpoch, sequence }
}

function delta(overrides: Partial<PreparedProjectionDelta> = {}): PreparedProjectionDelta {
  return {
    workspaceId,
    runtimeEpoch: 2,
    generation: 1,
    evaluatedThrough: 5,
    definitionsRevision: 'defs-1',
    storeRevision: 'store-1',
    definitionsState: { state: 'ready', revision: 'defs-1' },
    decisions: [decision],
    ...overrides,
  }
}

function allowed(store: ProjectionStore): boolean {
  return preparedDecisionAllows(store.lookupDecision(workspaceId, request), request)
}

beforeAll(async () => {
  bundleDir = await mkdtemp(join(tmpdir(), 'workflows-projection-exchange-bundle-'))
  childBundle = await bundleRuntimeChild(bundleDir)
})

afterEach(async () => {
  await stopRuntimeChildren()
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  )
})

afterAll(async () => {
  await stopRuntimeChildren()
  if (bundleDir !== '') await rm(bundleDir, { recursive: true, force: true })
})

describe('signed projection exchange', () => {
  it('publishes signed projections across processes and rejects tampered, unsigned or foreign-signed files', async () => {
    const directory = await tempDir()
    const exchange = new ProjectionExchange({ directory, workspaceId, hmacKey: key })
    const publisher = spawnRuntimeChild(
      childBundle,
      'publish-projection',
      {
        directory,
        workspaceId,
        publisherId: 'owner-a',
        publisherEpoch: 1,
        generation: 1,
        frontiers: [frontier('host-a', 3)],
        delta: delta({ generation: 1 }),
        publishedAt: 5000,
      },
      keyEnv,
    )
    const published = await publisher.waitFor((message) => message.type === 'published')
    expect(published).toMatchObject({ publisherEpoch: 1, generation: 1, workspaceId })
    expect(String(published.hmac)).toMatch(/^[a-f0-9]{64}$/)

    const consumer = spawnRuntimeChild(
      childBundle,
      'consume-projection',
      {
        directory,
        workspaceId,
        request,
        requiredFrontiers: [frontier('host-a', 3)],
        minimumPublisherEpoch: 1,
        expectedPublisherId: 'owner-a',
      },
      keyEnv,
    )
    const consumed = await consumer.waitFor((message) => message.type === 'consumed')
    expect(consumed).toMatchObject({
      ok: true,
      allowed: true,
      publisherEpoch: 1,
      generation: 1,
    })

    const store = new ProjectionStore()
    const accepted = await exchange.accept({
      projections: store,
      requiredFrontiers: [frontier('host-a', 3)],
    })
    expect(accepted.frontiers).toEqual([frontier('host-a', 3)])
    expect(allowed(store)).toBe(true)

    const original = await readFile(exchange.path, 'utf8')
    const body = await exchange.read()
    if (body === undefined) throw new Error('expected projection body')
    const tampered = JSON.parse(original) as Record<string, unknown>
    const originalDelta = tampered.delta as Record<string, unknown>
    tampered.delta = { ...originalDelta, evaluatedThrough: 99 }
    await writeFile(exchange.path, JSON.stringify(tampered), 'utf8')
    const tamperedConsumer = spawnRuntimeChild(
      childBundle,
      'consume-projection',
      { directory, workspaceId, request, requiredFrontiers: [frontier('host-a', 3)] },
      keyEnv,
    )
    expect(await tamperedConsumer.waitFor((message) => message.type === 'consumed')).toMatchObject({
      ok: false,
      errorName: 'ProjectionIntegrityError',
      allowed: false,
    })
    await expect(exchange.accept({ projections: store })).rejects.toBeInstanceOf(
      ProjectionIntegrityError,
    )
    expect(allowed(store)).toBe(false)

    const unsigned = JSON.parse(original) as Record<string, unknown>
    delete unsigned.hmac
    await writeFile(exchange.path, JSON.stringify(unsigned), 'utf8')
    expect(() => verifySignedProjection(unsigned, key)).toThrow(ProjectionIntegrityError)
    await expect(exchange.accept({ projections: store })).rejects.toBeInstanceOf(
      ProjectionIntegrityError,
    )

    const foreignKey = Buffer.alloc(32, 0x11)
    const foreignSigned = signProjection(body, foreignKey)
    await writeFile(exchange.path, JSON.stringify(foreignSigned), 'utf8')
    expect(() => verifySignedProjection(foreignSigned, key)).toThrow(ProjectionIntegrityError)
    await expect(exchange.accept({ projections: store })).rejects.toBeInstanceOf(
      ProjectionIntegrityError,
    )
    expect(allowed(store)).toBe(false)
  })

  it('rejects stale epochs, frontier regressions and required gaps, blocking authority', async () => {
    const directory = await tempDir()
    const exchange = new ProjectionExchange({ directory, workspaceId, hmacKey: key })
    const store = new ProjectionStore()

    await exchange.publish({
      publisherId: 'owner-a',
      publisherEpoch: 1,
      generation: 1,
      publishedAt: 1000,
      frontiers: [frontier('host-a', 3), frontier('host-b', 2)],
      delta: delta({ generation: 1 }),
    })
    const savedGen1 = await readFile(exchange.path, 'utf8')
    await exchange.accept({ projections: store, requiredFrontiers: [frontier('host-a', 3)] })
    expect(allowed(store)).toBe(true)

    await exchange.publish({
      publisherId: 'owner-a',
      publisherEpoch: 1,
      generation: 2,
      publishedAt: 2000,
      frontiers: [frontier('host-a', 3), frontier('host-b', 4)],
      delta: delta({ generation: 2, evaluatedThrough: 6 }),
    })
    await exchange.accept({ projections: store, requiredFrontiers: [frontier('host-b', 4)] })
    expect(allowed(store)).toBe(true)

    await exchange.publish({
      publisherId: 'owner-a',
      publisherEpoch: 1,
      generation: 3,
      publishedAt: 3000,
      frontiers: [frontier('host-a', 3), frontier('host-b', 3)],
      delta: delta({ generation: 3, evaluatedThrough: 6 }),
    })
    const regression = await exchange
      .accept({ projections: store, requiredFrontiers: [frontier('host-b', 3)] })
      .then(
        () => undefined,
        (error: unknown) => error,
      )
    expect(regression).toBeInstanceOf(ProjectionFrontierError)
    expect((regression as ProjectionFrontierError).gaps).toContain('host-b:sequence-regression')
    expect(allowed(store)).toBe(false)

    await exchange.publish({
      publisherId: 'owner-a',
      publisherEpoch: 1,
      generation: 4,
      publishedAt: 4000,
      fullSync: true,
      frontiers: [frontier('host-a', 3), frontier('host-b', 4)],
      delta: delta({ generation: 4, evaluatedThrough: 6 }),
    })
    await exchange.accept({ projections: store })
    expect(allowed(store)).toBe(true)

    await exchange.publish({
      publisherId: 'owner-a',
      publisherEpoch: 1,
      generation: 5,
      publishedAt: 5000,
      frontiers: [frontier('host-a', 3), frontier('host-b', 4)],
      delta: delta({ generation: 5, evaluatedThrough: 6 }),
    })
    const gap = await exchange
      .accept({ projections: store, requiredFrontiers: [frontier('host-b', 5)] })
      .then(
        () => undefined,
        (error: unknown) => error,
      )
    expect(gap).toBeInstanceOf(ProjectionFrontierError)
    expect((gap as ProjectionFrontierError).gaps).toContain('host-b:sequence-gap')
    expect(allowed(store)).toBe(false)

    const gapConsumer = spawnRuntimeChild(
      childBundle,
      'consume-projection',
      {
        directory,
        workspaceId,
        request,
        requiredFrontiers: [frontier('host-b', 5)],
      },
      keyEnv,
    )
    expect(await gapConsumer.waitFor((message) => message.type === 'consumed')).toMatchObject({
      ok: false,
      errorName: 'ProjectionFrontierError',
      gaps: ['host-b:sequence-gap'],
      allowed: false,
    })

    await exchange.publish({
      publisherId: 'owner-b',
      publisherEpoch: 2,
      generation: 1,
      publishedAt: 6000,
      fullSync: true,
      frontiers: [frontier('host-a', 3), frontier('host-b', 2)],
      delta: delta({ generation: 6, evaluatedThrough: 6 }),
    })
    const epochRegression = await exchange.accept({ projections: store }).then(
      () => undefined,
      (error: unknown) => error,
    )
    expect(epochRegression).toBeInstanceOf(ProjectionFrontierError)
    expect((epochRegression as ProjectionFrontierError).gaps).toContain(
      'host-b:sequence-regression',
    )

    await exchange.publish({
      publisherId: 'owner-b',
      publisherEpoch: 2,
      generation: 2,
      publishedAt: 7000,
      fullSync: true,
      frontiers: [frontier('host-a', 4), frontier('host-b', 4)],
      delta: delta({ generation: 20, evaluatedThrough: 6 }),
    })
    await exchange.accept({
      projections: store,
      minimumPublisherEpoch: 2,
      expectedPublisherId: 'owner-b',
    })
    expect(allowed(store)).toBe(true)

    await writeFile(exchange.path, savedGen1, 'utf8')
    const stale = await exchange.accept({ projections: store, minimumPublisherEpoch: 2 }).then(
      () => undefined,
      (error: unknown) => error,
    )
    expect(stale).toBeInstanceOf(ProjectionStaleError)
    expect(allowed(store)).toBe(false)

    const staleConsumer = spawnRuntimeChild(
      childBundle,
      'consume-projection',
      { directory, workspaceId, request, minimumPublisherEpoch: 2 },
      keyEnv,
    )
    expect(await staleConsumer.waitFor((message) => message.type === 'consumed')).toMatchObject({
      ok: false,
      errorName: 'ProjectionStaleError',
      allowed: false,
    })
  })

  it('rejects replayed generations from the same publisher epoch', async () => {
    const directory = await tempDir()
    const exchange = new ProjectionExchange({ directory, workspaceId, hmacKey: key })
    const store = new ProjectionStore()
    await exchange.publish({
      publisherId: 'owner-a',
      publisherEpoch: 1,
      generation: 2,
      publishedAt: 1000,
      frontiers: [frontier('host-a', 3)],
      delta: delta({ generation: 1 }),
    })
    const savedGen2 = await readFile(exchange.path, 'utf8')
    await exchange.accept({ projections: store })
    expect(allowed(store)).toBe(true)
    await exchange.publish({
      publisherId: 'owner-a',
      publisherEpoch: 1,
      generation: 3,
      publishedAt: 2000,
      frontiers: [frontier('host-a', 4)],
      delta: delta({ generation: 2 }),
    })
    await exchange.accept({ projections: store })
    expect(allowed(store)).toBe(true)

    await writeFile(exchange.path, savedGen2, 'utf8')
    const replay = await exchange.accept({ projections: store }).then(
      () => undefined,
      (error: unknown) => error,
    )
    expect(replay).toBeInstanceOf(ProjectionStaleError)
    expect(allowed(store)).toBe(false)
  })

  it('rejects generation gaps until a full synchronization replaces older decisions', async () => {
    const directory = await tempDir()
    const exchange = new ProjectionExchange({ directory, workspaceId, hmacKey: key })
    const store = new ProjectionStore()
    await exchange.publish({
      publisherId: 'owner-a',
      publisherEpoch: 1,
      generation: 1,
      publishedAt: 1000,
      frontiers: [frontier('host-a', 3)],
      delta: delta({ generation: 1 }),
    })
    await exchange.accept({ projections: store })
    expect(allowed(store)).toBe(true)

    // Generation 2 is missing and could have revoked the ALLOW, so generation 3 cannot apply.
    await exchange.publish({
      publisherId: 'owner-a',
      publisherEpoch: 1,
      generation: 3,
      publishedAt: 2000,
      frontiers: [frontier('host-a', 4)],
      delta: delta({ generation: 2, evaluatedThrough: 6, decisions: [] }),
    })
    const gap = await exchange.accept({ projections: store }).then(
      () => undefined,
      (error: unknown) => error,
    )
    expect(gap).toBeInstanceOf(ProjectionStaleError)
    expect(gap instanceof Error ? gap.message : '').toContain('generation gap')
    expect(allowed(store)).toBe(false)
    expect(store.snapshot(workspaceId).decisions).toHaveLength(0)

    // A full snapshot skipping generations is accepted and contains only its own decisions.
    const replacement: PreparedDecision = {
      ...decision,
      scopeId: 'scope-2',
      operationFingerprint: 'op-2',
    }
    const replacementRequest: GateRequest = {
      ...request,
      scopeId: 'scope-2',
      operationFingerprint: 'op-2',
    }
    await exchange.publish({
      publisherId: 'owner-a',
      publisherEpoch: 1,
      generation: 4,
      publishedAt: 3000,
      frontiers: [frontier('host-a', 5)],
      delta: delta({ generation: 10, evaluatedThrough: 6, decisions: [replacement] }),
      fullSync: true,
    })
    await exchange.accept({ projections: store })
    expect(allowed(store)).toBe(false)
    expect(
      preparedDecisionAllows(
        store.lookupDecision(workspaceId, replacementRequest),
        replacementRequest,
      ),
    ).toBe(true)
    expect(store.snapshot(workspaceId).decisions).toHaveLength(1)

    // Deltas after the full snapshot must continue contiguously.
    await exchange.publish({
      publisherId: 'owner-a',
      publisherEpoch: 1,
      generation: 5,
      publishedAt: 4000,
      frontiers: [frontier('host-a', 6)],
      delta: delta({ generation: 11, evaluatedThrough: 6, decisions: [] }),
    })
    await exchange.accept({ projections: store })
    expect(exchange.accepted?.generation).toBe(5)

    // A new publisher epoch also requires a full sync before it can carry authority.
    await exchange.publish({
      publisherId: 'owner-b',
      publisherEpoch: 2,
      generation: 1,
      publishedAt: 5000,
      frontiers: [frontier('host-a', 7)],
      delta: delta({ generation: 12, evaluatedThrough: 6, decisions: [] }),
    })
    const epochGap = await exchange.accept({ projections: store }).then(
      () => undefined,
      (error: unknown) => error,
    )
    expect(epochGap).toBeInstanceOf(ProjectionStaleError)
    expect(
      preparedDecisionAllows(
        store.lookupDecision(workspaceId, replacementRequest),
        replacementRequest,
      ),
    ).toBe(false)
    await exchange.publish({
      publisherId: 'owner-b',
      publisherEpoch: 2,
      generation: 1,
      publishedAt: 6000,
      frontiers: [frontier('host-a', 7)],
      delta: delta({ generation: 20, evaluatedThrough: 6, decisions: [] }),
      fullSync: true,
    })
    await exchange.accept({ projections: store })
    expect(store.snapshot(workspaceId).decisions).toHaveLength(0)
  })

  it('requires full sync for a fresh exchange over an existing store and compensates cleared generation', async () => {
    const directory = await tempDir()
    const exchange = new ProjectionExchange({ directory, workspaceId, hmacKey: key })
    const store = new ProjectionStore()
    await exchange.publish({
      publisherId: 'owner-a',
      publisherEpoch: 1,
      generation: 1,
      publishedAt: 1000,
      frontiers: [frontier('host-a', 3)],
      delta: delta({ generation: 1 }),
    })
    await exchange.accept({ projections: store })
    expect(allowed(store)).toBe(true)

    // A new exchange instance has no confirmed position for the existing non-empty store.
    const fresh = new ProjectionExchange({ directory, workspaceId, hmacKey: key })
    await exchange.publish({
      publisherId: 'owner-a',
      publisherEpoch: 1,
      generation: 2,
      publishedAt: 2000,
      frontiers: [frontier('host-a', 4)],
      delta: delta({ generation: 2, evaluatedThrough: 6, decisions: [] }),
    })
    const rejected = await fresh.accept({ projections: store }).then(
      () => undefined,
      (error: unknown) => error,
    )
    expect(rejected).toBeInstanceOf(ProjectionStaleError)
    expect(rejected instanceof Error ? rejected.message : '').toContain('full synchronization')
    expect(allowed(store)).toBe(false)
    expect(store.snapshot(workspaceId).decisions).toHaveLength(0)

    // A full sync after the rejection still applies at the expected store generation.
    await exchange.publish({
      publisherId: 'owner-a',
      publisherEpoch: 1,
      generation: 3,
      publishedAt: 3000,
      frontiers: [frontier('host-a', 5)],
      delta: delta({ generation: 2, evaluatedThrough: 6, decisions: [] }),
      fullSync: true,
    })
    await fresh.accept({ projections: store })
    expect(fresh.accepted?.generation).toBe(3)
    expect(allowed(store)).toBe(false)
    expect(store.snapshot(workspaceId).decisions).toHaveLength(0)

    // Direct full sync over a non-empty store accepts the same generation the store had.
    const seedDirectory = await tempDir()
    const seed = new ProjectionExchange({
      directory: seedDirectory,
      workspaceId,
      hmacKey: key,
    })
    const store2 = new ProjectionStore()
    await seed.publish({
      publisherId: 'owner-a',
      publisherEpoch: 1,
      generation: 1,
      publishedAt: 1000,
      frontiers: [frontier('host-a', 3)],
      delta: delta({ generation: 1 }),
    })
    await seed.accept({ projections: store2 })
    expect(allowed(store2)).toBe(true)
    const replacement: PreparedDecision = {
      ...decision,
      scopeId: 'scope-2',
      operationFingerprint: 'op-2',
    }
    const replacementRequest: GateRequest = {
      ...request,
      scopeId: 'scope-2',
      operationFingerprint: 'op-2',
    }
    await seed.publish({
      publisherId: 'owner-a',
      publisherEpoch: 1,
      generation: 2,
      publishedAt: 4000,
      frontiers: [frontier('host-a', 4)],
      delta: delta({ generation: 1, evaluatedThrough: 5, decisions: [replacement] }),
      fullSync: true,
    })
    const direct = new ProjectionExchange({
      directory: seedDirectory,
      workspaceId,
      hmacKey: key,
    })
    await direct.accept({ projections: store2 })
    expect(allowed(store2)).toBe(false)
    expect(
      preparedDecisionAllows(
        store2.lookupDecision(workspaceId, replacementRequest),
        replacementRequest,
      ),
    ).toBe(true)
    expect(store2.snapshot(workspaceId).decisions).toHaveLength(1)
  })

  it('validates required producer frontiers conservatively', () => {
    const frontiers = [frontier('host-a', 5), frontier('host-b', 2)]
    expect(
      validateProducerFrontiers(frontiers, [frontier('host-a', 5), frontier('host-b', 2)]),
    ).toEqual({ ok: true, gaps: [] })
    expect(validateProducerFrontiers(frontiers, [frontier('host-a', 6)]).gaps).toEqual([
      'host-a:sequence-gap',
    ])
    expect(validateProducerFrontiers(frontiers, [frontier('host-c', 1)]).gaps).toEqual([
      'host-c:missing',
    ])
    expect(validateProducerFrontiers(frontiers, [frontier('host-a', 1, 2)]).gaps).toEqual([
      'host-a:stale-epoch',
    ])
    expect(
      validateProducerFrontiers([frontier('host-a', 1, 2)], [frontier('host-a', 5, 1)]).gaps,
    ).toEqual(['host-a:epoch-unconfirmed'])
    const previous = new Map([
      ['host-a', frontier('host-a', 5)],
      ['host-b', frontier('host-b', 2)],
    ])
    expect(validateProducerFrontiers(frontiers, [], previous)).toEqual({ ok: true, gaps: [] })
    expect(
      validateProducerFrontiers([frontier('host-a', 4), frontier('host-b', 2)], [], previous).gaps,
    ).toEqual(['host-a:sequence-regression'])
    expect(
      validateProducerFrontiers(
        [frontier('host-a', 5, 1)],
        [],
        new Map([['host-a', frontier('host-a', 1, 2)]]),
      ).gaps,
    ).toEqual(['host-a:epoch-regression'])
    expect(
      validateProducerFrontiers([frontier('host-a', 1), frontier('host-a', 2)], []).gaps,
    ).toEqual(['duplicate-producer:host-a'])
  })
})
