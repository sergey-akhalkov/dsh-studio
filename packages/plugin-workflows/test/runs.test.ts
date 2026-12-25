import { execFileSync } from 'node:child_process'
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  unlink,
  utimes,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { HostAuth } from '../src/host/host-auth.ts'
import {
  issueAdoptionReceipt,
  issueCompletionReceipt,
  listReceipts,
  readReceipt,
  receiptPath,
  receiptsDirectory,
} from '../src/host/receipts.ts'
import {
  cancelRun,
  INTERRUPTED_REASON,
  pendingStep,
  recoverRuns,
  resumeRun,
} from '../src/host/resume.ts'
import {
  activeStep,
  addViolation,
  assertRunSession,
  boundContext,
  createRun,
  DAY_MS,
  hasTamperedRuns,
  interruptEndedRun,
  listAuthenticatedRuns,
  listAuthenticatedRunsReporting,
  listingRevision,
  listRuns,
  liveSlotCount,
  mergeReviewPhases,
  openRunCount,
  pruneRuns,
  readAuthenticatedRun,
  readVerifiedSnapshot,
  requestStep,
  resetReviewAttemptPhases,
  reviewContextWithinBound,
  reviewDurations,
  runLimitExceeded,
  runPath,
  runStoreRevision,
  runsDirectory,
  runsDirectoryProbe,
  sessionRunsFor,
  setRunStatus,
  settleStep,
  stampReviewPhase,
  storedRuns,
  verifiedSnapshotPath,
  type WorkflowRun,
  writeRun,
  writeRunSync,
} from '../src/host/runs.ts'

const TEMP_DIRECTORIES: string[] = []

async function tempWorkspace(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'workflows-runs-'))
  TEMP_DIRECTORIES.push(directory)
  return directory
}

afterEach(async () => {
  await Promise.all(
    TEMP_DIRECTORIES.splice(0).map(async (directory) => {
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
    }),
  )
})

function auth(): HostAuth {
  return HostAuth.fromKey('test-runs-host-key-0123456789')
}

const DIGEST = 'a'.repeat(64)

function intakeRun(workspace: string, name: string, now: number, id?: string): WorkflowRun {
  return createRun({
    definition: 'change-intake',
    trigger: 'tool.pre-execute',
    session: 'session-1',
    workspace,
    context: { name },
    steps: ['requirements', 'approval'],
    now,
    ...(id === undefined ? {} : { id }),
  })
}

async function writeAndComplete(
  workspace: string,
  name: string,
  now: number,
  id?: string,
): Promise<WorkflowRun> {
  let run = intakeRun(workspace, name, now, id)
  run = settleStep(run, 'requirements', 'done', { at: now + 1 })
  run = settleStep(run, 'approval', 'done', { at: now + 2 })
  run = setRunStatus(run, 'completed', now + 3)
  await writeRun(workspace, run, auth())
  return run
}

describe('run store', () => {
  it('writes, signs, reloads, and atomically replaces one run', async () => {
    const workspace = await tempWorkspace()
    const run = intakeRun(workspace, 'auth', 1_000)
    await writeRun(workspace, run, auth())
    expect(await readAuthenticatedRun(workspace, run.id, auth())).toEqual(run)

    const advanced = settleStep(run, 'requirements', 'done', {
      at: 2_000,
      evidence: { kind: 'file', path: '.dsh/workflows/drafts/auth/requirements.md', bytes: 800 },
    })
    await writeRun(workspace, advanced, auth())
    const reloaded = await readAuthenticatedRun(workspace, run.id, auth())
    expect(reloaded?.steps[0]).toMatchObject({ state: 'done', evidence: { bytes: 800 } })
    expect(reloaded?.updatedAt).toBe(2_000)
    const names = await readdir(runsDirectory(workspace))
    expect(names).toEqual([`${run.id}.json`])
  })

  it('signs the captured review key and every trigger identity', async () => {
    const workspace = await tempWorkspace()
    const run = createRun({
      definition: 'task-review',
      trigger: 'turn.stopping',
      session: 'session-1',
      workspace,
      context: { name: 'auth', taskId: 'aaaaaaaaaaaaaaaa' },
      steps: ['review'],
      reviewKey: 'review:auth:task:aaaaaaaaaaaaaaaa',
      dedupeKey: 'task-review\u0000turn\u0000session-1\u00000',
      triggerKeys: ['task-review\u0000turn\u0000session-1\u00001'],
      now: 1_000,
    })
    await writeRun(workspace, run, auth())
    expect(await readAuthenticatedRun(workspace, run.id, auth())).toMatchObject({
      reviewKey: 'review:auth:task:aaaaaaaaaaaaaaaa',
      triggerKeys: ['task-review\u0000turn\u0000session-1\u00001'],
    })
    // The new fields are inside the signature: a hand edit invalidates the run.
    const file = runPath(workspace, run.id)
    const parsed = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>
    parsed.reviewKey = 'review:auth:task:bbbbbbbbbbbbbbbb'
    await writeFile(file, `${JSON.stringify(parsed, null, 2)}\n`, 'utf8')
    expect(await readAuthenticatedRun(workspace, run.id, auth())).toBeUndefined()
  })

  it('refuses an unsigned or modified run for authority', async () => {
    const workspace = await tempWorkspace()
    const run = await writeAndComplete(workspace, 'auth', 1_000)
    // A modified status must not authenticate.
    const file = runPath(workspace, run.id)
    const parsed = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>
    parsed.status = 'failed'
    await writeFile(file, `${JSON.stringify(parsed, null, 2)}\n`, 'utf8')
    expect(await readAuthenticatedRun(workspace, run.id, auth())).toBeUndefined()
    await expect(issueCompletionReceipt(workspace, run.id, DIGEST, auth(), 2_000)).rejects.toThrow(
      /unsigned, modified, or unreadable/u,
    )

    const unsigned = intakeRun(workspace, 'unsigned', 3_000)
    await mkdir(runsDirectory(workspace), { recursive: true })
    await writeFile(
      runPath(workspace, unsigned.id),
      `${JSON.stringify(unsigned, null, 2)}\n`,
      'utf8',
    )
    expect(await readAuthenticatedRun(workspace, unsigned.id, auth())).toBeUndefined()
    await expect(
      issueCompletionReceipt(workspace, unsigned.id, DIGEST, auth(), 4_000),
    ).rejects.toThrow(/unsigned, modified, or unreadable/u)
  })

  it('records evidence, violations, and status transitions in the file', async () => {
    const workspace = await tempWorkspace()
    let run = intakeRun(workspace, 'auth', 1_000)
    run = settleStep(run, 'requirements', 'done', {
      at: 1_100,
      evidence: { kind: 'tool', callId: 'call-1' },
    })
    run = addViolation(run, 'the turn closed with the requirements step open', {
      step: 'requirements',
      at: 1_200,
    })
    run = settleStep(run, 'approval', 'cancelled', { at: 1_300, reason: 'user cancelled' })
    run = setRunStatus(run, 'cancelled', 1_300)
    await writeRun(workspace, run, auth())
    const reloaded = await readAuthenticatedRun(workspace, run.id, auth())
    expect(reloaded?.status).toBe('cancelled')
    expect(reloaded?.violations[0]).toMatchObject({
      stepId: 'requirements',
      at: 1_200,
      reason: 'the turn closed with the requirements step open',
    })
    expect(reloaded?.steps[0]?.evidence).toEqual({ kind: 'tool', callId: 'call-1', ref: 'call-1' })
    expect(reloaded?.steps[1]?.reason).toBe('user cancelled')
  })

  it('persists the review input mode and fallback category across settlement', async () => {
    const workspace = await tempWorkspace()
    const reviewRun = (now: number, mode: 'snapshot' | 'live', fallbackReason?: string) => {
      const run = createRun({
        definition: 'task-review',
        trigger: 'turn.stopping',
        session: 'session-1',
        workspace,
        context: { name: 'auth', taskId: 'aaaaaaaaaaaaaaaa' },
        steps: ['review'],
        now,
      })
      return {
        ...run,
        steps: run.steps.map((step) =>
          step.id === 'review'
            ? {
                ...step,
                reviewMode: mode,
                ...(fallbackReason === undefined ? {} : { fallbackReason }),
              }
            : step,
        ),
      }
    }
    // The authenticated run exposes the selection before any verdict exists.
    const prepared = reviewRun(1_000, 'live', 'unmerged-index')
    await writeRun(workspace, prepared, auth())
    const reloaded = await readAuthenticatedRun(workspace, prepared.id, auth())
    expect(reloaded?.steps[0]).toMatchObject({
      state: 'open',
      reviewMode: 'live',
      fallbackReason: 'unmerged-index',
    })
    if (reloaded === undefined) throw new Error('expected the prepared run')
    // Settlement preserves the same diagnostic.
    const settled = settleStep(reloaded, 'review', 'blocked', {
      at: 2_000,
      reason: 'the review is settled on FINDINGS (1 P0/P1)',
    })
    await writeRun(workspace, settled, auth())
    expect((await readAuthenticatedRun(workspace, prepared.id, auth()))?.steps[0]).toMatchObject({
      state: 'blocked',
      reviewMode: 'live',
      fallbackReason: 'unmerged-index',
    })

    // A successful snapshot carries its mode and no fallback cause.
    const snapshot = reviewRun(3_000, 'snapshot')
    await writeRun(workspace, snapshot, auth())
    const snapshotStep = (await readAuthenticatedRun(workspace, snapshot.id, auth()))?.steps[0]
    expect(snapshotStep).toMatchObject({ reviewMode: 'snapshot' })
    expect(snapshotStep?.fallbackReason).toBeUndefined()

    // A legacy signed run without the optional fields stays readable.
    const legacy = intakeRun(workspace, 'legacy', 4_000)
    await writeRun(workspace, legacy, auth())
    const legacyRead = await readAuthenticatedRun(workspace, legacy.id, auth())
    expect(legacyRead).toEqual(legacy)
    expect(legacyRead?.steps[0]?.reviewMode).toBeUndefined()
  })

  it('carries bounded review-cycle phases and refuses a modified record', async () => {
    const workspace = await tempWorkspace()
    const complete = createRun({
      definition: 'task-review',
      trigger: 'turn.stopping',
      session: 'session-1',
      workspace,
      context: { name: 'auth', taskId: 'aaaaaaaaaaaaaaaa' },
      steps: ['review', 'complete-review'],
      now: 1_000,
    })
    const phased = stampReviewPhase(complete, 'review', {
      requestedAt: 900,
      admittedAt: 1_000,
      snapshotPreparedAt: 1_500,
      activationAt: 2_000,
      verdictAt: 9_000,
    })
    await writeRun(workspace, phased, auth())
    const reloaded = await readAuthenticatedRun(workspace, phased.id, auth())
    expect(reloaded?.steps[0]?.phases).toEqual({
      requestedAt: 900,
      admittedAt: 1_000,
      snapshotPreparedAt: 1_500,
      activationAt: 2_000,
      verdictAt: 9_000,
    })

    // A partial record and a run written before the contract stay readable.
    const partial = stampReviewPhase(complete, 'review', { requestedAt: 900, admittedAt: 1_000 })
    expect(partial.steps[0]?.phases).toEqual({ requestedAt: 900, admittedAt: 1_000 })
    const legacy = intakeRun(workspace, 'phases-legacy', 2_000)
    await writeRun(workspace, legacy, auth())
    expect(
      (await readAuthenticatedRun(workspace, legacy.id, auth()))?.steps[0]?.phases,
    ).toBeUndefined()

    // A repeated observation keeps the established event time; a replacement
    // attempt drops its own facts and keeps the cycle-level request/admission.
    expect(stampReviewPhase(phased, 'review', { requestedAt: 5 }).steps[0]?.phases).toMatchObject({
      requestedAt: 900,
    })
    expect(resetReviewAttemptPhases(phased, 'review').steps[0]?.phases).toEqual({
      requestedAt: 900,
      admittedAt: 1_000,
      verdictAt: 9_000,
    })

    // The phase values are covered by the signature: a modified file is refused.
    const file = runPath(workspace, phased.id)
    const raw = JSON.parse(await readFile(file, 'utf8')) as {
      steps: { phases: { verdictAt: number } }[]
    }
    raw.steps[0]!.phases.verdictAt = 1
    await writeFile(file, `${JSON.stringify(raw)}\n`, 'utf8')
    expect(await readAuthenticatedRun(workspace, phased.id, auth())).toBeUndefined()
  })

  it('merges phase facts from a replacement attempt without losing established events', () => {
    const workspace = '/workspace'
    const run = createRun({
      definition: 'task-review',
      trigger: 'turn.stopping',
      session: 'session-1',
      workspace,
      context: { name: 'auth', taskId: 'aaaaaaaaaaaaaaaa' },
      steps: ['review', 'complete-review'],
      now: 1_000,
    })
    const stored = stampReviewPhase(run, 'review', {
      requestedAt: 900,
      admittedAt: 1_000,
      snapshotPreparedAt: 3_000,
      activationAt: 4_000,
      verdictAt: 9_000,
    })
    // A replacement attempt prepared later: its own preparation and activation
    // replace the superseded attempt's, while the verdict keeps its event time.
    expect(
      mergeReviewPhases(stored.steps[0]?.phases, {
        requestedAt: 9_999,
        snapshotPreparedAt: 10_000,
        activationAt: 11_000,
        settledAt: 12_000,
      }),
    ).toEqual({
      requestedAt: 900,
      admittedAt: 1_000,
      snapshotPreparedAt: 10_000,
      activationAt: 11_000,
      verdictAt: 9_000,
      settledAt: 12_000,
    })
    // A stale snapshot's activation never attaches to the newer preparation.
    expect(
      mergeReviewPhases(
        { requestedAt: 900, admittedAt: 1_000, snapshotPreparedAt: 10_000 },
        { snapshotPreparedAt: 3_000, activationAt: 4_000 },
      ),
    ).toEqual({ requestedAt: 900, admittedAt: 1_000, snapshotPreparedAt: 10_000 })
    // An older stored activation is dropped when the incoming preparation is newer.
    expect(
      mergeReviewPhases(
        { snapshotPreparedAt: 3_000, activationAt: 4_000 },
        { snapshotPreparedAt: 10_000 },
      ),
    ).toEqual({ snapshotPreparedAt: 10_000 })
  })

  it('derives only measured review-cycle intervals and reports the rest as unknown', () => {
    // Equal observed endpoints are a measured zero, not missing data.
    expect(reviewDurations({ requestedAt: 100, admittedAt: 100 })).toEqual({ admission: 0 })
    // An absent activation leaves its own and the execution interval unknown.
    expect(
      reviewDurations({
        requestedAt: 100,
        admittedAt: 200,
        snapshotPreparedAt: 300,
        verdictAt: 400,
      }),
    ).toEqual({ admission: 100, snapshotPreparation: 100 })
    // An outstanding settlement keeps the post-verdict intervals unknown.
    expect(reviewDurations({ verdictAt: 400, coverageAt: 450, activationAt: 300 })).toEqual({
      reviewerExecution: 100,
      verdictToCoverage: 50,
    })
    // Out-of-order endpoints are invalid, never a negative measurement.
    expect(reviewDurations({ requestedAt: 500, admittedAt: 100 })).toEqual({})
    // A legacy run without the optional object has no measurements.
    expect(reviewDurations(undefined)).toEqual({})
  })

  it('prunes expired terminal runs first and keeps open runs and receipts', async () => {
    const workspace = await tempWorkspace()
    const oldCompleted = await writeAndComplete(workspace, 'old-done', 1_000)
    const oldRunning = intakeRun(workspace, 'old-open', 1_100, 'run-old-open-x')
    await writeRun(workspace, oldRunning, auth())
    const oldInterrupted = setRunStatus(
      intakeRun(workspace, 'old-interrupted', 1_150, 'run-old-int-x'),
      'interrupted',
      1_160,
    )
    await writeRun(workspace, oldInterrupted, auth())
    const recentCompleted = await writeAndComplete(workspace, 'recent-done', 2_000)
    const receipt = await issueCompletionReceipt(workspace, oldCompleted.id, DIGEST, auth(), 2_100)
    expect(receipt.signature).toMatch(/^[a-f0-9]{64}$/u)

    const now = 50 * DAY_MS
    await utimes(
      runPath(workspace, oldCompleted.id),
      new Date(now - 40 * DAY_MS),
      new Date(now - 40 * DAY_MS),
    )
    await utimes(
      runPath(workspace, oldRunning.id),
      new Date(now - 40 * DAY_MS),
      new Date(now - 40 * DAY_MS),
    )
    await utimes(
      runPath(workspace, oldInterrupted.id),
      new Date(now - 40 * DAY_MS),
      new Date(now - 40 * DAY_MS),
    )
    const result = await pruneRuns(workspace, { auth: auth(), now, retentionMs: 30 * DAY_MS })
    expect(result.removed).toContain(oldCompleted.id)
    expect(result.removed).not.toContain(oldRunning.id)
    expect(result.removed).not.toContain(oldInterrupted.id)
    const remaining = await listAuthenticatedRuns(workspace, auth())
    expect(remaining.map((run) => run.id)).toEqual(
      expect.arrayContaining([oldRunning.id, oldInterrupted.id, recentCompleted.id]),
    )
    // The receipt is not a run and survives pruning of the run it names.
    expect(await readReceipt(workspace, 'old-done', auth())).toMatchObject({ change: 'old-done' })
  })

  it('enforces the byte cap by removing the oldest terminal runs only', async () => {
    const workspace = await tempWorkspace()
    const first = await writeAndComplete(workspace, 'first', 1_000)
    const second = await writeAndComplete(workspace, 'second', 2_000)
    const open = intakeRun(workspace, 'open', 3_000, 'run-open-x')
    await writeRun(workspace, open, auth())
    const interrupted = setRunStatus(
      intakeRun(workspace, 'interrupted', 2_500, 'run-int-x'),
      'interrupted',
      2_600,
    )
    await writeRun(workspace, interrupted, auth())
    // The prune order is the file mtime; give the two terminal runs distinct
    // times so the oldest one is deterministic on a fast CI filesystem.
    await utimes(runPath(workspace, first.id), new Date(1_000), new Date(1_000))
    await utimes(runPath(workspace, second.id), new Date(2_000), new Date(2_000))
    const result = await pruneRuns(workspace, {
      auth: auth(),
      now: 4_000,
      retentionMs: 30 * DAY_MS,
      maxBytes: 2_000,
    })
    expect(result.removed).toContain(first.id)
    expect(result.removed).not.toContain(interrupted.id)
    expect(result.removed).not.toContain(open.id)
    expect(await readAuthenticatedRun(workspace, second.id, auth())).toBeDefined()
    expect(await readAuthenticatedRun(workspace, open.id, auth())).toBeDefined()
  })

  it('refuses a forged or unsigned receipt after a reload', async () => {
    const workspace = await tempWorkspace()
    await mkdir(join(workspace, '.dsh', 'workflows', 'receipts'), { recursive: true })
    const forged = {
      v: 1,
      kind: 'adoption',
      change: 'auth',
      digest: DIGEST,
      issuedAt: 1_000,
      workspaceKey: workspace,
      signature: 'f'.repeat(64),
    }
    await writeFile(receiptPath(workspace, 'auth'), `${JSON.stringify(forged, null, 2)}\n`, 'utf8')
    expect(await readReceipt(workspace, 'auth', auth())).toBeUndefined()
    await writeFile(
      receiptPath(workspace, 'auth'),
      `${JSON.stringify({ ...forged, signature: undefined }, null, 2)}\n`,
      'utf8',
    )
    expect(await readReceipt(workspace, 'auth', auth())).toBeUndefined()
    const valid = await issueAdoptionReceipt(workspace, 'auth', DIGEST, auth(), 2_000)
    expect((await readReceipt(workspace, 'auth', auth()))?.signature).toBe(valid.signature)
    const stored = JSON.parse(await readFile(receiptPath(workspace, 'auth'), 'utf8')) as Record<
      string,
      unknown
    >
    await writeFile(
      receiptPath(workspace, 'auth'),
      `${JSON.stringify({ ...stored, digest: 'b'.repeat(64) }, null, 2)}\n`,
      'utf8',
    )
    expect(await readReceipt(workspace, 'auth', auth())).toBeUndefined()
  })

  it('refuses a receipt for a run that is not a completed change-intake', async () => {
    const workspace = await tempWorkspace()
    const run = intakeRun(workspace, 'auth', 1_000)
    await writeRun(workspace, run, auth())
    await expect(issueCompletionReceipt(workspace, run.id, DIGEST, auth(), 2_000)).rejects.toThrow(
      /not a completed change-intake run/u,
    )
  })
})

describe('startup recovery and resume', () => {
  it('marks each unfinished previous-process run interrupted and never completes it', async () => {
    const workspace = await tempWorkspace()
    const running = intakeRun(workspace, 'running-name', 1_000)
    const blocked = setRunStatus(intakeRun(workspace, 'blocked-name', 1_100), 'blocked', 1_200)
    const completed = await writeAndComplete(workspace, 'done-name', 1_300)
    await writeRun(workspace, running, auth())
    await writeRun(workspace, blocked, auth())

    const result = await recoverRuns(workspace, auth(), 2_000)
    expect(result.recovered).toEqual(expect.arrayContaining([running.id, blocked.id]))
    expect(result.skipped).toContain(completed.id)
    const recovered = await listAuthenticatedRuns(workspace, auth())
    for (const id of [running.id, blocked.id]) {
      const run = recovered.find((entry) => entry.id === id)
      expect(run?.status).toBe('interrupted')
      expect(run?.reason).toBe(INTERRUPTED_REASON)
      expect(run?.steps.every((step) => step.state === 'open')).toBe(true)
    }
    expect(recovered.find((entry) => entry.id === completed.id)?.status).toBe('completed')
  })

  it('resumes an interrupted intake after create-change at spec without recreating anything', async () => {
    const workspace = await tempWorkspace()
    let run = createRun({
      definition: 'change-intake',
      trigger: 'tool.pre-execute',
      session: 'session-1',
      workspace,
      context: { name: 'auth', draftDir: '.dsh/workflows/drafts/auth' },
      steps: ['requirements', 'create-change', 'spec', 'approval'],
      now: 1_000,
    })
    run = settleStep(run, 'requirements', 'done', { at: 1_100 })
    run = settleStep(run, 'create-change', 'done', { at: 1_200 })
    await writeRun(workspace, run, auth())
    const recovery = await recoverRuns(workspace, auth(), 2_000)
    expect(recovery.recovered).toContain(run.id)

    const resumed = await resumeRun(workspace, run.id, auth(), 3_000)
    expect(resumed.stepId).toBe('spec')
    expect(resumed.run.status).toBe('running')
    expect(pendingStep(resumed.run)).toBe('spec')
    expect(resumed.run.steps.find((step) => step.id === 'create-change')?.state).toBe('done')
    expect(await readdir(join(workspace, 'openspec')).catch(() => undefined)).toBeUndefined()
    expect((await listAuthenticatedRuns(workspace, auth())).length).toBe(1)
  })

  it('cancels a resumed run and refuses a terminal run', async () => {
    const workspace = await tempWorkspace()
    const run = setRunStatus(intakeRun(workspace, 'auth', 1_000), 'blocked', 1_100)
    await writeRun(workspace, run, auth())
    await resumeRun(workspace, run.id, auth(), 2_000)
    const cancelled = await cancelRun(workspace, run.id, auth(), 3_000)
    expect(cancelled.status).toBe('cancelled')
    expect(cancelled.steps.find((step) => step.id === 'requirements')?.state).toBe('cancelled')
    await expect(cancelRun(workspace, run.id, auth(), 4_000)).rejects.toThrow(
      /is cancelled; it is not cancelable/u,
    )
    const completed = await writeAndComplete(workspace, 'other', 5_000)
    await expect(resumeRun(workspace, completed.id, auth(), 6_000)).rejects.toThrow(
      /only an interrupted, blocked, or failed run can be resumed/u,
    )
  })

  it('refuses to cancel a historical close-preparation timeout failure', async () => {
    const workspace = await tempWorkspace()
    const stored = {
      ...setRunStatus(intakeRun(workspace, 'auth', 1_000), 'failed', 1_200),
      reason: 'unfulfilled (close preparation timeout)',
    }
    await writeRun(workspace, stored, auth())
    await expect(cancelRun(workspace, stored.id, auth(), 2_000, 'session-1')).rejects.toThrow(
      /historical close-preparation timeout failure; it cannot be cancelled/u,
    )
    await expect(cancelRun(workspace, stored.id, auth(), 3_000)).rejects.toThrow(
      /historical close-preparation timeout failure; it cannot be cancelled/u,
    )
    expect(await readAuthenticatedRun(workspace, stored.id, auth())).toEqual(stored)
  })

  it('reopens a failed step when a failed run resumes', async () => {
    const workspace = await tempWorkspace()
    let run = intakeRun(workspace, 'auth', 1_000)
    run = settleStep(run, 'requirements', 'failed', {
      at: 1_100,
      reason: 'the step failed',
      attempts: 2,
      evidence: { kind: 'tool', callId: 'call-1', detail: 'failed' },
    })
    run = setRunStatus(run, 'failed', 1_200)
    await writeRun(workspace, run, auth())
    const resumed = await resumeRun(workspace, run.id, auth(), 2_000)
    expect(resumed.run.status).toBe('running')
    expect(resumed.stepId).toBe('requirements')
    const step = resumed.run.steps.find((entry) => entry.id === 'requirements')
    expect(step?.state).toBe('open')
    expect(step?.attempts).toBe(0)
    expect(step?.reason).toBeUndefined()
    expect(step?.evidence).toBeUndefined()
    expect((await readAuthenticatedRun(workspace, run.id, auth()))?.status).toBe('running')
  })

  it('refuses a stale advance after the session ended', () => {
    const run = intakeRun('/workspace', 'auth', 1_000)
    const interrupted = interruptEndedRun(run, true, 2_000)
    expect(interrupted?.status).toBe('interrupted')
    expect(interrupted?.reason).toContain('session ended')
    expect(interrupted?.steps).toEqual(run.steps)
    expect(interruptEndedRun(run, false)).toBeUndefined()
    const already = setRunStatus(run, 'interrupted', 2_000)
    expect(interruptEndedRun(already, true, 3_000)).toBeUndefined()
  })

  it('clears a failed run so it stops blocking the archive gate', async () => {
    const workspace = await tempWorkspace()
    let run = intakeRun(workspace, 'auth', 1_000)
    run = settleStep(run, 'requirements', 'failed', { at: 1_100, reason: 'the step failed' })
    run = setRunStatus(run, 'failed', 1_200)
    await writeRun(workspace, run, auth())
    const cancelled = await cancelRun(workspace, run.id, auth(), 2_000)
    expect(cancelled.status).toBe('cancelled')
    expect(cancelled.steps.find((step) => step.id === 'requirements')?.state).toBe('failed')
    await expect(cancelRun(workspace, run.id, auth(), 3_000)).rejects.toThrow(/is cancelled/u)
    const completed = await writeAndComplete(workspace, 'other', 4_000)
    await expect(cancelRun(workspace, completed.id, auth(), 5_000)).rejects.toThrow(
      /is completed; it is not cancelable/u,
    )
  })

  it('refuses a fabricated or modified completed run', async () => {
    const workspace = await tempWorkspace()
    const unsigned = setRunStatus(intakeRun(workspace, 'fake', 1_000), 'completed', 1_100)
    await mkdir(runsDirectory(workspace), { recursive: true })
    await writeFile(
      runPath(workspace, unsigned.id),
      `${JSON.stringify(unsigned, null, 2)}\n`,
      'utf8',
    )
    await expect(resumeRun(workspace, unsigned.id, auth(), 2_000)).rejects.toThrow(
      /unsigned, modified, or unreadable/u,
    )
    const signed = await writeAndComplete(workspace, 'real', 3_000)
    const file = runPath(workspace, signed.id)
    const parsed = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>
    parsed.status = 'interrupted'
    await writeFile(file, `${JSON.stringify(parsed, null, 2)}\n`, 'utf8')
    await expect(resumeRun(workspace, signed.id, auth(), 4_000)).rejects.toThrow(
      /unsigned, modified, or unreadable/u,
    )
  })
})

describe('run limits and scoping', () => {
  it('counts only open runs against maxRuns and scopes a step to its session', async () => {
    const workspace = await tempWorkspace()
    const open = intakeRun(workspace, 'open', 1_000)
    const completed = setRunStatus(intakeRun(workspace, 'done', 1_100), 'completed', 1_200)
    expect(openRunCount([open, completed])).toBe(1)
    expect(runLimitExceeded([open, completed], 1)).toBe(true)
    expect(runLimitExceeded([completed], 1)).toBe(false)
    expect(sessionRunsFor([open, completed], 'session-1')).toEqual([open])
    expect(sessionRunsFor([open], 'session-2')).toEqual([])
    expect(() => assertRunSession(open, 'session-2')).toThrow(
      /belongs to session "session-1".*cannot satisfy/u,
    )
    expect(() => assertRunSession(open, 'session-1')).not.toThrow()
  })

  it('does not let interrupted history fill the admission limit', async () => {
    const workspace = await tempWorkspace()
    const history = [
      setRunStatus(intakeRun(workspace, 'old-1', 1_000), 'interrupted', 1_100),
      setRunStatus(intakeRun(workspace, 'old-2', 1_200), 'interrupted', 1_300),
    ]
    const live = intakeRun(workspace, 'live', 1_400)
    // Interrupted runs stay resumable but never consume a slot; only a live one
    // does, so dead-session history cannot refuse a new start.
    expect(openRunCount([...history, live])).toBe(3)
    expect(liveSlotCount([...history, live])).toBe(1)
    expect(runLimitExceeded(history, 1)).toBe(false)
    expect(runLimitExceeded([...history, live], 2)).toBe(false)
    expect(runLimitExceeded([...history, live], 1)).toBe(true)
  })

  it('runs one requested step at a time and bounds the context', async () => {
    const workspace = await tempWorkspace()
    let run = intakeRun(workspace, 'auth', 1_000)
    run = requestStep(run, 'requirements', 1_100)
    expect(run.steps.find((step) => step.id === 'requirements')).toMatchObject({
      state: 'open',
      steers: 1,
    })
    expect(() => requestStep(run, 'approval', 1_200)).toThrow(/one main step runs at a time/u)
    run = requestStep(run, 'requirements', 1_300)
    expect(run.steps.find((step) => step.id === 'requirements')?.steers).toBe(2)

    const oversized = { name: 'auth', payload: 'x'.repeat(10_000) }
    const bounded = boundContext(oversized, 200)
    expect(bounded.truncated).toBe(true)
    expect(Buffer.byteLength(JSON.stringify(bounded), 'utf8')).toBeLessThan(200)
    const small = { name: 'auth' }
    expect(boundContext(small)).toEqual(small)
    // Automatic and explicit starts size the same unit differently: the explicit
    // form reserves its consumed marker, which can be the last few bytes.
    const base = { name: 'auth', taskIds: ['a'.repeat(200)] }
    const limit = Buffer.byteLength(JSON.stringify(base), 'utf8')
    expect(reviewContextWithinBound(base, limit)).toBe(true)
    expect(reviewContextWithinBound({ ...base, explicitReview: true }, limit)).toBe(false)
    const created = createRun({
      definition: 'change-intake',
      trigger: 'tool.pre-execute',
      session: 'session-1',
      workspace,
      context: oversized,
      steps: ['requirements'],
      now: 2_000,
    })
    expect(created.context.truncated).toBe(true)
  })
})

it('refuses a signed run copied from another workspace', async () => {
  const source = await tempWorkspace()
  const target = await tempWorkspace()
  const run = await writeAndComplete(source, 'auth', 1_000)
  const bytes = await readFile(runPath(source, run.id), 'utf8')
  await mkdir(runsDirectory(target), { recursive: true })
  await writeFile(runPath(target, run.id), bytes, 'utf8')
  expect(await readAuthenticatedRun(target, run.id, auth())).toBeUndefined()
  expect(await listAuthenticatedRuns(target, auth())).toEqual([])
  await expect(issueCompletionReceipt(target, run.id, DIGEST, auth())).rejects.toThrow()
  await expect(resumeRun(target, run.id, auth())).rejects.toThrow()
})

it('treats a missing run directory as an empty store', async () => {
  const workspace = await tempWorkspace()
  expect(await storedRuns(workspace)).toEqual([])
  expect(await listRuns(workspace)).toEqual([])
  expect(await listAuthenticatedRuns(workspace, auth())).toEqual([])
  expect(await hasTamperedRuns(workspace, auth())).toBe(false)
})

it('does not count a failed deletion as pruned', async () => {
  const workspace = await tempWorkspace()
  const first = await writeAndComplete(workspace, 'first', 1_000)
  const second = await writeAndComplete(workspace, 'second', 2_000)
  const firstSize = (await stat(runPath(workspace, first.id))).size
  const result = await pruneRuns(workspace, {
    auth: auth(),
    now: 4_000,
    retentionMs: 30 * DAY_MS,
    maxBytes: firstSize + 10,
    unlink: async (path) => {
      if (path.endsWith(`${first.id}.json`)) {
        throw Object.assign(new Error('denied'), { code: 'EPERM' })
      }
      await unlink(path)
    },
  })
  expect(result.removed).not.toContain(first.id)
  expect(result.removed).toContain(second.id)
  expect(await readAuthenticatedRun(workspace, first.id, auth())).toBeDefined()
})

it('keeps the previous authenticated file when asynchronous replacement fails', async () => {
  const workspace = await tempWorkspace()
  const original = await writeAndComplete(workspace, 'auth', 1_000)
  const updated = setRunStatus(original, 'cancelled', 2_000)
  await expect(
    writeRun(workspace, updated, auth(), {
      rename: async () => {
        throw new Error('rename failed')
      },
    }),
  ).rejects.toThrow(/rename failed/u)
  expect((await readAuthenticatedRun(workspace, original.id, auth()))?.status).toBe('completed')
})

it.runIf(process.platform === 'win32')(
  'retries a transient Windows replace and keeps the previous file readable meanwhile',
  async () => {
    const workspace = await tempWorkspace()
    const original = await writeAndComplete(workspace, 'auth', 1_000)
    const updated = setRunStatus(original, 'cancelled', 2_000)
    let attempts = 0
    await expect(
      writeRun(workspace, updated, auth(), {
        rename: async (from, to) => {
          attempts += 1
          // Every retry reuses the same prepared temp file and the destination
          // still holds the previous complete record.
          expect(await readAuthenticatedRun(workspace, original.id, auth())).toEqual(original)
          if (attempts < 3) throw Object.assign(new Error('busy'), { code: 'EPERM' })
          await rename(from, to)
        },
      }),
    ).resolves.toBe(true)
    expect(attempts).toBe(3)
    expect((await readAuthenticatedRun(workspace, original.id, auth()))?.status).toBe('cancelled')
    expect(
      (await readdir(runsDirectory(workspace))).filter((name) => name.endsWith('.tmp')),
    ).toEqual([])
  },
)

it.runIf(process.platform === 'win32')(
  'throws the original error after the bounded Windows retry budget',
  async () => {
    const workspace = await tempWorkspace()
    const original = await writeAndComplete(workspace, 'auth', 1_000)
    const updated = setRunStatus(original, 'cancelled', 2_000)
    let attempts = 0
    await expect(
      writeRun(workspace, updated, auth(), {
        rename: async () => {
          attempts += 1
          throw Object.assign(new Error('still busy'), { code: 'EPERM' })
        },
      }),
    ).rejects.toThrow(/still busy/u)
    expect(attempts).toBe(8)
    expect((await readAuthenticatedRun(workspace, original.id, auth()))?.status).toBe('completed')
    expect(
      (await readdir(runsDirectory(workspace))).filter((name) => name.endsWith('.tmp')),
    ).toEqual([])
  },
)

it.runIf(process.platform === 'win32')(
  'stops retrying a Windows replace when the run is cancelled',
  async () => {
    const workspace = await tempWorkspace()
    const original = await writeAndComplete(workspace, 'auth', 1_000)
    const updated = setRunStatus(original, 'cancelled', 2_000)
    let cancelled = false
    let attempts = 0
    await expect(
      writeRun(workspace, updated, auth(), {
        cancelled: () => cancelled,
        rename: async () => {
          attempts += 1
          cancelled = true
          throw Object.assign(new Error('busy'), { code: 'EPERM' })
        },
      }),
    ).resolves.toBe(false)
    expect(attempts).toBe(1)
    expect((await readAuthenticatedRun(workspace, original.id, auth()))?.status).toBe('completed')
  },
)

it('keeps the previous authenticated file when synchronous replacement fails', async () => {
  const workspace = await tempWorkspace()
  const original = await writeAndComplete(workspace, 'auth', 1_000)
  const updated = setRunStatus(original, 'cancelled', 2_000)
  expect(() =>
    writeRunSync(workspace, updated, auth(), {
      renameSync: () => {
        throw new Error('rename failed')
      },
    }),
  ).toThrow(/rename failed/u)
  expect((await readAuthenticatedRun(workspace, original.id, auth()))?.status).toBe('completed')
})

it('refuses a receipt copied from another workspace', async () => {
  const source = await tempWorkspace()
  const target = await tempWorkspace()
  const run = await writeAndComplete(source, 'auth', 1_000)
  await issueCompletionReceipt(source, run.id, DIGEST, auth(), 1_100)
  const bytes = await readFile(receiptPath(source, 'auth'), 'utf8')
  await mkdir(receiptsDirectory(target), { recursive: true })
  await writeFile(receiptPath(target, 'auth'), bytes, 'utf8')
  expect(await readReceipt(target, 'auth', auth())).toBeUndefined()
  expect(await listReceipts(target, auth())).toEqual([])
})

it('refuses run writes through a directory link that leaves the workspace', async () => {
  const workspace = await tempWorkspace()
  const external = await tempWorkspace()
  await mkdir(join(workspace, '.dsh', 'workflows'), { recursive: true })
  try {
    await symlink(
      external,
      join(workspace, '.dsh', 'workflows', 'runs'),
      process.platform === 'win32' ? 'junction' : 'dir',
    )
  } catch {
    return
  }
  const run = intakeRun(workspace, 'auth', 1_000)
  await expect(writeRun(workspace, run, auth())).rejects.toThrow(/escapes the workspace/u)
  expect(() => writeRunSync(workspace, run, auth())).toThrow(/escapes the workspace/u)
  expect(await readdir(external)).toEqual([])
})

it('refuses a receipt write through a directory link that leaves the workspace', async () => {
  const workspace = await tempWorkspace()
  const external = await tempWorkspace()
  await mkdir(join(workspace, '.dsh', 'workflows'), { recursive: true })
  try {
    await symlink(
      external,
      join(workspace, '.dsh', 'workflows', 'receipts'),
      process.platform === 'win32' ? 'junction' : 'dir',
    )
  } catch {
    return
  }
  await expect(issueAdoptionReceipt(workspace, 'auth', DIGEST, auth(), 1_000)).rejects.toThrow(
    /escapes the workspace/u,
  )
  expect(await readdir(external)).toEqual([])
})

it('keeps a truncated context under the byte cap even for oversized keys', () => {
  const bounded = boundContext({ ['k'.repeat(10_000)]: 'v' }, 200)
  expect(bounded.truncated).toBe(true)
  expect(Buffer.byteLength(JSON.stringify(bounded), 'utf8')).toBeLessThanOrEqual(200)
  const multibyte = boundContext({ ['é'.repeat(500)]: 'ü'.repeat(500) }, 200)
  expect(Buffer.byteLength(JSON.stringify(multibyte), 'utf8')).toBeLessThanOrEqual(200)
})

it('refuses a second request while a requested step is blocked', () => {
  const workspace = '/workspace'
  const run = createRun({
    definition: 'change-intake',
    trigger: 'tool.pre-execute',
    session: 'session-1',
    workspace,
    steps: ['requirements', 'spec'],
    id: 'run-blocked-step',
  })
  const first = requestStep(run, 'requirements', 1_100)
  const blocked = settleStep(first, 'requirements', 'blocked', { at: 1_200, reason: 'waiting' })
  expect(() => requestStep(blocked, 'spec', 1_300)).toThrow(/one main step runs at a time/u)
  const done = settleStep(blocked, 'requirements', 'done', { at: 1_400 })
  const second = requestStep(done, 'spec', 1_500)
  expect(activeStep(second)?.id).toBe('spec')
})

it('refuses a foreign-session resume or cancel', async () => {
  const workspace = await tempWorkspace()
  const run = setRunStatus(intakeRun(workspace, 'auth', 1_000), 'interrupted', 1_100)
  await writeRun(workspace, run, auth())
  await expect(resumeRun(workspace, run.id, auth(), 2_000, 'session-other')).rejects.toThrow(
    /belongs to session/u,
  )
  const unchanged = await readAuthenticatedRun(workspace, run.id, auth())
  expect(unchanged?.status).toBe('interrupted')
  const resumed = await resumeRun(workspace, run.id, auth(), 2_000, unchanged?.session)
  expect(resumed.run.status).toBe('running')

  const second = setRunStatus(intakeRun(workspace, 'auth-two', 1_000), 'interrupted', 1_100)
  await writeRun(workspace, second, auth())
  await expect(cancelRun(workspace, second.id, auth(), 2_000, 'session-other')).rejects.toThrow(
    /belongs to session/u,
  )
  expect((await readAuthenticatedRun(workspace, second.id, auth()))?.status).toBe('interrupted')
})

it('retains a failed run whose required step is still unresolved', async () => {
  const workspace = await tempWorkspace()
  const run = setRunStatus(intakeRun(workspace, 'auth', 1_000, 'run-unresolved'), 'failed', 1_100)
  await writeRun(workspace, run, auth())
  const old = 50 * DAY_MS
  await utimes(runPath(workspace, run.id), new Date(old), new Date(old))
  const result = await pruneRuns(workspace, {
    auth: auth(),
    now: old + 40 * DAY_MS,
    retentionMs: 30 * DAY_MS,
  })
  expect(result.removed).not.toContain(run.id)
  expect((await readAuthenticatedRun(workspace, run.id, auth()))?.status).toBe('failed')
})

it('reports a tampered run file', async () => {
  const workspace = await tempWorkspace()
  const run = intakeRun(workspace, 'auth', 1_000, 'run-tamper-check')
  await writeRun(workspace, run, auth())
  expect(await hasTamperedRuns(workspace, auth())).toBe(false)
  const file = runPath(workspace, run.id)
  const parsed = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>
  parsed.status = 'completed'
  await writeFile(file, `${JSON.stringify(parsed, null, 2)}\n`, 'utf8')
  expect(await hasTamperedRuns(workspace, auth())).toBe(true)
})

it('reports an unreadable stored run as an incomplete listing, never as absence', async () => {
  const workspace = await tempWorkspace()
  const run = intakeRun(workspace, 'unreadable', 1_000)
  await writeRun(workspace, run, auth())
  // A directory at a run path makes the file read fail with a non-ENOENT code.
  await mkdir(runPath(workspace, 'run-broken'), { recursive: true })
  const listing = await listAuthenticatedRunsReporting(workspace, auth())
  expect(listing.runs.map((entry) => entry.id)).toEqual([run.id])
  expect(listing.complete).toBe(false)
  await rm(runPath(workspace, 'run-broken'), { recursive: true })
  expect((await listAuthenticatedRunsReporting(workspace, auth())).complete).toBe(true)
})

it.runIf(process.platform === 'win32')(
  'keys one workspace under either drive-letter case',
  async () => {
    const workspace = await tempWorkspace()
    const before = runStoreRevision(workspace)
    await writeRun(workspace, intakeRun(workspace, 'case', 1_000), auth())
    const flipped = workspace.replace(/^[A-Za-z]:/u, (drive) =>
      drive === drive.toUpperCase() ? drive.toLowerCase() : drive.toUpperCase(),
    )
    expect(runStoreRevision(flipped)).toBe(before + 1)
  },
)

describe('verified history reuse by store revision', () => {
  /** The metadata-bound revision the listing writes and reads. */
  async function storeRevision(workspace: string): Promise<string> {
    return listingRevision(await storedRuns(workspace))
  }

  it('reuses another process’s verified listing at the same revision without re-verifying the files', async () => {
    const workspace = await tempWorkspace()
    const first = await writeAndComplete(workspace, 'one', 1_000, 'run-aaa-00000001')
    const second = await writeAndComplete(workspace, 'two', 2_000, 'run-aaa-00000002')
    const fullVerifications: number[] = []
    const verify = (): ReturnType<typeof listAuthenticatedRunsReporting> =>
      listAuthenticatedRunsReporting(workspace, auth(), {
        onFullVerification: () => {
          fullVerifications.push(1)
        },
      })
    const verified = await verify()
    expect(verified.complete).toBe(true)
    expect(verified.runs.map((run) => run.id).sort()).toEqual([first.id, second.id].sort())
    expect(fullVerifications).toHaveLength(1)
    const snapshot = JSON.parse(await readFile(verifiedSnapshotPath(workspace), 'utf8')) as Record<
      string,
      unknown
    >
    expect(snapshot.authority).toBe(auth().authority())
    expect(typeof snapshot.signature).toBe('string')
    expect(snapshot.revision).toBe(await storeRevision(workspace))
    // A second process at the same revision obtains the same result. The run
    // files are only stat, never read or parsed: the only remaining copy of the
    // state is the host-signed snapshot (removing a file would change the
    // revision and force a full verification).
    const reused = await verify()
    expect(fullVerifications).toHaveLength(1)
    expect(reused.runs).toEqual(verified.runs)
    expect(reused.complete).toBe(true)
  })

  it('binds an in-place replacement with a restored mtime to a new revision', async () => {
    const workspace = await tempWorkspace()
    const id = 'run-aaa-00000001'
    await writeAndComplete(workspace, 'one', 1_000, id)
    const target = runPath(workspace, id)
    const oneBytes = await readFile(target)
    const oneInfo = await stat(target)
    // The replacement has the same size and mtime; only its signed content
    // differs, the way another process would overwrite it in place.
    await writeAndComplete(workspace, 'two', 1_000, id)
    const twoBytes = await readFile(target)
    expect(twoBytes.length).toBe(oneBytes.length)
    await writeFile(target, oneBytes)
    await utimes(target, new Date(oneInfo.mtimeMs), new Date(oneInfo.mtimeMs))
    const verified = await listAuthenticatedRunsReporting(workspace, auth())
    expect(verified.complete).toBe(true)
    expect(verified.runs.find((run) => run.id === id)?.context.name).toBe('one')
    const revision = await storeRevision(workspace)
    const mtimeMs = (await stat(target)).mtimeMs
    await writeFile(target, twoBytes)
    await utimes(target, new Date(mtimeMs), new Date(mtimeMs))
    expect((await stat(target)).size).toBe(oneBytes.length)
    expect((await stat(target)).mtimeMs).toBe(mtimeMs)
    // A file with the same name, size, and mtime is still a different revision:
    // the change time moves on the overwrite and cannot be restored.
    expect(await storeRevision(workspace)).not.toBe(revision)
    let verifications = 0
    const reread = await listAuthenticatedRunsReporting(workspace, auth(), {
      onFullVerification: () => {
        verifications += 1
      },
    })
    expect(verifications).toBe(1)
    expect(reread.runs.find((run) => run.id === id)?.context.name).toBe('two')
  })

  it('publishes no revision for a record replaced between the listing and its verification', async () => {
    const workspace = await tempWorkspace()
    const id = 'run-aaa-00000001'
    const running = intakeRun(workspace, 'one', 1_000, id)
    await writeRun(workspace, running, auth())
    const target = runPath(workspace, id)
    const originalBytes = await readFile(target)
    const originalMtime = (await stat(target)).mtimeMs
    // The signed state a racing writer moves to after this process has already
    // listed the original, then restores once the read is done.
    await writeAndComplete(workspace, 'two', 2_000, id)
    const replacementBytes = await readFile(target)
    await writeFile(target, originalBytes)
    await utimes(target, new Date(originalMtime), new Date(originalMtime))
    let verifications = 0
    const first = await listAuthenticatedRunsReporting(workspace, auth(), {
      onFullVerification: async () => {
        verifications += 1
        // The record moves from running to completed between the revision the
        // listing computed and the bytes it is about to verify.
        await writeFile(target, replacementBytes)
      },
    })
    expect(verifications).toBe(1)
    expect(first.runs.find((run) => run.id === id)?.status).toBe('completed')
    // The read verified bytes outside the listing it started from, so it proved
    // no revision and must have published nothing: restoring the original bytes
    // afterwards moves the change time, which alone would hide a wrong snapshot.
    expect(first.complete).toBe(false)
    expect(first.revision).toBeUndefined()
    await expect(readFile(verifiedSnapshotPath(workspace), 'utf8')).rejects.toThrow(/ENOENT/u)
    // The racing writer restores the original. The first call proved a revision
    // no read ever saw, so it must have published nothing to reuse.
    await writeFile(target, originalBytes)
    await utimes(target, new Date(originalMtime), new Date(originalMtime))
    const second = await listAuthenticatedRunsReporting(workspace, auth(), {
      onFullVerification: () => {
        verifications += 1
      },
    })
    expect(verifications).toBe(2)
    expect(second.runs.find((run) => run.id === id)?.status).toBe('running')
  })

  it('proves a warm cross-process revision without reading a run file', async () => {
    const workspace = await tempWorkspace()
    const firstRun = await writeAndComplete(workspace, 'one', 1_000, 'run-aaa-00000001')
    const secondRun = await writeAndComplete(workspace, 'two', 2_000, 'run-aaa-00000002')
    const child = fileURLToPath(new URL('./runs-cache-child.mjs', import.meta.url))
    const runChild = <T>(args: string[]): T =>
      JSON.parse(execFileSync(process.execPath, [child, ...args], { encoding: 'utf8' })) as T
    type Counted = {
      readonly names: string[]
      readonly complete: boolean
      readonly verifications: number
      readonly reads: number
    }
    // Both processes sign with the same key as the records; a different key
    // would leave both listings empty and prove nothing.
    const key = 'test-runs-host-key-0123456789'
    const expected = [`${firstRun.id}:one`, `${secondRun.id}:two`].sort()
    // A first process verifies the history and publishes the signed snapshot.
    const first = runChild<Counted>(['read-counted', workspace, key])
    expect(first.verifications).toBe(1)
    expect(first.complete).toBe(true)
    expect(first.names).toEqual(expected)
    expect(first.names).toHaveLength(2)
    // A second process proves the same revision from the listing metadata and
    // the signed snapshot alone: the only file it reads is the snapshot itself.
    const second = runChild<Counted>(['read-counted', workspace, key])
    expect(second.verifications).toBe(0)
    expect(second.reads).toBe(1)
    expect(second.complete).toBe(true)
    expect(second.names).toEqual(expected)
    expect(second.names).toEqual(first.names)
  })

  it('reads a same-size, same-mtime replacement by another process instead of the published listing', async () => {
    const workspace = await tempWorkspace()
    const key = 'runs-cache-child-key-0123456789'
    const mtimeMs = 1_700_000_000_123
    const child = fileURLToPath(new URL('./runs-cache-child.mjs', import.meta.url))
    const runChild = <T>(args: string[]): T =>
      JSON.parse(execFileSync(process.execPath, [child, ...args], { encoding: 'utf8' })) as T
    type Read = {
      readonly first: { names: string[]; verifications: number; complete: boolean }
      readonly second: { names: string[]; verifications: number; complete: boolean }
    }
    // One process prepares two signed runs of identical length and, after the
    // first is written, the exact same mtime.
    const prepared = runChild<{
      id: string
      mtimeMs: number
      replacementSize: number
    }>(['prepare', workspace, key, String(mtimeMs)])
    const id = prepared.id
    expect(prepared.mtimeMs).toBe(mtimeMs)
    // A second process publishes a verified listing without a full read later.
    const published = runChild<Read>(['read', workspace, key])
    expect(published.first).toEqual({ names: [`${id}:one`], verifications: 1, complete: true })
    expect(published.second).toEqual({ names: [`${id}:one`], verifications: 0, complete: true })
    // A third process replaces the signed run with the other signed run: same
    // byte length and mtime, different content and signature.
    const target = runPath(workspace, id)
    const before = await stat(target)
    const replacement = await readFile(join(workspace, 'replacement.json'))
    expect(replacement.length).toBe(before.size)
    expect(prepared.replacementSize).toBe(before.size)
    await writeFile(target, replacement)
    await utimes(target, new Date(mtimeMs), new Date(mtimeMs))
    const after = await stat(target)
    expect(after.size).toBe(before.size)
    expect(after.mtimeMs).toBe(before.mtimeMs)
    // The published listing belongs to the old bytes: a fresh process must
    // verify the history again and report the replacement.
    const reread = runChild<Read>(['read', workspace, key])
    expect(reread.first).toEqual({ names: [`${id}:two`], verifications: 1, complete: true })
    expect(reread.second).toEqual({ names: [`${id}:two`], verifications: 0, complete: true })
  })

  it('verifies again after tampering instead of trusting altered evidence', async () => {
    const workspace = await tempWorkspace()
    const first = await writeAndComplete(workspace, 'one', 1_000, 'run-aaa-00000001')
    await writeAndComplete(workspace, 'two', 2_000, 'run-aaa-00000002')
    const fullVerifications: number[] = []
    const verify = (): ReturnType<typeof listAuthenticatedRunsReporting> =>
      listAuthenticatedRunsReporting(workspace, auth(), {
        onFullVerification: () => {
          fullVerifications.push(1)
        },
      })
    await verify()
    expect(fullVerifications).toHaveLength(1)
    // An altered run file changes the listing, so its revision no longer matches
    // the verified snapshot: the history is read again and the unsigned edit is
    // refused rather than carried over.
    const target = runPath(workspace, first.id)
    const raw = await readFile(target, 'utf8')
    await writeFile(target, raw.replace('"status": "completed"', '"status": "running"'), 'utf8')
    await utimes(target, new Date(), new Date())
    const after = await verify()
    expect(fullVerifications).toHaveLength(2)
    expect(after.runs.map((run) => run.id)).not.toContain(first.id)
  })

  it('rejects evidence another process added, replaced, or deleted since verification', async () => {
    const workspace = await tempWorkspace()
    const first = await writeAndComplete(workspace, 'one', 1_000, 'run-aaa-00000001')
    const second = await writeAndComplete(workspace, 'two', 2_000, 'run-aaa-00000002')
    await listAuthenticatedRunsReporting(workspace, auth())
    // A new file the host never signed cannot ride on the verified revision.
    await writeFile(
      runPath(workspace, 'run-aaa-00000003'),
      JSON.stringify({ ...first, id: 'run-aaa-00000003', status: 'completed' }),
      'utf8',
    )
    const added = await listAuthenticatedRunsReporting(workspace, auth())
    expect(added.runs.map((run) => run.id)).not.toContain('run-aaa-00000003')
    expect(added.runs).toHaveLength(2)
    // A deletion removes the run from the current revision.
    await unlink(runPath(workspace, first.id))
    const deleted = await listAuthenticatedRunsReporting(workspace, auth())
    expect(deleted.runs.map((run) => run.id)).toEqual([second.id])
    // An in-place replacement carries the new signed state and nothing else.
    const replaced = await writeAndComplete(workspace, 'two', 2_000, second.id)
    const after = await listAuthenticatedRunsReporting(workspace, auth())
    expect(after.runs.map((run) => run.id)).toEqual([replaced.id])
  })

  it('ignores a forged snapshot and a snapshot from another signing authority', async () => {
    const workspace = await tempWorkspace()
    const run = await writeAndComplete(workspace, 'one', 1_000, 'run-aaa-00000001')
    await listAuthenticatedRunsReporting(workspace, auth())
    const path = verifiedSnapshotPath(workspace)
    const record = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>
    const rows = record.runs as Array<Record<string, unknown>>
    // An edited snapshot fails its signature: the files are verified again.
    await writeFile(
      path,
      JSON.stringify({
        ...record,
        runs: [{ ...(rows[0] as Record<string, unknown>), status: 'running' }],
      }),
      'utf8',
    )
    const afterForge = await listAuthenticatedRunsReporting(workspace, auth())
    expect(afterForge.runs.find((entry) => entry.id === run.id)?.status).toBe('completed')
    // Another signing authority can prove neither the snapshot nor the runs.
    const other = HostAuth.fromKey('another-host-key-0123456789')
    expect(
      await readVerifiedSnapshot(workspace, other, await storeRevision(workspace)),
    ).toBeUndefined()
    expect((await listAuthenticatedRunsReporting(workspace, other)).runs).toEqual([])
  })

  it('exposes the run store directory as a cheap cross-process change probe', async () => {
    const workspace = await tempWorkspace()
    expect(await runsDirectoryProbe(workspace)).toBe('absent')
    await writeAndComplete(workspace, 'one', 1_000, 'run-aaa-00000001')
    const firstWrite = await runsDirectoryProbe(workspace)
    expect(firstWrite).not.toBe('absent')
    await new Promise((resolve) => setTimeout(resolve, 20))
    await writeAndComplete(workspace, 'two', 2_000, 'run-aaa-00000002')
    expect(await runsDirectoryProbe(workspace)).not.toBe(firstWrite)
  })
})
