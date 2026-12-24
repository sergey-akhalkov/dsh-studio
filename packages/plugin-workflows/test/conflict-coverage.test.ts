import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { loadShippedDefinitions } from '../src/host/definitions.ts'
import { readSettledReviewRound } from '../src/host/review.ts'
import {
  liveReviewCovers,
  type ReviewDueEntry,
  type ReviewLiveEntry,
  type ReviewSettledEntry,
  settledReviewCovers,
} from '../src/host/review-status.ts'

const conflict = { baseHead: 'a'.repeat(40), branchHead: 'b'.repeat(40) }
const other = { baseHead: 'c'.repeat(40), branchHead: 'd'.repeat(40) }
const digest = 'e'.repeat(64)

const due: ReviewDueEntry = {
  session: 'session-1',
  change: 'auth',
  definition: 'integration-review',
  unit: 'integration',
  command: 'workflows(action: "start", definitionId: "integration-review", change: "auth")',
  digest,
  conflictAt: conflict,
}

const liveEntry = (overrides: Partial<ReviewLiveEntry> = {}): ReviewLiveEntry => ({
  session: 'session-1',
  runId: 'run-1',
  change: 'auth',
  definition: 'integration-review',
  unit: 'integration',
  state: 'live',
  attempt: 1,
  since: '2026-01-01T00:00:00.000Z',
  digest,
  ...overrides,
})

const settledEntry = (overrides: Partial<ReviewSettledEntry> = {}): ReviewSettledEntry => ({
  session: 'session-1',
  runId: 'run-1',
  change: 'auth',
  definition: 'integration-review',
  unit: 'integration',
  title: 'Integration review',
  state: 'settled',
  attempt: 1,
  since: '2026-01-01T00:00:00.000Z',
  verdict: 'PASS',
  findings: 0,
  classes: [],
  settledAt: '2026-01-01T00:00:00.000Z',
  digest,
  ...overrides,
})

describe('conflict identity in integration coverage', () => {
  it('does not let an absent or older conflict identity cover a new conflict row', () => {
    expect(liveReviewCovers(liveEntry(), due)).toBe(false)
    expect(liveReviewCovers(liveEntry({ conflictAt: other }), due)).toBe(false)
    expect(liveReviewCovers(liveEntry({ conflictAt: conflict }), due)).toBe(true)
    expect(settledReviewCovers(settledEntry(), due)).toBe(false)
    expect(settledReviewCovers(settledEntry({ conflictAt: other }), due)).toBe(false)
    expect(settledReviewCovers(settledEntry({ conflictAt: conflict }), due)).toBe(true)
    // No conflict obligation still accepts an ordinary same-digest PASS.
    const ordinary = { ...due, conflictAt: undefined }
    expect(settledReviewCovers(settledEntry(), ordinary)).toBe(true)
  })

  it('requires readSettledReviewRound to match the outstanding conflict identity', async () => {
    const root = await mkdtemp(join(tmpdir(), 'workflows-conflict-'))
    try {
      const definition = loadShippedDefinitions().find((entry) => entry.id === 'integration-review')
      if (definition === undefined) throw new Error('missing integration-review definition')
      const step = definition.steps[0]
      if (step === undefined) throw new Error('missing review step')
      const path = join(root, '.dsh/workflows/records/integration-review/auth/integration.json')
      await mkdir(join(path, '..'), { recursive: true })
      const record = (resolutionRevision?: unknown, reviewedHead?: string) => ({
        definition: 'integration-review',
        rule: 'integration-review',
        change: 'auth',
        phase: 'integration',
        scope: 'whole',
        workspace: root,
        digest,
        verdict: 'PASS',
        findings: [],
        conformance: [],
        target: { provider: 'codex-subagent' },
        time: '2026-01-01T00:00:00.000Z',
        ...(reviewedHead === undefined ? {} : { reviewedHead }),
        ...(resolutionRevision === undefined ? {} : { resolutionRevision }),
      })
      await writeFile(path, JSON.stringify(record()), 'utf8')
      expect(
        await readSettledReviewRound({
          workspace: root,
          definition,
          step,
          change: 'auth',
          digests: [digest],
          conflictAt: conflict,
        }),
      ).toBeUndefined()
      await writeFile(
        path,
        JSON.stringify(record({ head: 'f'.repeat(40), conflictAt: other })),
        'utf8',
      )
      expect(
        await readSettledReviewRound({
          workspace: root,
          definition,
          step,
          change: 'auth',
          digests: [digest],
          conflictAt: conflict,
        }),
      ).toBeUndefined()
      await writeFile(
        path,
        JSON.stringify(record({ head: 'f'.repeat(40), conflictAt: conflict })),
        'utf8',
      )
      // A matching conflict identity still needs a reviewed revision equal to
      // the resolution head.
      expect(
        await readSettledReviewRound({
          workspace: root,
          definition,
          step,
          change: 'auth',
          digests: [digest],
          conflictAt: conflict,
        }),
      ).toBeUndefined()
      await writeFile(
        path,
        JSON.stringify(record({ head: 'f'.repeat(40), conflictAt: conflict }, '9'.repeat(40))),
        'utf8',
      )
      expect(
        await readSettledReviewRound({
          workspace: root,
          definition,
          step,
          change: 'auth',
          digests: [digest],
          conflictAt: conflict,
        }),
      ).toBeUndefined()
      await writeFile(
        path,
        JSON.stringify(record({ head: 'f'.repeat(40), conflictAt: conflict }, 'f'.repeat(40))),
        'utf8',
      )
      expect(
        await readSettledReviewRound({
          workspace: root,
          definition,
          step,
          change: 'auth',
          digests: [digest],
          conflictAt: conflict,
        }),
      ).toMatchObject({ verdict: 'PASS' })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
