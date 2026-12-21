import { createHash } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { CheckpointHarness } from '../../plugin-goal-continuity/test/checkpoint-harness.ts'
import { HostAuth } from '../src/host/host-auth.ts'
import {
  hashSession,
  RECORDS_DIR,
  type RunView,
  readLocalReviewRecords,
  sessionRuns,
  workspaceRuns,
} from '../src/host/projection.ts'
import { createRun, readAuthenticatedRun, writeRun } from '../src/host/runs.ts'

const fixtures = fileURLToPath(new URL('./fixtures', import.meta.url))
const TEMP_DIRECTORIES: string[] = []

async function tempWorkspace(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'workflows-projection-'))
  TEMP_DIRECTORIES.push(directory)
  return directory
}

async function install(workspace: string, relative: string, fixture: string): Promise<string> {
  const target = join(workspace, relative)
  await mkdir(join(target, '..'), { recursive: true })
  await copyFile(join(fixtures, fixture), target)
  return target
}

async function writeRaw(workspace: string, relative: string, text: string): Promise<string> {
  const target = join(workspace, relative)
  await mkdir(join(target, '..'), { recursive: true })
  await writeFile(target, text, 'utf8')
  return target
}

async function writeJson(workspace: string, relative: string, value: unknown): Promise<string> {
  const target = join(workspace, relative)
  await mkdir(join(target, '..'), { recursive: true })
  await writeFile(target, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
  return target
}

async function fileHash(file: string): Promise<string> {
  return createHash('sha256')
    .update(await readFile(file))
    .digest('hex')
}

afterEach(async () => {
  await Promise.all(
    TEMP_DIRECTORIES.splice(0).map(async (directory) => {
      await rm(directory, { recursive: true, force: true })
    }),
  )
})

function checkpointRun(runs: readonly RunView[]): RunView | undefined {
  return runs.find((run) => run.source === 'checkpoint')
}

describe('checkpoint projection', () => {
  it('projects the requesting session and ignores another session hash', async () => {
    const workspace = await tempWorkspace()
    // Compute the producer directory independently of the adapter's helper.
    const producerHash = createHash('sha256').update('session-1').digest('hex').slice(0, 16)
    await install(workspace, `${'.dsh/work-checkpoints'}/${producerHash}/2.json`, 'checkpoint.json')
    await install(
      workspace,
      `${'.dsh/work-checkpoints'}/${hashSession('session-2')}/2.json`,
      'checkpoint.json',
    )
    const runs = await sessionRuns(workspace, 'session-1')
    const checkpoint = checkpointRun(runs)
    expect(checkpoint?.session).toBe('session-1')
    expect(checkpoint?.attribution).toBe('local')
    expect(checkpoint?.title).toBe('Checkpoint turn 2')
    expect(checkpoint?.steps.map((step) => step.id)).toEqual([
      'outcome',
      'lane:lane-a',
      'bottleneck',
      'next',
    ])
    expect(checkpoint?.steps.find((step) => step.id === 'bottleneck')?.state).toBe('lead_action')
    expect(checkpoint?.steps.find((step) => step.id === 'bottleneck')?.evidence).toBe(
      'packages/plugin-workflows',
    )
    expect(checkpoint?.steps.find((step) => step.id === 'next')?.evidence).toBe(
      'finish the projection test',
    )
    expect(checkpoint?.steps.find((step) => step.id === 'outcome')?.state).toBe('continue')
    expect(checkpoint?.steps.find((step) => step.id === 'lane:lane-a')?.state).toBe('running')
    expect(checkpoint?.status).toBe('running')
    expect(checkpoint?.steps.find((step) => step.id === 'lane:lane-a')?.evidence).toBe(
      'packages/plugin-workflows',
    )
    expect(checkpoint?.record).toContain(hashSession('session-1'))
    const other = await sessionRuns(workspace, 'session-2')
    expect(checkpointRun(other)?.session).toBe('session-2')
  })

  it('maps a done checkpoint to a done run with done outcome and lane states', async () => {
    const workspace = await tempWorkspace()
    await writeRaw(
      workspace,
      `${'.dsh/work-checkpoints'}/${hashSession('session-1')}/5.json`,
      JSON.stringify({
        version: 2,
        checkpoint: 'checkpoint-5-done',
        revision: 2,
        turn: 5,
        outcome: 'done',
        verified: ['all lanes done'],
        lanes: [
          {
            id: 'lane-a',
            owner: 'lead',
            scope: ['packages/plugin-workflows'],
            state: 'done',
            blockedBy: [],
          },
        ],
        laneAges: [{ id: 'lane-a', checkpoints: 2 }],
        bottleneck: {
          id: 'lane-a',
          owner: 'lead',
          action: 'lead_action',
          blockingLanes: [],
          targets: ['packages/plugin-workflows'],
        },
        bottleneckKey: 'lane-a:lead_action:packages/plugin-workflows',
        derivedRemaining: [],
        parallelComputed: false,
        next: 'archive the change',
        time: '2026-11-07T10:20:00.000Z',
        session: '[REDACTED]',
      }),
    )
    const run = checkpointRun(await sessionRuns(workspace, 'session-1'))
    expect(run?.status).toBe('done')
    expect(run?.steps.find((step) => step.id === 'outcome')?.state).toBe('done')
    expect(run?.steps.find((step) => step.id === 'lane:lane-a')?.state).toBe('done')
  })

  it('projects a checkpoint written by the real goal-continuity producer', async () => {
    const { harness, cleanup } = await CheckpointHarness.create({
      sessionId: 'producer-session',
    })
    try {
      harness.turnStart(1)
      const written = await harness.checkpoint({
        outcome: 'continue',
        verified: ['the producer harness wrote a record'],
        lanes: [
          {
            id: 'lane-a',
            owner: 'lead',
            scope: ['packages/plugin-workflows'],
            state: 'running',
            blockedBy: [],
          },
        ],
        bottleneck: {
          id: 'lane-a',
          owner: 'lead',
          action: 'lead_action',
          targets: ['packages/plugin-workflows'],
        },
        next: 'finish the producer-backed test',
      })
      expect(written.text).toContain('recorded')
      const producerHash = createHash('sha256')
        .update('producer-session')
        .digest('hex')
        .slice(0, 16)
      expect(written.text).toContain(producerHash)

      const runs = await sessionRuns(harness.workspace, harness.sessionId)
      const run = checkpointRun(runs)
      expect(run?.session).toBe('producer-session')
      expect(run?.attribution).toBe('local')
      expect(run?.status).toBe('running')
      expect(run?.steps.find((step) => step.id === 'outcome')?.state).toBe('continue')
      expect(run?.steps.find((step) => step.id === 'lane:lane-a')?.state).toBe('running')
      expect(run?.steps.find((step) => step.id === 'bottleneck')?.state).toBe('lead_action')
      expect(run?.steps.find((step) => step.id === 'next')?.evidence).toBe(
        'finish the producer-backed test',
      )
      expect(await sessionRuns(harness.workspace, 'foreign-session')).toEqual([])
    } finally {
      await cleanup()
    }
  })

  it('returns an empty state for a missing directory and an error row for a malformed file', async () => {
    const empty = await tempWorkspace()
    expect(await sessionRuns(empty, 'session-1')).toEqual([])

    const workspace = await tempWorkspace()
    const record = await writeRaw(
      workspace,
      `${'.dsh/work-checkpoints'}/${hashSession('session-1')}/1.json`,
      '{ broken json',
    )
    const runs = await sessionRuns(workspace, 'session-1')
    const error = runs.find((run) => run.source === 'checkpoint')
    expect(error?.error).toContain('.dsh/work-checkpoints')
    expect(error?.error).toContain('JSON')
    expect(error?.id).toBe('checkpoint:1')
    expect(record).toContain('1.json')

    const invalidOutcome = await writeRaw(
      workspace,
      `${'.dsh/work-checkpoints'}/${hashSession('session-1')}/3.json`,
      JSON.stringify({ outcome: 42, turn: 3, lanes: [], next: 'x' }),
    )
    const invalidRuns = await sessionRuns(workspace, 'session-1')
    expect(invalidRuns.find((run) => run.id === 'checkpoint:3')?.error).toContain(
      'missing or invalid outcome, turn, lanes, or next',
    )
    expect(invalidOutcome).toContain('3.json')

    await writeRaw(workspace, `${'.dsh/work-checkpoints'}/${hashSession('session-1')}/4.json`, '{}')
    const emptyRuns = await sessionRuns(workspace, 'session-1')
    expect(emptyRuns.find((run) => run.id === 'checkpoint:4')?.error).toContain(
      'missing or invalid outcome, turn, lanes, or next',
    )

    await writeRaw(
      workspace,
      `${'.dsh/work-checkpoints'}/${hashSession('session-1')}/6.json`,
      JSON.stringify({ outcome: 'continue', turn: 6, lanes: [null], next: 'x' }),
    )
    await writeRaw(
      workspace,
      `${'.dsh/work-checkpoints'}/${hashSession('session-1')}/7.json`,
      JSON.stringify({ outcome: 'continue', turn: 7, lanes: [], next: 'x' }),
    )
    const malformedRuns = await sessionRuns(workspace, 'session-1')
    expect(malformedRuns.find((run) => run.id === 'checkpoint:6')?.error).toContain(
      'missing or invalid outcome, turn, lanes, or next',
    )
    expect(malformedRuns.find((run) => run.id === 'checkpoint:7')?.error).toContain(
      'missing or invalid bottleneck',
    )

    const baseBottleneck = {
      id: 'lane-a',
      owner: 'lead',
      action: 'lead_action',
      targets: ['packages/plugin-workflows'],
    }
    await writeRaw(
      workspace,
      `${'.dsh/work-checkpoints'}/${hashSession('session-1')}/8.json`,
      JSON.stringify({
        outcome: 'continue',
        turn: 8,
        lanes: [],
        bottleneck: { ...baseBottleneck, action: 'not-a-remedy' },
        next: 'x',
      }),
    )
    await writeRaw(
      workspace,
      `${'.dsh/work-checkpoints'}/${hashSession('session-1')}/9.json`,
      JSON.stringify({
        outcome: 'continue',
        turn: 9,
        lanes: [],
        bottleneck: { ...baseBottleneck, targets: 42 },
        next: 'x',
      }),
    )
    await writeRaw(
      workspace,
      `${'.dsh/work-checkpoints'}/${hashSession('session-1')}/10.json`,
      JSON.stringify({
        outcome: 'continue',
        turn: 10,
        lanes: [],
        bottleneck: { id: 'lane-a', owner: 'lead', action: 'lead_action' },
        next: 'x',
      }),
    )
    const invalidBottlenecks = await sessionRuns(workspace, 'session-1')
    for (const turn of [8, 9, 10]) {
      expect(
        invalidBottlenecks.find((run) => run.id === `checkpoint:${String(turn)}`)?.error,
      ).toContain('missing or invalid bottleneck')
    }
  })
})

describe('native review projection', () => {
  it('ignores the .dsh/delegation scratch left by the removed plugin', async () => {
    const workspace = await tempWorkspace()
    await writeRaw(
      workspace,
      '.dsh/delegation/runs/run-old.json',
      JSON.stringify({ runId: 'run-old', state: 'completed' }),
    )
    await writeJson(workspace, '.dsh/delegation/task-review/change-x/tasks/aaaaaaaaaaaaaaaa.json', {
      rule: 'task-review',
      change: 'change-x',
      phase: 'task',
      scope: 'task',
      taskId: 'aaaaaaaaaaaaaaaa',
      digest: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      verdict: 'PASS',
      findings: [],
      target: { provider: 'codex-subagent' },
      session: 'session-1',
      runId: 'run-old',
      time: '2026-11-07T10:12:00.000Z',
    })
    expect(await workspaceRuns(workspace)).toEqual([])
  })

  it('reports a malformed native record as an error row naming the file', async () => {
    const workspace = await tempWorkspace()
    await writeRaw(
      workspace,
      '.dsh/workflows/records/task-review/change-x/tasks/bad.json',
      '{ broken json',
    )
    const row = (await workspaceRuns(workspace)).find((run) => run.error !== undefined)
    expect(row?.error).toContain('.dsh/workflows/records/task-review/change-x/tasks/bad.json')
  })

  it('keeps a canonical policy refusal readable with its reviewed input identity', async () => {
    const workspace = await tempWorkspace()
    const taskId = '0123456789abcdef'
    await writeJson(workspace, `${RECORDS_DIR}/task-review/change-x/tasks/${taskId}.json`, {
      definition: 'task-review',
      rule: 'task-review',
      change: 'change-x',
      phase: 'task',
      scope: 'task',
      taskId,
      digest: 'a'.repeat(64),
      refusalInputDigest: 'b'.repeat(64),
      verdict: 'ERROR',
      failureClass: 'permission',
      error:
        'CYBER_POLICY: the provider refused this review under its cybersecurity policy (Subagent failure (code: CYBER_POLICY)); no approval was produced',
      findings: [],
      target: { provider: 'codex-subagent' },
      reviewer: 'codex',
      runId: 'run-policy-00000001',
      time: '2026-11-07T10:12:00.000Z',
    })
    const read = await readLocalReviewRecords(workspace)
    expect(read.failures).toEqual([])
    const entry = read.records.find((candidate) => candidate.file.includes(taskId))
    expect(entry?.record).toMatchObject({
      verdict: 'ERROR',
      failureClass: 'permission',
      refusalInputDigest: 'b'.repeat(64),
    })
  })

  it('attributes a portable review only through a matching native local record', async () => {
    const workspace = await tempWorkspace()
    await install(
      workspace,
      'openspec/changes/add-workflow-observability/reviews/abc123.json',
      'portable-review.json',
    )
    const unattributed = (await workspaceRuns(workspace)).find(
      (run) => run.id === 'review:add-workflow-observability/0123456789abcdef',
    )
    expect(unattributed?.attribution).toBe('unattributed')
    expect(await sessionRuns(workspace, 'session-1')).toEqual([])

    await writeJson(
      workspace,
      `${RECORDS_DIR}/task-review/add-workflow-observability/tasks/abc123.json`,
      {
        rule: 'task-review',
        change: 'add-workflow-observability',
        phase: 'task',
        scope: 'task',
        taskId: '0123456789abcdef',
        digest: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        verdict: 'PASS',
        findings: [],
        target: { provider: 'codex-subagent' },
        session: 'session-1',
        runId: 'run-mw6abcde-99999999',
        time: '2026-11-07T10:12:00.000Z',
      },
    )
    const attributed = (await workspaceRuns(workspace)).find(
      (run) => run.id === 'review:add-workflow-observability/0123456789abcdef',
    )
    expect(attributed?.attribution).toBe('portable')
    expect(attributed?.session).toBe('session-1')
    expect(attributed?.steps.find((step) => step.id === 'verdict')?.at).toBe(
      Date.parse('2026-11-07T10:12:00.000Z'),
    )
    expect((await sessionRuns(workspace, 'session-1')).some((run) => run.source === 'review')).toBe(
      true,
    )
  })

  it('never modifies or deletes a native record it projects', async () => {
    const workspace = await tempWorkspace()
    const files = [
      await writeJson(
        workspace,
        `${RECORDS_DIR}/task-review/add-workflow-observability/tasks/abc123.json`,
        {
          rule: 'task-review',
          change: 'add-workflow-observability',
          phase: 'task',
          scope: 'task',
          taskId: '0123456789abcdef',
          digest: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
          verdict: 'PASS',
          findings: [],
          target: { provider: 'codex-subagent' },
          session: 'session-1',
          runId: 'run-mw6abcde-99999999',
          time: '2026-11-07T10:12:00.000Z',
        },
      ),
      await install(
        workspace,
        'openspec/changes/add-workflow-observability/reviews/abc123.json',
        'portable-review.json',
      ),
      await install(
        workspace,
        `${'.dsh/work-checkpoints'}/${hashSession('session-1')}/2.json`,
        'checkpoint.json',
      ),
    ]
    const before = await Promise.all(files.map(fileHash))
    await workspaceRuns(workspace)
    await sessionRuns(workspace, 'session-1')
    const after = await Promise.all(files.map(fileHash))
    expect(after).toEqual(before)
  })
})

describe('authenticated review diagnostics projection', () => {
  const KEY = 'a'.repeat(64)
  const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))

  it('projects verified mode, category, and durations from the matching step', async () => {
    const workspace = await tempWorkspace()
    const base = createRun({
      definition: 'task-review',
      trigger: 'turn.stopping',
      session: 'session-1',
      workspace,
      context: { name: 'auth' },
      steps: ['review', 'complete-review'],
      now: 1_000,
      id: 'run-latency',
    })
    const run = {
      ...base,
      steps: base.steps.map((step) =>
        step.id === 'review'
          ? {
              ...step,
              reviewMode: 'live' as const,
              fallbackReason: 'unmerged-index',
              phases: {
                requestedAt: 100,
                admittedAt: 150,
                snapshotPreparedAt: 150,
                activationAt: 200,
                verdictAt: 300,
                coverageAt: 350,
                settledAt: 400,
              },
            }
          : step,
      ),
    }
    await writeRun(workspace, run, auth)
    const lookup = (target: string, id: string) => readAuthenticatedRun(target, id, auth)
    const rawOnly = await workspaceRuns(workspace)
    expect(rawOnly.find((row) => row.source === 'workflow')?.steps[0]).not.toHaveProperty(
      'reviewMode',
    )
    const runs = await workspaceRuns(workspace, lookup)
    const step = runs
      .find((row) => row.source === 'workflow')
      ?.steps.find((row) => row.id === 'review')
    expect(step).toMatchObject({
      reviewMode: 'live',
      fallbackReason: 'unmerged-index',
      durations: {
        admission: 50,
        snapshotPreparation: 0,
        providerActivation: 50,
        reviewerExecution: 100,
        verdictToCoverage: 50,
        coverageToSettlement: 50,
        postVerdictCompletion: 100,
        totalCycle: 300,
      },
    })
  })

  it('omits tampered or unauthenticated diagnostics and keeps separate steps apart', async () => {
    const workspace = await tempWorkspace()
    const base = createRun({
      definition: 'spec-review',
      trigger: 'turn.stopping',
      session: 'session-1',
      workspace,
      context: { name: 'auth' },
      steps: ['review-a', 'review-b'],
      now: 1_000,
      id: 'run-two',
    })
    const run = {
      ...base,
      steps: [
        {
          ...base.steps[0]!,
          reviewMode: 'snapshot' as const,
          phases: { requestedAt: 100, admittedAt: 120 },
        },
        {
          ...base.steps[1]!,
          reviewMode: 'live' as const,
          fallbackReason: 'scratch-ignore' as const,
          phases: { requestedAt: 200, admittedAt: 260 },
        },
      ],
    }
    const file = join(workspace, '.dsh/workflows/runs/run-two.json')
    await writeRun(workspace, run, auth)
    const lookup = (target: string, id: string) => readAuthenticatedRun(target, id, auth)
    const verified = (await sessionRuns(workspace, 'session-1', lookup)).find(
      (row) => row.source === 'workflow',
    )
    expect(verified?.steps[0]?.durations).toMatchObject({
      admission: 20,
      snapshotPreparation: 'unknown',
    })
    expect(verified?.steps[0]?.durations).not.toHaveProperty('verdictToCoverage')
    expect(verified?.steps[1]).toMatchObject({
      reviewMode: 'live',
      fallbackReason: 'scratch-ignore',
      durations: { admission: 60 },
    })
    // A modified signed file supplies no diagnostic fields at all.
    const tampered = (await readFile(file, 'utf8')).replace(
      '"admittedAt": 120',
      '"admittedAt": 999',
    )
    await writeFile(file, tampered, 'utf8')
    const after = (await sessionRuns(workspace, 'session-1', lookup)).find(
      (row) => row.source === 'workflow',
    )
    expect(after?.steps[0]).not.toHaveProperty('reviewMode')
    expect(after?.steps[0]).not.toHaveProperty('durations')
    expect(after?.steps[1]).not.toHaveProperty('fallbackReason')
  })

  it('rejects diagnostics when an unsigned copy names another change, unit, or covered set', async () => {
    const workspace = await tempWorkspace()
    const authKey = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
    const signedSpec = createRun({
      definition: 'spec-review',
      trigger: 'turn.stopping',
      session: 'session-1',
      workspace,
      context: { name: 'auth' },
      steps: ['review'],
      now: 1_000,
      id: 'run-signed-spec',
    })
    await writeRun(
      workspace,
      {
        ...signedSpec,
        steps: [
          {
            ...signedSpec.steps[0]!,
            reviewMode: 'snapshot' as const,
            phases: { requestedAt: 100, admittedAt: 140 },
          },
        ],
      },
      authKey,
    )
    const signedTask = createRun({
      definition: 'task-review',
      trigger: 'turn.stopping',
      session: 'session-1',
      workspace,
      context: {
        name: 'auth',
        section: '1',
        sectionTitle: '1. Engine',
        taskId: '1111111111111111',
        taskIds: ['aaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbb'],
      },
      steps: ['review', 'complete-review'],
      now: 1_000,
      id: 'run-signed-task',
    })
    await writeRun(
      workspace,
      {
        ...signedTask,
        steps: signedTask.steps.map((step) =>
          step.id === 'review'
            ? {
                ...step,
                reviewMode: 'live' as const,
                fallbackReason: 'unmerged-index' as const,
                phases: { requestedAt: 200, admittedAt: 260 },
              }
            : step,
        ),
      },
      authKey,
    )
    const runsDirectory = join(workspace, '.dsh/workflows/runs')
    // Two unsigned copies reuse the signed ids while naming another change
    // and a different covered set; the signed files stay untouched.
    await writeFile(
      join(runsDirectory, 'run-copy-spec.json'),
      JSON.stringify({ ...signedSpec, context: { name: 'other' } }),
      'utf8',
    )
    await writeFile(
      join(runsDirectory, 'run-copy-task.json'),
      JSON.stringify({
        ...signedTask,
        context: {
          name: 'auth',
          section: '1',
          sectionTitle: '1. Engine',
          taskId: '1111111111111111',
          taskIds: ['aaaaaaaaaaaaaaaa'],
        },
      }),
      'utf8',
    )
    const lookup = (target: string, id: string) => readAuthenticatedRun(target, id, authKey)
    const rows = (await workspaceRuns(workspace, lookup)).filter((row) => row.source === 'workflow')
    expect(rows).toHaveLength(4)
    const foreign = rows.find((row) => row.title.includes('other'))
    expect(foreign).toBeDefined()
    expect(foreign?.steps[0]).not.toHaveProperty('reviewMode')
    expect(foreign?.steps[0]).not.toHaveProperty('durations')
    const withDiagnostics = rows.filter((row) =>
      row.steps.some((step) => step.reviewMode !== undefined),
    )
    expect(withDiagnostics).toHaveLength(2)
  })
})
