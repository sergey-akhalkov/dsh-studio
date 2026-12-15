import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  EMPTY_EXECUTION_REGISTRY,
  type ExecutionChild,
  type ExecutionLane,
  type ExecutionRegistryState,
  type ExecutionSummary,
} from '../../src/host/execution/contracts.ts'
import {
  canonicalExecutionPath,
  executionPathsOverlap,
  isExecutionStopped,
  readExecutionRegistry,
  recoverExecutionRegistry,
  reserveExecutionLane,
  splitExecutionReservation,
  stopExecution,
  transactExecutionRegistry,
  transitionExecutionReservation,
} from '../../src/host/execution/registry.ts'
import {
  planExecutionWorktree,
  prepareExecutionWorktree,
  verifyExecutionWorktree,
} from '../../src/host/execution/worktrees.ts'
import { HostAuth } from '../../src/host/host-auth.ts'
import {
  LaneRootStoreError,
  laneRootStoreRoot,
  reserveLaneRoot,
} from '../../src/host/lane-roots.ts'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

function folded(value: string): string {
  const unified = resolve(value).replaceAll('\\', '/').replace(/\/+$/u, '')
  return process.platform === 'win32' ? unified.toLowerCase() : unified
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'execution-fixture',
      GIT_AUTHOR_EMAIL: 'execution-fixture@example.test',
      GIT_COMMITTER_NAME: 'execution-fixture',
      GIT_COMMITTER_EMAIL: 'execution-fixture@example.test',
    },
  }).trim()
}

interface RepoFixture {
  readonly parent: string
  readonly repo: string
  readonly sibling: string
  readonly commonDir: string
  readonly base: string
}

async function repoFixture(options: { readonly linked?: boolean } = {}): Promise<RepoFixture> {
  const parent = await mkdtemp(join(tmpdir(), 'execution-ownership-'))
  cleanups.push(async () => {
    await rm(parent, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
  })
  const repo = join(parent, 'repo')
  await mkdir(join(repo, 'src'), { recursive: true })
  await writeFile(join(repo, '.gitignore'), '.dsh/\n', 'utf8')
  await writeFile(join(repo, 'src', 'a.ts'), 'export const a = 1\n', 'utf8')
  await writeFile(join(repo, 'src', 'b.ts'), 'export const b = 2\n', 'utf8')
  git(repo, 'init')
  git(repo, 'add', '-A')
  git(repo, '-c', 'commit.gpgsign=false', 'commit', '-m', 'init')
  const base = git(repo, 'rev-parse', 'HEAD')
  const sibling = join(parent, 'wt-linked')
  if (options.linked !== false) {
    git(repo, 'worktree', 'add', '../wt-linked', '-b', 'linked-branch', base)
  }
  const commonDir = join(repo, '.git')
  return { parent, repo, sibling, commonDir, base }
}

const auth = HostAuth.fromKey(Buffer.alloc(32, 7))
const statePath = (fixture: RepoFixture): string =>
  join(fixture.commonDir, 'dsh-studio', 'execution', 'state.json')
const laneRootsPath = (fixture: RepoFixture): string =>
  join(fixture.commonDir, '.dsh', 'lane-roots.json')

async function readText(path: string): Promise<string> {
  return (await readFile(path, 'utf8')).replaceAll('\r\n', '\n')
}

function childDescriptor(
  id: string,
  paths: readonly string[],
  fingerprint: string,
  taskIds: readonly string[] = [`task-${id}`],
  deliverableSubsets: readonly string[] = [`deliverable-${id}`],
): ExecutionChild {
  return {
    childId: id,
    parentPlanKey: 'demo#1',
    parentHeadingFingerprint: 'heading-fingerprint',
    partitionRevision: 1,
    taskIds,
    deliverableSubsets,
    paths,
    mode: 'write',
    fingerprint,
  }
}

function planLaneFixture(input: {
  readonly executionId: string
  readonly laneId: string
  readonly taskCoverage?: readonly string[]
  readonly paths?: readonly string[]
  readonly scopeRevision?: number
  readonly generation?: number
}): { readonly lane: ExecutionLane; readonly summary: ExecutionSummary } {
  const lane: ExecutionLane = {
    id: input.laneId,
    executionId: input.executionId,
    unitId: 'unit-demo',
    kind: 'plan',
    state: 'running',
    owner: 'worker-1',
    taskCoverage: input.taskCoverage ?? ['task-a', 'task-b'],
    paths: input.paths ?? ['src/a.ts', 'src/b.ts'],
    mode: 'write',
    dependencies: [],
    fingerprint: 'broad-fp',
  }
  const summary: ExecutionSummary = {
    executionId: input.executionId,
    authorizationId: 'auth-demo',
    rootSessionId: 's1',
    workspaceId: 'w1',
    repositoryId: 'repo',
    scopeRevision: input.scopeRevision ?? 1,
    state: 'running',
    completion: 'implement',
    parallel: true,
    writingLimit: 8,
    maxWriteLanes: 8,
    assessmentIntervalSeconds: 900,
    outcomes: [],
    units: [],
    lanes: [lane],
    assessmentsDue: [],
    bottleneckIds: [],
    generation: input.generation ?? 1,
    cancellationGeneration: 0,
  }
  return { lane, summary }
}

async function activateBroadReservation(
  fixture: RepoFixture,
  options: { readonly auth: HostAuth; readonly clock?: () => number },
  input: {
    readonly executionId: string
    readonly laneId?: string
    readonly taskCoverage?: readonly string[]
    readonly writingLimit?: number
  },
): Promise<{ readonly reservationId: string; readonly lane: ExecutionLane }> {
  const laneId = input.laneId ?? 'demo#1'
  const { lane, summary } = planLaneFixture({
    executionId: input.executionId,
    laneId,
    ...(input.taskCoverage === undefined ? {} : { taskCoverage: input.taskCoverage }),
  })
  const initialState: ExecutionRegistryState = {
    ...EMPTY_EXECUTION_REGISTRY,
    executions: { [input.executionId]: summary },
    lanes: { [laneId]: lane },
  }
  await transactExecutionRegistry(fixture.repo, options, () => ({
    state: initialState,
    reservations: [],
    recovery: { required: false },
  }))
  const broad = await reserveExecutionLane(fixture.repo, options, {
    executionId: input.executionId,
    laneId,
    ownerSessionId: 's1',
    workspaceId: 'w1',
    fingerprint: 'broad-fp',
    mode: 'write',
    paths: ['src/a.ts', 'src/b.ts'],
    scopeRevision: 1,
    generation: 1,
    writingLimit: input.writingLimit ?? 3,
  })
  if (!broad.ok) throw new Error(`broad reservation failed: ${broad.reason}`)
  const active = await transitionExecutionReservation(fixture.repo, options, {
    reservationId: broad.reservation.id,
    state: 'active',
    expectedFingerprint: 'broad-fp',
  })
  if (!active.ok) throw new Error(`broad activation failed: ${active.reason}`)
  return { reservationId: broad.reservation.id, lane }
}

describe('authenticated repository reservation registry', () => {
  it('races linked worktrees and admits exactly one writer for one lane and one capacity charge', async () => {
    const fixture = await repoFixture()
    let now = 1000
    const options = { auth, clock: () => now }
    const common = {
      executionId: 'exec-race',
      laneId: 'demo#1',
      fingerprint: 'lane-fp',
      mode: 'write' as const,
      paths: ['./src', 'src/../src'],
      scopeRevision: 1,
      generation: 1,
      writingLimit: 8,
    }
    const [fromMain, fromLinked] = await Promise.all([
      reserveExecutionLane(fixture.repo, options, {
        ...common,
        ownerSessionId: 'session-main',
        workspaceId: 'workspace-main',
      }),
      reserveExecutionLane(fixture.sibling, options, {
        ...common,
        ownerSessionId: 'session-linked',
        workspaceId: 'workspace-linked',
      }),
    ])
    const results = [fromMain, fromLinked]
    expect(results.filter((entry) => entry.ok)).toHaveLength(1)
    const loser = results.find((entry) => !entry.ok)
    expect(loser && !loser.ok ? loser.code : undefined).toBe('CONFLICT')
    const winner = results.find((entry) => entry.ok)
    expect(winner?.ok).toBe(true)
    if (winner?.ok) {
      expect(winner.reservation.paths).toEqual(['src'])
      expect(winner.reservation.createdAt).toBe(1000)
      expect(winner.reservation.updatedAt).toBe(1000)
    }
    const fromMainRead = await readExecutionRegistry(fixture.repo, options)
    const fromLinkedRead = await readExecutionRegistry(fixture.sibling, options)
    expect(fromMainRead.status).toBe('ok')
    expect(fromLinkedRead.status).toBe('ok')
    expect(fromMainRead.document.reservations).toHaveLength(1)
    expect(fromLinkedRead.document.reservations).toHaveLength(1)
    expect(fromMainRead.document.state.generation).toBe(1)
    const stored = JSON.parse(await readFile(statePath(fixture), 'utf8')) as {
      signature?: unknown
      state?: { generation?: unknown }
    }
    expect(stored.signature).toMatch(/^[a-f0-9]{64}$/u)
    expect(stored.state?.generation).toBe(1)
    now = 1001
  })

  it('counts capacity once across sessions and preserves segment-boundary path semantics', async () => {
    const fixture = await repoFixture()
    const options = { auth, clock: () => 2000 }
    const base = {
      executionId: 'exec-cap',
      ownerSessionId: 's1',
      workspaceId: 'w1',
      fingerprint: 'fp',
      scopeRevision: 1,
      generation: 1,
      mode: 'write' as const,
    }
    const [first, second] = await Promise.all([
      reserveExecutionLane(fixture.repo, options, {
        ...base,
        laneId: 'lane-a',
        paths: ['src/a'],
        writingLimit: 1,
      }),
      reserveExecutionLane(fixture.sibling, options, {
        ...base,
        laneId: 'lane-b',
        ownerSessionId: 's2',
        paths: ['src/b'],
        writingLimit: 1,
      }),
    ])
    expect([first, second].filter((entry) => entry.ok)).toHaveLength(1)
    const capacityFailure = [first, second].find((entry) => !entry.ok)
    expect(capacityFailure && !capacityFailure.ok ? capacityFailure.code : undefined).toBe(
      'CAPACITY',
    )
    const before = await readExecutionRegistry(fixture.repo, options)
    expect(before.document.reservations).toHaveLength(1)
    expect(
      before.document.reservations.filter(
        (entry) => entry.mode === 'write' && entry.state === 'reserved',
      ),
    ).toHaveLength(1)

    const fixture2 = await repoFixture()
    const wide = { ...base, executionId: 'exec-wide', writingLimit: 8 }
    const own = await reserveExecutionLane(fixture2.repo, options, {
      ...wide,
      laneId: 'lane-own',
      paths: ['src'],
    })
    expect(own.ok).toBe(true)
    const siblingPrefix = await reserveExecutionLane(fixture2.repo, options, {
      ...wide,
      laneId: 'lane-prefix',
      paths: ['src-other/x.ts'],
    })
    expect(siblingPrefix.ok).toBe(true)
    const aliasCollision = await reserveExecutionLane(fixture2.repo, options, {
      ...wide,
      laneId: 'lane-alias',
      paths: ['./src/sub/../a.ts'],
    })
    expect(aliasCollision.ok).toBe(false)
    if (!aliasCollision.ok) expect(aliasCollision.code).toBe('CONFLICT')
    const descendantCollision = await reserveExecutionLane(fixture2.repo, options, {
      ...wide,
      laneId: 'lane-descendant',
      paths: ['src/nested/file.ts'],
    })
    expect(descendantCollision.ok).toBe(false)
    const crossExecutionLaneCollision = await reserveExecutionLane(fixture2.repo, options, {
      ...wide,
      executionId: 'exec-other-lane',
      laneId: 'lane-own',
      paths: ['docs/own.md'],
    })
    expect(crossExecutionLaneCollision.ok).toBe(false)
    if (!crossExecutionLaneCollision.ok) {
      expect(crossExecutionLaneCollision.code).toBe('CONFLICT')
    }
    const reader = await reserveExecutionLane(fixture2.repo, options, {
      ...wide,
      laneId: 'lane-read',
      mode: 'read',
      paths: ['src/a.ts'],
      writingLimit: 1,
    })
    expect(reader.ok).toBe(true)
    expect(executionPathsOverlap('src', 'src/a.ts')).toBe(true)
    expect(executionPathsOverlap('src', 'src-other/a.ts')).toBe(false)
    expect(canonicalExecutionPath('./src//a.ts')).toEqual({ ok: true, path: 'src/a.ts' })
    expect(canonicalExecutionPath('../outside').ok).toBe(false)
    expect(canonicalExecutionPath('/absolute').ok).toBe(false)
    expect(canonicalExecutionPath('.git/config').ok).toBe(false)
    const finalRead = await readExecutionRegistry(fixture2.repo, options)
    expect(finalRead.document.reservations).toHaveLength(3)
    expect(
      finalRead.document.reservations.filter(
        (entry) => entry.mode === 'write' && entry.state === 'reserved',
      ),
    ).toHaveLength(2)
  })

  it.each(['corrupt', 'missing', 'stale', 'unauthenticated'] as const)(
    'keeps durable stops and pre-recovery ownership through %s state',
    async (variant) => {
      const fixture = await repoFixture({ linked: false })
      let now = 5000
      const options = { auth, clock: () => now }
      const reserved = await reserveExecutionLane(fixture.repo, options, {
        executionId: 'exec-stop',
        laneId: 'lane-a',
        ownerSessionId: 's1',
        workspaceId: 'w1',
        fingerprint: 'fp-a',
        mode: 'write',
        paths: ['src/a.ts'],
        scopeRevision: 1,
        generation: 1,
        writingLimit: 1,
      })
      expect(reserved.ok).toBe(true)
      if (!reserved.ok) return
      const oldPrimary = await readFile(statePath(fixture), 'utf8')
      now = 6000
      const stopped = await stopExecution(fixture.repo, options, { executionId: 'exec-stop' })
      expect(stopped.ok).toBe(true)
      expect(stopped.repeated).toBe(false)
      expect(stopped.stop).toEqual({ generation: 1, at: 6000 })
      const generationAfterStop = stopped.document.state.generation
      now = 7000
      const repeated = await stopExecution(fixture.repo, options, { executionId: 'exec-stop' })
      expect(repeated.ok).toBe(true)
      expect(repeated.repeated).toBe(true)
      expect(repeated.stop).toEqual({ generation: 1, at: 6000 })
      expect(repeated.document.state.generation).toBe(generationAfterStop)

      if (variant === 'corrupt') {
        await writeFile(statePath(fixture), '{not valid json', 'utf8')
      } else if (variant === 'missing') {
        await rm(statePath(fixture), { force: true })
      } else if (variant === 'stale') {
        await writeFile(statePath(fixture), oldPrimary, 'utf8')
      } else {
        const parsed = JSON.parse(await readFile(statePath(fixture), 'utf8')) as {
          state: { generation: number }
          signature: string
        }
        parsed.state.generation += 1
        await writeFile(statePath(fixture), JSON.stringify(parsed, null, 2), 'utf8')
      }

      const recoveredRead = await readExecutionRegistry(fixture.repo, options)
      expect(recoveredRead.status, variant).toBe('recovery')
      expect(recoveredRead.document.recovery.required, variant).toBe(true)
      expect(recoveredRead.stops['exec-stop'], variant).toEqual({ generation: 1, at: 6000 })
      expect(recoveredRead.document.reservations, variant).toHaveLength(1)
      expect(recoveredRead.document.reservations[0]?.id, variant).toBe(reserved.reservation.id)
      expect((await isExecutionStopped(fixture.repo, options, 'exec-stop'))?.generation).toBe(1)

      const blockedAdmission = await reserveExecutionLane(fixture.repo, options, {
        executionId: 'exec-other',
        laneId: 'lane-b',
        ownerSessionId: 's2',
        workspaceId: 'w2',
        fingerprint: 'fp-b',
        mode: 'write',
        paths: ['src/b.ts'],
        scopeRevision: 1,
        generation: 1,
        writingLimit: 1,
      })
      expect(blockedAdmission.ok, variant).toBe(false)
      if (!blockedAdmission.ok) expect(blockedAdmission.code, variant).toBe('RECOVERY_REQUIRED')

      const lateStop = await stopExecution(fixture.repo, options, { executionId: 'exec-late' })
      expect(lateStop.ok, variant).toBe(true)
      expect(lateStop.stop, variant).toEqual({ generation: 1, at: 7000 })
      expect(lateStop.document.recovery.required, variant).toBe(true)

      const recovered = await recoverExecutionRegistry(fixture.repo, options)
      expect(recovered.recovery.required, variant).toBe(false)
      expect(recovered.state.stopped['exec-stop'], variant).toEqual({ generation: 1, at: 6000 })
      expect(recovered.state.stopped['exec-late'], variant).toEqual({ generation: 1, at: 7000 })
      expect(recovered.reservations, variant).toHaveLength(1)
      const afterRecovery = await readExecutionRegistry(fixture.repo, options)
      expect(afterRecovery.status, variant).toBe('ok')
      expect(afterRecovery.stops['exec-stop'], variant).toEqual({ generation: 1, at: 6000 })
      expect(afterRecovery.stops['exec-late'], variant).toEqual({ generation: 1, at: 7000 })

      const stillStopped = await reserveExecutionLane(fixture.repo, options, {
        executionId: 'exec-stop',
        laneId: 'lane-new',
        ownerSessionId: 's1',
        workspaceId: 'w1',
        fingerprint: 'fp-new',
        mode: 'write',
        paths: ['src/a.ts'],
        scopeRevision: 1,
        generation: 2,
        writingLimit: 1,
      })
      expect(stillStopped.ok, variant).toBe(false)
      if (!stillStopped.ok) expect(stillStopped.code, variant).toBe('STOPPED')
      const stillCharged = await reserveExecutionLane(fixture.repo, options, {
        executionId: 'exec-other',
        laneId: 'lane-b',
        ownerSessionId: 's2',
        workspaceId: 'w2',
        fingerprint: 'fp-b',
        mode: 'write',
        paths: ['src/b.ts'],
        scopeRevision: 1,
        generation: 1,
        writingLimit: 1,
      })
      expect(stillCharged.ok, variant).toBe(false)
      if (!stillCharged.ok) expect(stillCharged.code, variant).toBe('CAPACITY')
      if (variant === 'corrupt' || variant === 'unauthenticated') {
        const directory = dirname(statePath(fixture))
        const files = await readdir(directory)
        expect(files.some((name) => name.startsWith('state.json.corrupt.'))).toBe(true)
      }
    },
  )

  it('reclaims a lock left by a dead process', async () => {
    const fixture = await repoFixture({ linked: false })
    const lock = join(fixture.commonDir, 'dsh-studio', 'execution', 'state.lock')
    await mkdir(lock, { recursive: true })
    await writeFile(join(lock, 'owner.json'), JSON.stringify({ token: 'dead', pid: 2147483646 }))
    const result = await reserveExecutionLane(
      fixture.repo,
      { auth, clock: () => 3000 },
      {
        executionId: 'exec-lock',
        laneId: 'lane-a',
        ownerSessionId: 's1',
        workspaceId: 'w1',
        fingerprint: 'fp',
        mode: 'write',
        paths: ['src/a.ts'],
        scopeRevision: 1,
        generation: 1,
        writingLimit: 1,
      },
    )
    expect(result.ok).toBe(true)
  })

  it('serializes recovery of an abandoned lock across independent registry instances', async () => {
    const fixture = await repoFixture({ linked: false })
    const lock = join(fixture.commonDir, 'dsh-studio', 'execution', 'state.lock')
    await mkdir(lock, { recursive: true })
    await writeFile(join(lock, 'owner.json'), JSON.stringify({ token: 'dead', pid: 2147483646 }))
    const loadCopy = async (id: 'a' | 'b') =>
      (id === 'a'
        ? // @ts-expect-error -- the Vite query loads an independent registry module instance
          await import('../../src/host/execution/registry.ts?copy=a')
        : // @ts-expect-error -- the Vite query loads an independent registry module instance
          await import(
            '../../src/host/execution/registry.ts?copy=b'
          )) as typeof import('../../src/host/execution/registry.ts')
    const [firstRegistry, secondRegistry] = await Promise.all([loadCopy('a'), loadCopy('b')])
    expect(firstRegistry).not.toBe(secondRegistry)
    const options = { auth, clock: () => 3100 }
    const input = {
      executionId: 'exec-lock-race',
      laneId: 'demo#1',
      ownerSessionId: 'session-a',
      workspaceId: 'w-a',
      fingerprint: 'fp-a',
      mode: 'write' as const,
      paths: ['src/a.ts'],
      scopeRevision: 1,
      generation: 1,
      writingLimit: 1,
    }
    const [first, second] = await Promise.all([
      firstRegistry.reserveExecutionLane(fixture.repo, options, input),
      secondRegistry.reserveExecutionLane(fixture.repo, options, {
        ...input,
        ownerSessionId: 'session-b',
        workspaceId: 'w-b',
        fingerprint: 'fp-b',
      }),
    ])
    expect([first, second].filter((entry) => entry.ok)).toHaveLength(1)
    const loser = [first, second].find((entry) => !entry.ok)
    expect(loser && !loser.ok ? loser.code : undefined).toBe('CONFLICT')
    const stored = await readExecutionRegistry(fixture.repo, options)
    expect(stored.document.reservations).toHaveLength(1)
    expect(stored.document.state.generation).toBe(1)
  })

  it('refuses recovery without authenticated records and preserves stops and owners on key mismatch', async () => {
    const fixture = await repoFixture({ linked: false })
    let now = 8100
    const options = { auth, clock: () => now }
    const reserved = await reserveExecutionLane(fixture.repo, options, {
      executionId: 'exec-key',
      laneId: 'lane-a',
      ownerSessionId: 's1',
      workspaceId: 'w1',
      fingerprint: 'fp-a',
      mode: 'write',
      paths: ['src/a.ts'],
      scopeRevision: 1,
      generation: 1,
      writingLimit: 1,
    })
    expect(reserved.ok).toBe(true)
    now = 8200
    const stopped = await stopExecution(fixture.repo, options, { executionId: 'exec-key' })
    expect(stopped.ok).toBe(true)
    const paths = [
      statePath(fixture),
      join(fixture.commonDir, 'dsh-studio', 'execution', 'state.backup.json'),
      join(fixture.commonDir, 'dsh-studio', 'execution', 'stops.json'),
    ]
    const before = await Promise.all(paths.map(readText))
    const otherOptions = { auth: HostAuth.fromKey(Buffer.alloc(32, 9)), clock: () => now }
    const observed = await readExecutionRegistry(fixture.repo, otherOptions)
    expect(observed.status).toBe('recovery')
    await expect(recoverExecutionRegistry(fixture.repo, otherOptions)).rejects.toThrow()
    await expect(
      recoverExecutionRegistry(fixture.repo, otherOptions, {
        expectedGeneration: observed.document.state.generation,
        state: observed.document.state,
        reservations: observed.document.reservations,
      }),
    ).rejects.toThrow()
    const refusedStop = await stopExecution(fixture.repo, otherOptions, {
      executionId: 'exec-key-other',
    })
    expect(refusedStop.ok).toBe(false)
    if (!refusedStop.ok) expect(refusedStop.code).toBe('RECOVERY_REQUIRED')
    expect(await Promise.all(paths.map(readText))).toEqual(before)
    const files = await readdir(dirname(statePath(fixture)))
    expect(files.some((name) => name.includes('.corrupt.'))).toBe(false)
    const original = await readExecutionRegistry(fixture.repo, options)
    expect(original.status).toBe('ok')
    expect(original.stops['exec-key']).toEqual({ generation: 1, at: 8200 })
    expect(original.document.reservations).toHaveLength(1)
    const retryStopped = await reserveExecutionLane(fixture.repo, options, {
      executionId: 'exec-key',
      laneId: 'lane-new',
      ownerSessionId: 's2',
      workspaceId: 'w2',
      fingerprint: 'fp-new',
      mode: 'write',
      paths: ['src/b.ts'],
      scopeRevision: 1,
      generation: 2,
      writingLimit: 1,
    })
    expect(retryStopped.ok).toBe(false)
    if (!retryStopped.ok) expect(retryStopped.code).toBe('STOPPED')
    const stillCharged = await reserveExecutionLane(fixture.repo, options, {
      executionId: 'exec-other',
      laneId: 'lane-b',
      ownerSessionId: 's2',
      workspaceId: 'w2',
      fingerprint: 'fp-b',
      mode: 'write',
      paths: ['src/b.ts'],
      scopeRevision: 1,
      generation: 1,
      writingLimit: 1,
    })
    expect(stillCharged.ok).toBe(false)
    if (!stillCharged.ok) expect(stillCharged.code).toBe('CAPACITY')
  })

  it('rejects a stale recovery snapshot after another session recovered and activated a writer', async () => {
    const fixture = await repoFixture({ linked: false })
    const options = { auth, clock: () => 5100 }
    const first = await reserveExecutionLane(fixture.repo, options, {
      executionId: 'exec-recover',
      laneId: 'lane-a',
      ownerSessionId: 's1',
      workspaceId: 'w1',
      fingerprint: 'fp-a',
      mode: 'write',
      paths: ['src/a.ts'],
      scopeRevision: 1,
      generation: 1,
      writingLimit: 4,
    })
    expect(first.ok).toBe(true)
    await writeFile(statePath(fixture), '{not valid json', 'utf8')
    const recoveryRead = await readExecutionRegistry(fixture.repo, options)
    expect(recoveryRead.status).toBe('recovery')
    const snapshot = {
      expectedGeneration: recoveryRead.document.state.generation,
      state: recoveryRead.document.state,
      reservations: recoveryRead.document.reservations,
    }
    const recovered = await recoverExecutionRegistry(fixture.repo, options)
    expect(recovered.recovery.required).toBe(false)
    const writerB = await reserveExecutionLane(fixture.repo, options, {
      executionId: 'exec-recover',
      laneId: 'lane-b',
      ownerSessionId: 's2',
      workspaceId: 'w1',
      fingerprint: 'fp-b',
      mode: 'write',
      paths: ['src/b.ts'],
      scopeRevision: 1,
      generation: 2,
      writingLimit: 4,
    })
    expect(writerB.ok).toBe(true)
    if (!writerB.ok) return
    const active = await transitionExecutionReservation(fixture.repo, options, {
      reservationId: writerB.reservation.id,
      state: 'active',
      expectedFingerprint: 'fp-b',
    })
    expect(active.ok).toBe(true)
    const beforeStale = await readExecutionRegistry(fixture.repo, options)
    await expect(recoverExecutionRegistry(fixture.repo, options, snapshot)).rejects.toThrow()
    await expect(
      recoverExecutionRegistry(fixture.repo, options, {
        state: snapshot.state,
        reservations: snapshot.reservations,
      }),
    ).rejects.toThrow()
    const afterStale = await readExecutionRegistry(fixture.repo, options)
    expect(afterStale.status).toBe('ok')
    expect(afterStale.document.state.generation).toBe(beforeStale.document.state.generation)
    expect(afterStale.document.reservations).toHaveLength(2)
    expect(
      afterStale.document.reservations.find((entry) => entry.id === writerB.reservation.id)?.state,
    ).toBe('active')
  })

  it('applies a stop accepted during recovery to the registered active execution', async () => {
    const fixture = await repoFixture({ linked: false })
    let now = 9100
    const options = { auth, clock: () => now }
    const { lane, summary } = planLaneFixture({
      executionId: 'exec-stop-recover',
      laneId: 'lane-active',
      taskCoverage: ['task-a'],
      paths: ['src/a.ts'],
    })
    const initialState: ExecutionRegistryState = {
      ...EMPTY_EXECUTION_REGISTRY,
      executions: { 'exec-stop-recover': summary },
      lanes: { 'lane-active': lane },
    }
    await transactExecutionRegistry(fixture.repo, options, () => ({
      state: initialState,
      reservations: [],
      recovery: { required: false },
    }))
    const reserved = await reserveExecutionLane(fixture.repo, options, {
      executionId: 'exec-stop-recover',
      laneId: 'lane-active',
      ownerSessionId: 's1',
      workspaceId: 'w1',
      fingerprint: 'broad-fp',
      mode: 'write',
      paths: ['src/a.ts'],
      scopeRevision: 1,
      generation: 1,
      writingLimit: 1,
    })
    expect(reserved.ok).toBe(true)
    if (!reserved.ok) return
    const active = await transitionExecutionReservation(fixture.repo, options, {
      reservationId: reserved.reservation.id,
      state: 'active',
      expectedFingerprint: 'broad-fp',
    })
    expect(active.ok).toBe(true)
    await writeFile(statePath(fixture), '{corrupt primary', 'utf8')
    now = 9200
    const stopped = await stopExecution(fixture.repo, options, {
      executionId: 'exec-stop-recover',
    })
    expect(stopped.ok).toBe(true)
    const recovered = await recoverExecutionRegistry(fixture.repo, options)
    expect(recovered.recovery.required).toBe(false)
    expect(recovered.state.executions['exec-stop-recover']).toMatchObject({
      state: 'stopped',
      cancellationGeneration: 1,
    })
    expect(recovered.state.stopped['exec-stop-recover']).toEqual({ generation: 1, at: 9200 })
    const after = await readExecutionRegistry(fixture.repo, options)
    expect(after.status).toBe('ok')
    expect(after.document.state.executions['exec-stop-recover']?.state).toBe('stopped')
  })

  it('rejects reservations and activation for a stale execution scopeRevision or generation', async () => {
    const fixture = await repoFixture({ linked: false })
    const options = { auth, clock: () => 5300 }
    const { lane, summary } = planLaneFixture({
      executionId: 'exec-stale-scope',
      laneId: 'lane-a',
      taskCoverage: ['task-a', 'task-b'],
    })
    const initialState: ExecutionRegistryState = {
      ...EMPTY_EXECUTION_REGISTRY,
      executions: { 'exec-stale-scope': summary },
      lanes: { 'lane-a': lane },
    }
    await transactExecutionRegistry(fixture.repo, options, () => ({
      state: initialState,
      reservations: [],
      recovery: { required: false },
    }))
    const reserved = await reserveExecutionLane(fixture.repo, options, {
      executionId: 'exec-stale-scope',
      laneId: 'lane-a',
      ownerSessionId: 's1',
      workspaceId: 'w1',
      fingerprint: 'broad-fp',
      mode: 'write',
      paths: ['src/a.ts'],
      scopeRevision: 1,
      generation: 1,
      writingLimit: 3,
    })
    expect(reserved.ok).toBe(true)
    if (!reserved.ok) return
    await transactExecutionRegistry(fixture.repo, options, (base) => ({
      ...base,
      state: {
        ...base.state,
        executions: {
          ...base.state.executions,
          'exec-stale-scope': { ...summary, scopeRevision: 2, generation: 2 },
        },
      },
    }))
    const staleReserve = await reserveExecutionLane(fixture.repo, options, {
      executionId: 'exec-stale-scope',
      laneId: 'lane-b',
      ownerSessionId: 's2',
      workspaceId: 'w1',
      fingerprint: 'fp-b',
      mode: 'write',
      paths: ['src/b.ts'],
      scopeRevision: 1,
      generation: 1,
      writingLimit: 3,
    })
    expect(staleReserve.ok).toBe(false)
    if (!staleReserve.ok) expect(staleReserve.code).toBe('CONFLICT')
    const staleActivation = await transitionExecutionReservation(fixture.repo, options, {
      reservationId: reserved.reservation.id,
      state: 'active',
      expectedFingerprint: 'broad-fp',
    })
    expect(staleActivation.ok).toBe(false)
    if (!staleActivation.ok) expect(staleActivation.code).toBe('CONFLICT')
    const afterStale = await readExecutionRegistry(fixture.repo, options)
    expect(
      afterStale.document.reservations.find((entry) => entry.id === reserved.reservation.id)?.state,
    ).toBe('reserved')
    const fresh = await reserveExecutionLane(fixture.repo, options, {
      executionId: 'exec-stale-scope',
      laneId: 'lane-b',
      ownerSessionId: 's2',
      workspaceId: 'w1',
      fingerprint: 'fp-b',
      mode: 'write',
      paths: ['src/b.ts'],
      scopeRevision: 2,
      generation: 2,
      writingLimit: 3,
    })
    expect(fresh.ok).toBe(true)
  })
})

describe('atomic ownership transfer', () => {
  it('replaces a broad active reservation with disjoint children without double charging or lost work', async () => {
    const fixture = await repoFixture({ linked: false })
    const options = { auth, clock: () => 4000 }
    const parentLane: ExecutionLane = {
      id: 'demo#1',
      executionId: 'exec-split',
      unitId: 'unit-demo',
      kind: 'plan',
      state: 'running',
      owner: 'worker-1',
      taskCoverage: ['task-a', 'task-b'],
      paths: ['src/a.ts', 'src/b.ts'],
      mode: 'write',
      dependencies: [],
      fingerprint: 'broad-fp',
    }
    const summary: ExecutionSummary = {
      executionId: 'exec-split',
      authorizationId: 'auth-split',
      rootSessionId: 's1',
      workspaceId: 'w1',
      repositoryId: 'repo',
      scopeRevision: 1,
      state: 'running',
      completion: 'implement',
      parallel: true,
      writingLimit: 3,
      maxWriteLanes: 3,
      assessmentIntervalSeconds: 900,
      outcomes: [],
      units: [],
      lanes: [parentLane],
      assessmentsDue: [],
      bottleneckIds: [],
      generation: 1,
      cancellationGeneration: 0,
    }
    const initialState: ExecutionRegistryState = {
      ...EMPTY_EXECUTION_REGISTRY,
      executions: { 'exec-split': summary },
      lanes: { 'demo#1': parentLane },
    }
    await transactExecutionRegistry(fixture.repo, options, () => ({
      state: initialState,
      reservations: [],
      recovery: { required: false },
    }))
    const broad = await reserveExecutionLane(fixture.repo, options, {
      executionId: 'exec-split',
      laneId: 'demo#1',
      ownerSessionId: 's1',
      workspaceId: 'w1',
      fingerprint: 'broad-fp',
      mode: 'write',
      paths: ['src/a.ts', 'src/b.ts'],
      scopeRevision: 1,
      generation: 1,
      writingLimit: 3,
    })
    expect(broad.ok).toBe(true)
    if (!broad.ok) return
    const active = await transitionExecutionReservation(fixture.repo, options, {
      reservationId: broad.reservation.id,
      state: 'active',
      expectedFingerprint: 'broad-fp',
    })
    expect(active.ok).toBe(true)

    const blockerOne = await reserveExecutionLane(fixture.repo, options, {
      executionId: 'exec-blocker',
      laneId: 'blocker-one',
      ownerSessionId: 's2',
      workspaceId: 'w2',
      fingerprint: 'blocker-1',
      mode: 'write',
      paths: ['docs/blocker-one.md'],
      scopeRevision: 1,
      generation: 1,
      writingLimit: 3,
    })
    const blockerTwo = await reserveExecutionLane(fixture.repo, options, {
      executionId: 'exec-blocker',
      laneId: 'blocker-two',
      ownerSessionId: 's2',
      workspaceId: 'w2',
      fingerprint: 'blocker-2',
      mode: 'write',
      paths: ['docs/blocker-two.md'],
      scopeRevision: 1,
      generation: 1,
      writingLimit: 3,
    })
    expect(blockerOne.ok && blockerTwo.ok).toBe(true)
    if (!blockerOne.ok || !blockerTwo.ok) return

    const childA: ExecutionChild = childDescriptor(
      'child-a',
      ['src/a.ts'],
      'fp-a',
      ['task-a'],
      ['deliverable-a'],
    )
    const childB: ExecutionChild = childDescriptor(
      'child-b',
      ['src/b.ts'],
      'fp-b',
      ['task-b'],
      ['deliverable-b'],
    )
    const capacityFailure = await splitExecutionReservation(fixture.repo, options, {
      reservationId: broad.reservation.id,
      expectedFingerprint: 'broad-fp',
      relinquishmentVerified: true,
      children: [{ child: childA }, { child: childB }],
    })
    expect(capacityFailure.ok).toBe(false)
    if (!capacityFailure.ok) expect(capacityFailure.code).toBe('CAPACITY')
    const afterCapacityFailure = await readExecutionRegistry(fixture.repo, options)
    expect(
      afterCapacityFailure.document.reservations.find((entry) => entry.id === broad.reservation.id)
        ?.state,
    ).toBe('active')
    expect(afterCapacityFailure.document.reservations).toHaveLength(3)

    for (const blocker of [blockerOne, blockerTwo]) {
      const released = await transitionExecutionReservation(fixture.repo, options, {
        reservationId: blocker.reservation.id,
        state: 'relinquished',
      })
      expect(released.ok).toBe(true)
    }
    const noRelinquishment = await splitExecutionReservation(fixture.repo, options, {
      reservationId: broad.reservation.id,
      expectedFingerprint: 'broad-fp',
      children: [{ child: childA }, { child: childB }],
    })
    expect(noRelinquishment.ok).toBe(false)
    if (!noRelinquishment.ok) expect(noRelinquishment.code).toBe('RELINQUISHMENT_REQUIRED')
    const overlapping = await splitExecutionReservation(fixture.repo, options, {
      reservationId: broad.reservation.id,
      expectedFingerprint: 'broad-fp',
      relinquishmentVerified: true,
      children: [
        { child: childA },
        {
          child: childDescriptor('child-c', ['src/a.ts'], 'fp-c', ['task-a'], ['deliverable-c']),
        },
      ],
    })
    expect(overlapping.ok).toBe(false)
    if (!overlapping.ok) expect(overlapping.code).toBe('CONFLICT')
    const expanding = await splitExecutionReservation(fixture.repo, options, {
      reservationId: broad.reservation.id,
      expectedFingerprint: 'broad-fp',
      relinquishmentVerified: true,
      children: [
        {
          child: childDescriptor('child-x', ['src/c.ts'], 'fp-x', ['task-a'], ['deliverable-x']),
        },
      ],
    })
    expect(expanding.ok).toBe(false)
    if (!expanding.ok) expect(expanding.code).toBe('INVALID')
    const dropped = await splitExecutionReservation(fixture.repo, options, {
      reservationId: broad.reservation.id,
      expectedFingerprint: 'broad-fp',
      relinquishmentVerified: true,
      children: [{ child: childA }],
    })
    expect(dropped.ok).toBe(false)
    if (!dropped.ok) expect(dropped.code).toBe('INVALID')
    const beforeSuccess = await readExecutionRegistry(fixture.repo, options)
    expect(
      beforeSuccess.document.reservations.filter((entry) => entry.state !== 'relinquished'),
    ).toHaveLength(1)

    const split = await splitExecutionReservation(fixture.repo, options, {
      reservationId: broad.reservation.id,
      expectedFingerprint: 'broad-fp',
      relinquishmentVerified: true,
      children: [{ child: childA }, { child: childB }],
    })
    expect(split.ok).toBe(true)
    if (!split.ok) return
    expect(split.parent.state).toBe('transferred')
    expect(split.parent.childReservationIds).toEqual(split.children.map((entry) => entry.id))
    expect(split.children).toHaveLength(2)
    for (const child of split.children) {
      expect(child.state).toBe('reserved')
      expect(child.parentReservationId).toBe(broad.reservation.id)
      expect(child.mode).toBe('write')
      expect(child.updatedAt).toBe(4000)
    }
    const [firstChild, secondChild] = split.children
    expect(firstChild !== undefined && secondChild !== undefined).toBe(true)
    if (firstChild !== undefined && secondChild !== undefined) {
      expect(executionPathsOverlap(firstChild.paths[0] ?? '', secondChild.paths[0] ?? '')).toBe(
        false,
      )
    }
    const after = split.document
    const charged = after.reservations.filter(
      (entry) => entry.mode === 'write' && (entry.state === 'reserved' || entry.state === 'active'),
    )
    expect(charged).toHaveLength(2)
    expect(charged.some((entry) => entry.id === broad.reservation.id)).toBe(false)
    expect(after.state.lanes['demo#1']?.taskCoverage).toEqual(['task-a', 'task-b'])
    expect(after.state.lanes['child-a']).toMatchObject({
      kind: 'child',
      taskCoverage: ['task-a'],
      paths: ['src/a.ts'],
      state: 'reserved',
    })
    expect(after.state.lanes['child-b']).toMatchObject({
      kind: 'child',
      taskCoverage: ['task-b'],
      paths: ['src/b.ts'],
    })
    expect(after.state.executions['exec-split']?.lanes.map((lane) => lane.id)).toEqual([
      'demo#1',
      'child-a',
      'child-b',
    ])
  })

  it('rejects conflicting sibling and existing ownership in a split and preserves the broad reservation', async () => {
    const fixture = await repoFixture({ linked: false })
    const options = { auth, clock: () => 4200 }
    const broad = await activateBroadReservation(fixture, options, {
      executionId: 'exec-split-conflict',
    })
    const blocker = await reserveExecutionLane(fixture.repo, options, {
      executionId: 'exec-blocker',
      laneId: 'occupied-lane',
      ownerSessionId: 's2',
      workspaceId: 'w2',
      fingerprint: 'blocker-fp',
      mode: 'write',
      paths: ['docs/blocker.md'],
      worktree: folded(join(fixture.parent, 'wt-blocker')),
      branch: 'lane/blocker/branch',
      scopeRevision: 1,
      generation: 1,
      writingLimit: 8,
    })
    expect(blocker.ok).toBe(true)
    if (!blocker.ok) return
    const childA = childDescriptor('child-a', ['src/a.ts'], 'fp-a', ['task-a'], ['deliverable-a'])
    const childB = childDescriptor('child-b', ['src/b.ts'], 'fp-b', ['task-b'], ['deliverable-b'])
    const assertPreserved = async (): Promise<void> => {
      const doc = await readExecutionRegistry(fixture.repo, options)
      const parent = doc.document.reservations.find((entry) => entry.id === broad.reservationId)
      expect(parent?.state).toBe('active')
      expect(parent?.childReservationIds).toBeUndefined()
      expect(doc.document.reservations).toHaveLength(2)
    }
    const sameBranch = await splitExecutionReservation(fixture.repo, options, {
      reservationId: broad.reservationId,
      expectedFingerprint: 'broad-fp',
      relinquishmentVerified: true,
      children: [
        { child: childA, branch: 'lane/shared/branch' },
        { child: childB, branch: 'lane/shared/branch' },
      ],
    })
    expect(sameBranch.ok).toBe(false)
    if (!sameBranch.ok) expect(sameBranch.code).toBe('CONFLICT')
    await assertPreserved()
    const sharedRoot = folded(join(fixture.parent, 'wt-shared'))
    const sameRoot = await splitExecutionReservation(fixture.repo, options, {
      reservationId: broad.reservationId,
      expectedFingerprint: 'broad-fp',
      relinquishmentVerified: true,
      children: [
        { child: childA, worktree: sharedRoot, branch: 'lane/shared/one' },
        { child: childB, worktree: sharedRoot, branch: 'lane/shared/two' },
      ],
    })
    expect(sameRoot.ok).toBe(false)
    if (!sameRoot.ok) expect(sameRoot.code).toBe('CONFLICT')
    await assertPreserved()
    const occupiedLane = await splitExecutionReservation(fixture.repo, options, {
      reservationId: broad.reservationId,
      expectedFingerprint: 'broad-fp',
      relinquishmentVerified: true,
      children: [{ child: childA, laneId: 'occupied-lane' }, { child: childB }],
    })
    expect(occupiedLane.ok).toBe(false)
    if (!occupiedLane.ok) expect(occupiedLane.code).toBe('CONFLICT')
    await assertPreserved()
    const occupiedBranch = await splitExecutionReservation(fixture.repo, options, {
      reservationId: broad.reservationId,
      expectedFingerprint: 'broad-fp',
      relinquishmentVerified: true,
      children: [
        { child: childA, branch: 'lane/blocker/branch' },
        { child: childB, branch: 'lane/child/two' },
      ],
    })
    expect(occupiedBranch.ok).toBe(false)
    if (!occupiedBranch.ok) expect(occupiedBranch.code).toBe('CONFLICT')
    await assertPreserved()
    const split = await splitExecutionReservation(fixture.repo, options, {
      reservationId: broad.reservationId,
      expectedFingerprint: 'broad-fp',
      relinquishmentVerified: true,
      children: [
        { child: childA, branch: 'lane/final/one' },
        { child: childB, branch: 'lane/final/two' },
      ],
    })
    expect(split.ok).toBe(true)
    if (split.ok) {
      expect(split.children).toHaveLength(2)
      expect(split.parent.state).toBe('transferred')
      expect(split.document.reservations).toHaveLength(4)
    }
  })

  it('requires child task and deliverable coverage to belong to the confirmed parent transfer plan', async () => {
    const fixture = await repoFixture({ linked: false })
    const options = { auth, clock: () => 4300 }
    const broad = await activateBroadReservation(fixture, options, {
      executionId: 'exec-split-coverage',
      taskCoverage: ['task-a', 'task-b'],
    })
    const childA = childDescriptor('child-a', ['src/a.ts'], 'fp-a', ['task-a'], ['deliverable-a'])
    const childB = childDescriptor('child-b', ['src/b.ts'], 'fp-b', ['task-b'], ['deliverable-b'])
    const assertPreserved = async (): Promise<void> => {
      const doc = await readExecutionRegistry(fixture.repo, options)
      expect(doc.document.reservations).toHaveLength(1)
      expect(doc.document.reservations[0]?.id).toBe(broad.reservationId)
      expect(doc.document.reservations[0]?.state).toBe('active')
    }
    const emptyChild = await splitExecutionReservation(fixture.repo, options, {
      reservationId: broad.reservationId,
      expectedFingerprint: 'broad-fp',
      relinquishmentVerified: true,
      requiredDeliverables: ['deliverable-a'],
      children: [
        { child: childA },
        { child: childDescriptor('child-b', ['src/b.ts'], 'fp-b', [], []) },
      ],
    })
    expect(emptyChild.ok).toBe(false)
    if (!emptyChild.ok) expect(emptyChild.code).toBe('INVALID')
    await assertPreserved()
    const unknownTask = await splitExecutionReservation(fixture.repo, options, {
      reservationId: broad.reservationId,
      expectedFingerprint: 'broad-fp',
      relinquishmentVerified: true,
      requiredDeliverables: ['deliverable-a', 'deliverable-b'],
      children: [
        { child: childA },
        {
          child: childDescriptor('child-b', ['src/b.ts'], 'fp-b', ['task-c'], ['deliverable-b']),
        },
      ],
    })
    expect(unknownTask.ok).toBe(false)
    if (!unknownTask.ok) expect(unknownTask.code).toBe('INVALID')
    await assertPreserved()
    const incompleteTasks = await splitExecutionReservation(fixture.repo, options, {
      reservationId: broad.reservationId,
      expectedFingerprint: 'broad-fp',
      relinquishmentVerified: true,
      requiredDeliverables: ['deliverable-a', 'deliverable-b'],
      children: [
        { child: childA },
        {
          child: childDescriptor('child-b', ['src/b.ts'], 'fp-b', [], ['deliverable-b']),
        },
      ],
    })
    expect(incompleteTasks.ok).toBe(false)
    if (!incompleteTasks.ok) expect(incompleteTasks.code).toBe('INVALID')
    await assertPreserved()
    const unknownDeliverable = await splitExecutionReservation(fixture.repo, options, {
      reservationId: broad.reservationId,
      expectedFingerprint: 'broad-fp',
      relinquishmentVerified: true,
      requiredDeliverables: ['deliverable-a', 'deliverable-b'],
      children: [
        { child: childA },
        {
          child: childDescriptor('child-b', ['src/b.ts'], 'fp-b', ['task-b'], ['deliverable-z']),
        },
      ],
    })
    expect(unknownDeliverable.ok).toBe(false)
    if (!unknownDeliverable.ok) expect(unknownDeliverable.code).toBe('INVALID')
    await assertPreserved()
    const incompleteDeliverables = await splitExecutionReservation(fixture.repo, options, {
      reservationId: broad.reservationId,
      expectedFingerprint: 'broad-fp',
      relinquishmentVerified: true,
      requiredDeliverables: ['deliverable-a', 'deliverable-b', 'deliverable-c'],
      children: [{ child: childA }, { child: childB }],
    })
    expect(incompleteDeliverables.ok).toBe(false)
    if (!incompleteDeliverables.ok) expect(incompleteDeliverables.code).toBe('INVALID')
    await assertPreserved()
    const overlappingTasks = await splitExecutionReservation(fixture.repo, options, {
      reservationId: broad.reservationId,
      expectedFingerprint: 'broad-fp',
      relinquishmentVerified: true,
      children: [
        {
          child: childDescriptor('child-a', ['src/a.ts'], 'fp-a', ['task-a', 'task-b'], []),
        },
        { child: childB },
      ],
    })
    expect(overlappingTasks.ok).toBe(false)
    if (!overlappingTasks.ok) expect(overlappingTasks.code).toBe('INVALID')
    await assertPreserved()
    const split = await splitExecutionReservation(fixture.repo, options, {
      reservationId: broad.reservationId,
      expectedFingerprint: 'broad-fp',
      relinquishmentVerified: true,
      requiredDeliverables: ['deliverable-a', 'deliverable-b'],
      children: [{ child: childA }, { child: childB }],
    })
    expect(split.ok).toBe(true)
    if (!split.ok) return
    expect(split.document.state.lanes['child-a']?.taskCoverage).toEqual(['task-a'])
    expect(split.document.state.lanes['child-b']?.taskCoverage).toEqual(['task-b'])
  })
})

describe('sibling worktree preparation and lane-root reservation', () => {
  it('plans canonical sibling identity, rejects aliases and bad revisions, and reserves no root on failed preparation', async () => {
    const fixture = await repoFixture({ linked: false })
    const expectedRoot = folded(join(fixture.parent, 'wt-exec-1-demo#1'))
    const planned = await planExecutionWorktree({
      workspace: fixture.repo,
      executionId: 'exec-1',
      laneId: 'demo#1',
      baseRevision: fixture.base.slice(0, 12),
    })
    expect(planned.ok).toBe(true)
    if (planned.ok) {
      expect(planned.spec.root).toBe(expectedRoot)
      expect(planned.spec.branch).toBe('lane/exec-1/demo#1')
      expect(planned.spec.baseRevision).toBe(fixture.base)
      expect(planned.spec.root.startsWith(`${folded(fixture.parent)}/wt-`)).toBe(true)
    }
    const aliasWorkspace = `${fixture.repo}${process.platform === 'win32' ? '\\' : '/'}..${process.platform === 'win32' ? '\\' : '/'}${basename(fixture.repo)}`
    const aliasedPlan = await planExecutionWorktree({
      workspace: aliasWorkspace,
      executionId: 'exec-1',
      laneId: 'demo#1',
      baseRevision: fixture.base,
    })
    expect(aliasedPlan.ok).toBe(true)
    if (aliasedPlan.ok) expect(aliasedPlan.spec.root).toBe(expectedRoot)
    const traversal = await planExecutionWorktree({
      workspace: fixture.repo,
      executionId: '../repo-evil',
      laneId: 'demo#1',
      baseRevision: fixture.base,
    })
    expect(traversal.ok).toBe(false)
    if (!traversal.ok) expect(traversal.code).toBe('INVALID_IDENTIFIER')
    const badRevision = await planExecutionWorktree({
      workspace: fixture.repo,
      executionId: 'exec-1',
      laneId: 'demo#1',
      baseRevision: 'not-a-commit',
    })
    expect(badRevision.ok).toBe(false)
    if (!badRevision.ok) expect(badRevision.code).toBe('INVALID_BASE_REVISION')

    const failed = await prepareExecutionWorktree({
      workspace: fixture.repo,
      executionId: 'exec-failed',
      laneId: 'lane-failed',
      baseRevision: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef',
      callId: 'call-failed',
      laneKey: 'lane-failed',
      session: 's1',
    })
    expect(failed.ok).toBe(false)
    if (!failed.ok) expect(failed.code).toBe('INVALID_BASE_REVISION')
    await expect(readFile(laneRootsPath(fixture), 'utf8')).rejects.toThrow()
    expect(existsSync(join(fixture.parent, 'wt-exec-failed-lane-failed'))).toBe(false)
  })

  it('prepares at the authorized revision, reserves the root before activation, and reuses its own call', async () => {
    const fixture = await repoFixture({ linked: false })
    const expectedRoot = folded(join(fixture.parent, 'wt-exec-1-demo#1'))
    const prepared = await prepareExecutionWorktree({
      workspace: fixture.repo,
      executionId: 'exec-1',
      laneId: 'demo#1',
      baseRevision: fixture.base,
      callId: 'call-1',
      laneKey: 'lane-tag: demo#1',
      session: 's1',
    })
    expect(prepared.ok).toBe(true)
    if (!prepared.ok) return
    expect(prepared.root).toBe(expectedRoot)
    expect(prepared.created).toBe(true)
    expect(prepared.reused).toBe(false)
    expect(prepared.branch).toBe('lane/exec-1/demo#1')
    expect(prepared.baseRevision).toBe(fixture.base)
    expect(prepared.laneRootStatus).toBe('pending')
    expect(existsSync(prepared.path)).toBe(true)
    expect(await readText(join(prepared.path, 'src', 'a.ts'))).toBe('export const a = 1\n')
    const roots = JSON.parse(await readFile(laneRootsPath(fixture), 'utf8')) as {
      reservations: Array<{
        root: string
        callId: string
        laneKey: string
        session: string
        status: string
      }>
    }
    expect(roots.reservations).toHaveLength(1)
    expect(roots.reservations[0]).toMatchObject({
      root: expectedRoot,
      callId: 'call-1',
      laneKey: 'lane-tag: demo#1',
      session: 's1',
      status: 'pending',
    })

    const reused = await prepareExecutionWorktree({
      workspace: fixture.repo,
      executionId: 'exec-1',
      laneId: 'demo#1',
      baseRevision: fixture.base,
      callId: 'call-1',
      laneKey: 'lane-tag: demo#1',
      session: 's1',
    })
    expect(reused.ok).toBe(true)
    if (reused.ok) {
      expect(reused.reused).toBe(true)
      expect(reused.created).toBe(false)
      expect(reused.root).toBe(expectedRoot)
    }
    const rootConflict = await prepareExecutionWorktree({
      workspace: fixture.repo,
      executionId: 'exec-1',
      laneId: 'demo#1',
      baseRevision: fixture.base,
      callId: 'call-other',
      laneKey: 'lane-tag: demo#1',
      session: 's2',
    })
    expect(rootConflict.ok).toBe(false)
    if (!rootConflict.ok) expect(rootConflict.code).toBe('ROOT_RESERVED')
    const rootsAfterConflict = JSON.parse(await readFile(laneRootsPath(fixture), 'utf8')) as {
      reservations: Array<{ callId: string; root: string }>
    }
    expect(rootsAfterConflict.reservations).toHaveLength(1)
    expect(rootsAfterConflict.reservations[0]?.callId).toBe('call-1')
  })

  it('preserves dirty worktrees and refuses a moved base revision without replacing content', async () => {
    const fixture = await repoFixture({ linked: false })
    const prepared = await prepareExecutionWorktree({
      workspace: fixture.repo,
      executionId: 'exec-1',
      laneId: 'demo#1',
      baseRevision: fixture.base,
      callId: 'call-1',
      laneKey: 'lane-tag: demo#1',
      session: 's1',
    })
    expect(prepared.ok).toBe(true)
    if (!prepared.ok) return
    const scratch = join(prepared.path, 'scratch.txt')
    await writeFile(scratch, 'preserve me\n', 'utf8')
    await writeFile(join(prepared.path, 'src', 'a.ts'), 'export const a = 99\n', 'utf8')
    const dirty = await prepareExecutionWorktree({
      workspace: fixture.repo,
      executionId: 'exec-1',
      laneId: 'demo#1',
      baseRevision: fixture.base,
      callId: 'call-dirty',
      laneKey: 'lane-tag: demo#1',
      session: 's1',
    })
    expect(dirty.ok).toBe(false)
    if (!dirty.ok) {
      expect(dirty.code).toBe('DIRTY_WORKTREE')
      expect(dirty.preserved).toBe(true)
    }
    expect(await readText(scratch)).toBe('preserve me\n')
    expect(await readText(join(prepared.path, 'src', 'a.ts'))).toBe('export const a = 99\n')
    git(prepared.path, 'add', '-A')
    git(prepared.path, '-c', 'commit.gpgsign=false', 'commit', '-m', 'preserved lane commit')
    const movedBase = await prepareExecutionWorktree({
      workspace: fixture.repo,
      executionId: 'exec-1',
      laneId: 'demo#1',
      baseRevision: fixture.base,
      callId: 'call-moved',
      laneKey: 'lane-tag: demo#1',
      session: 's1',
    })
    expect(movedBase.ok).toBe(false)
    if (!movedBase.ok) {
      expect(movedBase.code).toBe('BASE_REVISION_MISMATCH')
      expect(movedBase.preserved).toBe(true)
    }
    expect(await readText(scratch)).toBe('preserve me\n')
    expect(JSON.parse(await readFile(laneRootsPath(fixture), 'utf8')).reservations).toHaveLength(1)
  })

  it('preserves foreign directories, foreign worktrees, wrong branches and branches checked out elsewhere', async () => {
    const fixture = await repoFixture({ linked: false })
    const foreignPath = join(fixture.parent, 'wt-exec-foreign-lane-foreign')
    await mkdir(foreignPath, { recursive: true })
    await writeFile(join(foreignPath, 'marker.txt'), 'foreign\n', 'utf8')
    const foreign = await prepareExecutionWorktree({
      workspace: fixture.repo,
      executionId: 'exec-foreign',
      laneId: 'lane-foreign',
      baseRevision: fixture.base,
      callId: 'call-foreign',
      laneKey: 'lane-foreign',
      session: 's1',
    })
    expect(foreign.ok).toBe(false)
    if (!foreign.ok) {
      expect(foreign.code).toBe('FOREIGN_WORKTREE')
      expect(foreign.preserved).toBe(true)
    }
    expect(await readText(join(foreignPath, 'marker.txt'))).toBe('foreign\n')

    const otherRepo = join(fixture.parent, 'other-repo')
    await mkdir(otherRepo, { recursive: true })
    await writeFile(join(otherRepo, 'other.txt'), 'other\n', 'utf8')
    git(otherRepo, 'init')
    git(otherRepo, 'add', '-A')
    git(otherRepo, '-c', 'commit.gpgsign=false', 'commit', '-m', 'other init')
    const foreignWorktreePath = join(fixture.parent, 'wt-exec-linked-lane-linked')
    git(
      otherRepo,
      'worktree',
      'add',
      '-b',
      'lane/exec-linked/lane-linked',
      foreignWorktreePath,
      'HEAD',
    )
    const foreignWorktree = await prepareExecutionWorktree({
      workspace: fixture.repo,
      executionId: 'exec-linked',
      laneId: 'lane-linked',
      baseRevision: git(fixture.repo, 'rev-parse', 'HEAD'),
      callId: 'call-linked',
      laneKey: 'lane-linked',
      session: 's1',
    })
    expect(foreignWorktree.ok).toBe(false)
    if (!foreignWorktree.ok) {
      expect(foreignWorktree.code).toBe('FOREIGN_WORKTREE')
      expect(foreignWorktree.preserved).toBe(true)
    }
    expect(await readText(join(foreignWorktreePath, 'other.txt'))).toBe('other\n')

    const wrongBranchPath = join(fixture.parent, 'wt-exec-wrong-lane-wrong')
    git(fixture.repo, 'worktree', 'add', '-b', 'lane-other', wrongBranchPath, fixture.base)
    const wrongBranch = await prepareExecutionWorktree({
      workspace: fixture.repo,
      executionId: 'exec-wrong',
      laneId: 'lane-wrong',
      baseRevision: fixture.base,
      callId: 'call-wrong',
      laneKey: 'lane-wrong',
      session: 's1',
    })
    expect(wrongBranch.ok).toBe(false)
    if (!wrongBranch.ok) {
      expect(wrongBranch.code).toBe('BRANCH_CONFLICT')
      expect(wrongBranch.preserved).toBe(true)
    }
    expect(await readText(join(wrongBranchPath, 'src', 'a.ts'))).toBe('export const a = 1\n')

    const busyBranch = 'lane/exec-busy/lane-busy'
    const busyElsewhere = join(fixture.parent, 'wt-busy-elsewhere')
    git(fixture.repo, 'worktree', 'add', '-b', busyBranch, busyElsewhere, fixture.base)
    const busy = await prepareExecutionWorktree({
      workspace: fixture.repo,
      executionId: 'exec-busy',
      laneId: 'lane-busy',
      baseRevision: fixture.base,
      callId: 'call-busy',
      laneKey: 'lane-busy',
      session: 's1',
    })
    expect(busy.ok).toBe(false)
    if (!busy.ok) expect(busy.code).toBe('BRANCH_CONFLICT')
    expect(existsSync(join(fixture.parent, 'wt-exec-busy-lane-busy'))).toBe(false)
    expect(existsSync(join(busyElsewhere, 'src', 'a.ts'))).toBe(true)
    await expect(readFile(laneRootsPath(fixture), 'utf8')).rejects.toThrow()
  })

  it('refuses activation when an existing lane-root reservation belongs to another call', async () => {
    const fixture = await repoFixture({ linked: false })
    const root = folded(join(fixture.parent, 'wt-exec-reserved-lane-reserved'))
    const existing = await reserveLaneRoot(fixture.repo, {
      root,
      callId: 'existing-call',
      laneKey: 'existing-lane',
      session: 'existing-session',
    })
    expect(existing.ok).toBe(true)
    const prepared = await prepareExecutionWorktree({
      workspace: fixture.repo,
      executionId: 'exec-reserved',
      laneId: 'lane-reserved',
      baseRevision: fixture.base,
      callId: 'new-call',
      laneKey: 'new-lane',
      session: 'new-session',
    })
    expect(prepared.ok).toBe(false)
    if (!prepared.ok) {
      expect(prepared.code).toBe('ROOT_RESERVED')
      expect(prepared.preserved).toBe(true)
    }
    const stored = JSON.parse(await readFile(laneRootsPath(fixture), 'utf8')) as {
      reservations: Array<{ root: string; callId: string; laneKey: string }>
    }
    expect(stored.reservations).toHaveLength(1)
    expect(stored.reservations[0]).toMatchObject({
      root,
      callId: 'existing-call',
      laneKey: 'existing-lane',
    })
    expect(existsSync(join(fixture.parent, 'wt-exec-reserved-lane-reserved'))).toBe(true)
  })

  it('resolves HEAD in the canonical caller linked worktree and rejects verification against another base', async () => {
    const fixture = await repoFixture()
    await writeFile(join(fixture.sibling, 'src', 'b.ts'), 'export const b = 3\n', 'utf8')
    git(fixture.sibling, 'add', '-A')
    git(fixture.sibling, '-c', 'commit.gpgsign=false', 'commit', '-m', 'linked head')
    const linkedHead = git(fixture.sibling, 'rev-parse', 'HEAD')
    const mainHead = git(fixture.repo, 'rev-parse', 'HEAD')
    expect(linkedHead).not.toBe(mainHead)
    const planned = await planExecutionWorktree({
      workspace: fixture.sibling,
      executionId: 'exec-head',
      laneId: 'demo#1',
      baseRevision: 'HEAD',
    })
    expect(planned.ok).toBe(true)
    if (!planned.ok) return
    expect(planned.spec.baseRevision).toBe(linkedHead)
    const prepared = await prepareExecutionWorktree({
      workspace: fixture.sibling,
      executionId: 'exec-head',
      laneId: 'demo#1',
      baseRevision: 'HEAD',
      callId: 'call-head',
      laneKey: 'lane-head',
      session: 's1',
    })
    expect(prepared.ok).toBe(true)
    if (!prepared.ok) return
    expect(prepared.baseRevision).toBe(linkedHead)
    expect(prepared.created).toBe(true)
    expect(await readText(join(prepared.path, 'src', 'b.ts'))).toBe('export const b = 3\n')
    const verifiedFromLinked = await verifyExecutionWorktree({
      workspace: fixture.sibling,
      executionId: 'exec-head',
      laneId: 'demo#1',
      baseRevision: 'HEAD',
    })
    expect(verifiedFromLinked.ok).toBe(true)
    if (verifiedFromLinked.ok) expect(verifiedFromLinked.reused).toBe(true)
    const verifiedFromMain = await verifyExecutionWorktree({
      workspace: fixture.repo,
      executionId: 'exec-head',
      laneId: 'demo#1',
      baseRevision: 'HEAD',
    })
    expect(verifiedFromMain.ok).toBe(false)
    if (!verifiedFromMain.ok) expect(verifiedFromMain.code).toBe('BASE_REVISION_MISMATCH')
  })

  it('fails closed when the lane-root store cannot be resolved and keeps the verified common store', async () => {
    const fixture = await repoFixture({ linked: false })
    const nonGit = join(fixture.parent, 'not-a-git-worktree')
    await mkdir(nonGit, { recursive: true })
    await expect(laneRootStoreRoot(nonGit)).rejects.toBeInstanceOf(LaneRootStoreError)
    await expect(
      reserveLaneRoot(nonGit, {
        root: folded(join(fixture.parent, 'wt-outside')),
        callId: 'call-outside',
        laneKey: 'lane-outside',
        session: 'session-outside',
      }),
    ).rejects.toBeInstanceOf(LaneRootStoreError)
    await expect(readFile(join(nonGit, '.dsh', 'lane-roots.json'), 'utf8')).rejects.toThrow()
    const root = folded(join(fixture.parent, 'wt-exec-common-lane-common'))
    const existing = await reserveLaneRoot(fixture.repo, {
      root,
      callId: 'existing-call',
      laneKey: 'existing-lane',
      session: 'existing-session',
    })
    expect(existing.ok).toBe(true)
    const storeRoot = await laneRootStoreRoot(fixture.repo)
    expect(existsSync(join(storeRoot, '.dsh', 'lane-roots.json'))).toBe(true)
    const prepared = await prepareExecutionWorktree({
      workspace: fixture.repo,
      executionId: 'exec-common',
      laneId: 'lane-common',
      baseRevision: fixture.base,
      callId: 'new-call',
      laneKey: 'new-lane',
      session: 'new-session',
    })
    expect(prepared.ok).toBe(false)
    if (!prepared.ok) expect(prepared.code).toBe('ROOT_RESERVED')
    expect(existsSync(join(fixture.repo, '.dsh', 'lane-roots.json'))).toBe(false)
  })

  it('refuses to reuse the caller session linked worktree as a worker root', async () => {
    const fixture = await repoFixture({ linked: false })
    const laneRoot = join(fixture.parent, 'wt-exec-1-demo#1')
    git(fixture.repo, 'worktree', 'add', '-b', 'lane/exec-1/demo#1', laneRoot, fixture.base)
    const planned = await planExecutionWorktree({
      workspace: laneRoot,
      executionId: 'exec-1',
      laneId: 'demo#1',
      baseRevision: fixture.base,
    })
    expect(planned.ok).toBe(false)
    if (!planned.ok) expect(planned.code).toBe('PATH_CONFLICT')
    const prepared = await prepareExecutionWorktree({
      workspace: laneRoot,
      executionId: 'exec-1',
      laneId: 'demo#1',
      baseRevision: fixture.base,
      callId: 'call-self',
      laneKey: 'lane-self',
      session: 's1',
    })
    expect(prepared.ok).toBe(false)
    if (!prepared.ok) {
      expect(prepared.code).toBe('PATH_CONFLICT')
    }
    await expect(readFile(laneRootsPath(fixture), 'utf8')).rejects.toThrow()
    expect(await readText(join(laneRoot, 'src', 'a.ts'))).toBe('export const a = 1\n')
  })
})
