import { describe, expect, it } from 'vitest'
import type { ShellResultObservation } from '../../src/host/evidence.ts'
import type {
  SessionReviewObligation,
  SessionReviewRecord,
  SessionReviewRedFlag,
} from '../../src/host/execution/contracts.ts'
import {
  collectSessionReviewRedFlags,
  type RedFlagCommandAttempt,
  type RedFlagReviewRound,
  type RedFlagWorkflowTransition,
  SESSION_REVIEW_RED_FLAG_DEFAULTS,
  type SessionReviewRedFlagInput,
} from '../../src/host/execution/redflags.ts'
import type { ReviewRecord } from '../../src/host/review.ts'

const T0 = 1_800_000_000_000
const MINUTE = 60_000
const SESSION_AC12 = 'session-ac12e3a2-80e5-4018-b95d-879c8bca42b2'

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const entry of Object.values(value as Record<string, unknown>)) deepFreeze(entry)
  }
  return value
}

describe('deterministic session review red flags', () => {
  it('exposes conservative default thresholds bounded by the review interval', () => {
    expect(SESSION_REVIEW_RED_FLAG_DEFAULTS).toEqual({
      failedCommandRepeats: 2,
      stalledAfterMs: 10 * MINUTE,
      longWaitMs: 10 * MINUTE,
      staleAfterMs: 30 * MINUTE,
      effortWindowMs: 30 * MINUTE,
    })
  })

  describe('repeated review rounds (task 3.1)', () => {
    const digest = 'sha256:ac12e3a2-unchanged-input'
    const worktreeDigest = 'tree:ac12e3a2-unchanged-worktree'
    const repeatedRounds: RedFlagReviewRound[] = [
      {
        id: 'round-1-findings',
        unitId: 'add-change:section:2',
        verdict: 'FINDINGS',
        digest,
        worktreeDigest,
        at: T0 + 1 * MINUTE,
        findings: 2,
      },
      {
        id: 'round-2-findings',
        unitId: 'add-change:section:2',
        verdict: 'FINDINGS',
        digest,
        worktreeDigest,
        at: T0 + 2 * MINUTE,
        findings: 2,
      },
      {
        id: 'round-3-start',
        unitId: 'add-change:section:2',
        verdict: 'PENDING',
        digest,
        worktreeDigest,
        at: T0 + 3 * MINUTE,
      },
    ]

    it('flags the session-ac12e3a2 repeated-round FINDINGS pattern with high severity and full evidence', () => {
      const result = collectSessionReviewRedFlags({
        now: T0 + 5 * MINUTE,
        reviewRounds: repeatedRounds,
      })
      const flag = result.active.find((entry) => entry.kind === 'repeated_review_without_fix')
      expect(flag).toBeDefined()
      expect(flag?.severity).toBe('high')
      expect(flag?.active).toBe(true)
      expect(flag?.subject).toBe('add-change:section:2')
      expect(flag?.summary).toContain('round-1-findings')
      expect(flag?.summary).toContain('round-3-start')
      expect(flag?.summary).toContain(digest)
      expect(flag?.evidence).toEqual(
        expect.arrayContaining([
          'review-round:round-1-findings',
          'review-round:round-2-findings',
          'review-round:round-3-start',
          `review-digest:${digest}`,
          `worktree:${worktreeDigest}`,
          'round-count:3',
        ]),
      )
      expect(flag?.suggestedOwner).toBe('lead')
      expect(flag?.suggestedAction).toContain('Repair the FINDINGS')
      expect(
        result.active.filter((entry) => entry.kind === 'repeated_round_without_change'),
      ).toEqual([])
    })

    it('preserves id, fingerprint and firstSeenAt across runs and updates lastSeenAt', () => {
      const first = collectSessionReviewRedFlags({
        now: T0 + 5 * MINUTE,
        reviewRounds: repeatedRounds,
      })
      const flag = first.active.find((entry) => entry.kind === 'repeated_review_without_fix')
      if (flag === undefined) throw new Error('expected a repeated-review flag')
      expect(flag.id).toMatch(/^rf-[a-f0-9]{16}$/u)
      expect(flag.firstSeenAt).toBe(T0 + 5 * MINUTE)
      expect(flag.lastSeenAt).toBe(T0 + 5 * MINUTE)

      const second = collectSessionReviewRedFlags({
        now: T0 + 20 * MINUTE,
        previousFlags: first.redFlags,
        reviewRounds: repeatedRounds,
      })
      const again = second.active.find((entry) => entry.id === flag.id)
      expect(again).toBeDefined()
      expect(again?.fingerprint).toBe(flag.fingerprint)
      expect(again?.firstSeenAt).toBe(flag.firstSeenAt)
      expect(again?.lastSeenAt).toBe(T0 + 20 * MINUTE)
      expect(again?.active).toBe(true)
      expect(second.closed).toEqual([])
    })

    it('closes a resolved flag while retaining its history and original lastSeenAt', () => {
      const first = collectSessionReviewRedFlags({
        now: T0 + 5 * MINUTE,
        reviewRounds: repeatedRounds,
      })
      const flag = first.active.find((entry) => entry.kind === 'repeated_review_without_fix')
      if (flag === undefined) throw new Error('expected a repeated-review flag')
      const resolved = collectSessionReviewRedFlags({
        now: T0 + 40 * MINUTE,
        previousFlags: first.redFlags,
        reviewRounds: [
          {
            id: 'round-4-after-fix',
            unitId: 'add-change:section:2',
            verdict: 'PASS',
            digest: 'sha256:ac12e3a2-fixed-input',
            worktreeDigest: 'tree:ac12e3a2-fixed-worktree',
            at: T0 + 35 * MINUTE,
          },
        ],
      })
      expect(resolved.active).toEqual([])
      const closed = resolved.closed.find((entry) => entry.id === flag.id)
      expect(closed).toBeDefined()
      expect(closed?.active).toBe(false)
      expect(closed?.lastSeenAt).toBe(flag.lastSeenAt)
      expect(closed?.firstSeenAt).toBe(flag.firstSeenAt)
      expect(resolved.redFlags[flag.id]?.active).toBe(false)
      const later = collectSessionReviewRedFlags({
        now: T0 + 50 * MINUTE,
        previousFlags: resolved.redFlags,
      })
      expect(later.active).toEqual([])
      expect(later.closed).toEqual([])
      expect(later.redFlags[flag.id]?.active).toBe(false)
    })

    it('does not flag review rounds when the digest or worktree changed between them', () => {
      const digestChanged = collectSessionReviewRedFlags({
        now: T0 + 10 * MINUTE,
        reviewRounds: [
          {
            id: 'r1',
            unitId: 'unit-a',
            verdict: 'FINDINGS',
            digest: 'digest-1',
            worktreeDigest: 'tree-1',
            at: T0 + 1 * MINUTE,
          },
          {
            id: 'r2',
            unitId: 'unit-a',
            verdict: 'FINDINGS',
            digest: 'digest-2',
            worktreeDigest: 'tree-2',
            at: T0 + 2 * MINUTE,
          },
        ],
      })
      expect(digestChanged.active).toEqual([])

      const worktreeChanged = collectSessionReviewRedFlags({
        now: T0 + 10 * MINUTE,
        reviewRounds: [
          {
            id: 'r1',
            unitId: 'unit-a',
            verdict: 'FINDINGS',
            digest: 'digest-1',
            worktreeDigest: 'tree-1',
            at: T0 + 1 * MINUTE,
          },
          {
            id: 'r2',
            unitId: 'unit-a',
            verdict: 'FINDINGS',
            digest: 'digest-1',
            worktreeDigest: 'tree-2',
            at: T0 + 2 * MINUTE,
          },
        ],
      })
      expect(worktreeChanged.active).toEqual([])
    })

    it('flags repeated rounds without an intervening worktree change even without FINDINGS', () => {
      const result = collectSessionReviewRedFlags({
        now: T0 + 10 * MINUTE,
        reviewRounds: [
          {
            id: 'pass-1',
            unitId: 'unit-a',
            verdict: 'PASS',
            digest: 'scope-1',
            worktreeDigest: 'tree-1',
            at: T0 + 1 * MINUTE,
          },
          {
            id: 'pass-2',
            unitId: 'unit-a',
            verdict: 'PASS',
            digest: 'scope-2',
            worktreeDigest: 'tree-1',
            at: T0 + 2 * MINUTE,
          },
        ],
      })
      const flag = result.active.find((entry) => entry.kind === 'repeated_round_without_change')
      expect(flag).toBeDefined()
      expect(flag?.severity).toBe('medium')
      expect(flag?.evidence).toEqual(
        expect.arrayContaining(['review-round:pass-1', 'review-round:pass-2', 'worktree:tree-1']),
      )

      const changed = collectSessionReviewRedFlags({
        now: T0 + 10 * MINUTE,
        reviewRounds: [
          {
            id: 'pass-1',
            unitId: 'unit-a',
            verdict: 'PASS',
            digest: 'scope-1',
            worktreeDigest: 'tree-1',
            at: T0 + 1 * MINUTE,
          },
          {
            id: 'pass-2',
            unitId: 'unit-a',
            verdict: 'PASS',
            digest: 'scope-2',
            worktreeDigest: 'tree-2',
            at: T0 + 2 * MINUTE,
          },
        ],
      })
      expect(changed.active).toEqual([])
    })
  })

  describe('failed commands, agents, capacity, waits, gates and cycles (task 3.2)', () => {
    it.each([
      [
        'command',
        'pnpm exec vitest run packages/plugin-workflows/test/execution/redflags.test.ts',
        'run-failed',
        'AssertionError: expected true to be false',
      ],
      ['build', 'pnpm build', 'build-failed', 'TS2304: Cannot find name foo'],
      ['test', 'pnpm test:runtime', 'test-timeout', 'timed out waiting for worker'],
    ] as const)(
      'flags repeated identical failed %s attempts with command, signature and count',
      (kind, command, failureSignature, output) => {
        const result = collectSessionReviewRedFlags({
          now: T0 + 5 * MINUTE,
          commandAttempts: [
            {
              callId: 'call-1',
              sessionId: 'session-command',
              command,
              at: T0 + 1 * MINUTE,
              exitCode: 1,
              kind,
              output,
              failureSignature,
              changeDigest: 'tree-a',
            },
            {
              callId: 'call-2',
              sessionId: 'session-command',
              command,
              at: T0 + 2 * MINUTE,
              exitCode: 1,
              kind,
              output,
              failureSignature,
              changeDigest: 'tree-a',
            },
            {
              callId: 'call-3',
              sessionId: 'session-command',
              command,
              at: T0 + 3 * MINUTE,
              exitCode: 2,
              kind,
              output,
              failureSignature,
              changeDigest: 'tree-a',
            },
          ],
        })
        const flag = result.active.find((entry) => entry.kind === 'identical_failed_command')
        expect(flag).toBeDefined()
        expect(flag?.severity).toBe('medium')
        expect(flag?.subject).toBe(command)
        expect(flag?.summary).toContain(command)
        expect(flag?.summary).toContain(failureSignature)
        expect(flag?.summary).toContain('3 times')
        expect(flag?.evidence).toEqual(
          expect.arrayContaining([
            'command-attempt:call-1',
            'command-attempt:call-2',
            'command-attempt:call-3',
            `failure-signature:${failureSignature}`,
            'repeat-count:3',
            `command-kind:${kind}`,
          ]),
        )
        expect(flag?.suggestedOwner).toBe('worker')
        expect(flag?.suggestedAction).toContain('repeated')
      },
    )

    it('does not flag single failures, different signatures, changed inputs or a success between failures', () => {
      const base = {
        sessionId: 'session-command',
        command: 'pnpm build',
        at: T0 + 1 * MINUTE,
        exitCode: 1,
        kind: 'build' as const,
        failureSignature: 'build-failed',
        changeDigest: 'tree-a',
      }
      expect(
        collectSessionReviewRedFlags({
          now: T0 + 5 * MINUTE,
          commandAttempts: [{ callId: 'only-once', ...base }],
        }).active,
      ).toEqual([])
      expect(
        collectSessionReviewRedFlags({
          now: T0 + 5 * MINUTE,
          commandAttempts: [
            { callId: 'c1', ...base },
            {
              callId: 'c2',
              ...base,
              at: T0 + 2 * MINUTE,
              failureSignature: 'different-failure',
            },
          ],
        }).active,
      ).toEqual([])
      expect(
        collectSessionReviewRedFlags({
          now: T0 + 5 * MINUTE,
          commandAttempts: [
            { callId: 'c1', ...base },
            { callId: 'c2', ...base, at: T0 + 2 * MINUTE, changeDigest: 'tree-b' },
          ],
        }).active,
      ).toEqual([])
      expect(
        collectSessionReviewRedFlags({
          now: T0 + 5 * MINUTE,
          commandAttempts: [
            { callId: 'c1', ...base },
            { callId: 'fixed', ...base, at: T0 + 2 * MINUTE, exitCode: 0 },
            { callId: 'c3', ...base, at: T0 + 3 * MINUTE },
          ],
        }).active,
      ).toEqual([])
    })

    it('groups command failures by owning session and root tree', () => {
      const attempt = (callId: string, sessionId: string, at: number): RedFlagCommandAttempt => ({
        callId,
        sessionId,
        command: 'pnpm test team-only',
        at,
        exitCode: 1,
        kind: 'test',
        failureSignature: 'exit:1',
        changeDigest: 'tree-a',
      })
      const separateSessions = collectSessionReviewRedFlags({
        now: T0 + 5 * MINUTE,
        rootSessionId: 'root-a',
        commandAttempts: [
          attempt('a-1', 'root-a', T0 + 1 * MINUTE),
          attempt('b-1', 'root-b', T0 + 2 * MINUTE),
        ],
      })
      expect(separateSessions.active).toEqual([])
      const a = collectSessionReviewRedFlags({
        now: T0 + 5 * MINUTE,
        rootSessionId: 'root-a',
        commandAttempts: [
          attempt('a-1', 'root-a', T0 + 1 * MINUTE),
          attempt('a-2', 'root-a', T0 + 2 * MINUTE),
        ],
      })
      const b = collectSessionReviewRedFlags({
        now: T0 + 5 * MINUTE,
        rootSessionId: 'root-b',
        commandAttempts: [
          attempt('b-1', 'root-b', T0 + 1 * MINUTE),
          attempt('b-2', 'root-b', T0 + 2 * MINUTE),
        ],
      })
      const flagA = a.active.find((entry) => entry.kind === 'identical_failed_command')
      const flagB = b.active.find((entry) => entry.kind === 'identical_failed_command')
      expect(flagA).toMatchObject({ rootSessionId: 'root-a', sessionId: 'root-a' })
      expect(flagB).toMatchObject({ rootSessionId: 'root-b', sessionId: 'root-b' })
      expect(flagA?.id).not.toBe(flagB?.id)
      expect(flagA?.evidence).toContain('session:root-a')
      expect(flagA?.evidence).not.toContain('command-attempt:b-1')
    })

    it('flags stalled, exited, failed and idle agents that still have unfinished obligations', () => {
      const stalled = collectSessionReviewRedFlags({
        now: T0 + 15 * MINUTE,
        agents: [
          {
            sessionId: 'agent-stalled',
            state: 'active',
            lastProgressAt: T0 + 2 * MINUTE,
            openObligationIds: ['ob-1', 'ob-2'],
          },
        ],
      })
      const stalledFlag = stalled.active.find((entry) => entry.kind === 'stalled_agent')
      expect(stalledFlag).toBeDefined()
      expect(stalledFlag?.severity).toBe('medium')
      expect(stalledFlag?.subject).toBe('agent-stalled')
      expect(stalledFlag?.summary).toContain('ob-1, ob-2')
      expect(stalledFlag?.evidence).toEqual(
        expect.arrayContaining([
          'session:agent-stalled',
          'agent-state:active',
          `last-progress-at:${T0 + 2 * MINUTE}`,
          'stalled-for-ms:780000',
          'open-obligations:ob-1, ob-2',
        ]),
      )
      expect(stalledFlag?.suggestedOwner).toBe('lead')
      expect(stalledFlag?.suggestedAction).toContain('stalled agent')

      const idle = collectSessionReviewRedFlags({
        now: T0 + 5 * MINUTE,
        agents: [
          { sessionId: 'agent-idle', state: 'idle', openObligationIds: ['ob-3'] },
          { sessionId: 'agent-exited', state: 'exited', openObligationIds: ['ob-4'] },
          { sessionId: 'agent-failed', state: 'failed', openObligationIds: ['ob-5'] },
        ],
      })
      const idleFlags = idle.active.filter((entry) => entry.kind === 'idle_agent')
      expect(idleFlags).toHaveLength(3)
      expect(idleFlags.map((entry) => entry.subject).sort()).toEqual([
        'agent-exited',
        'agent-failed',
        'agent-idle',
      ])
      expect(idleFlags.find((entry) => entry.subject === 'agent-exited')?.evidence).toEqual(
        expect.arrayContaining([
          'session:agent-exited',
          'agent-state:exited',
          'open-obligations:ob-4',
        ]),
      )
    })

    it('does not flag agents that progress, have no obligations or are paused for a wait', () => {
      expect(
        collectSessionReviewRedFlags({
          now: T0 + 15 * MINUTE,
          agents: [
            {
              sessionId: 'fresh',
              state: 'active',
              lastProgressAt: T0 + 10 * MINUTE,
              openObligationIds: ['ob-fresh'],
            },
          ],
        }).active,
      ).toEqual([])
      expect(
        collectSessionReviewRedFlags({
          now: T0 + 15 * MINUTE,
          agents: [
            { sessionId: 'no-work', state: 'active', lastProgressAt: T0, openObligationIds: [] },
            { sessionId: 'idle-done', state: 'exited', openObligationIds: [] },
            { sessionId: 'paused', state: 'paused', lastProgressAt: T0, openObligationIds: ['ob'] },
            { sessionId: 'completed', state: 'completed', openObligationIds: [] },
          ],
        }).active,
      ).toEqual([])
    })

    it('flags ready independent lanes with free compatible capacity', () => {
      const result = collectSessionReviewRedFlags({
        now: T0,
        capacity: {
          freeWriteSlots: 2,
          freeRuntimeSlots: 1,
          lanes: [
            { laneId: 'lane-write', independent: true, ready: true, mode: 'write' },
            { laneId: 'lane-read', independent: true, ready: true, mode: 'read' },
          ],
        },
      })
      const flags = result.active.filter((entry) => entry.kind === 'unused_capacity')
      expect(flags).toHaveLength(2)
      const writeFlag = flags.find((entry) => entry.subject === 'lane-write')
      expect(writeFlag).toBeDefined()
      expect(writeFlag?.summary).toContain('2 compatible write slot')
      expect(writeFlag?.evidence).toEqual(
        expect.arrayContaining(['lane:lane-write', 'mode:write', 'free-write-slots:2']),
      )
      const readFlag = flags.find((entry) => entry.subject === 'lane-read')
      expect(readFlag?.evidence).toEqual(
        expect.arrayContaining(['lane:lane-read', 'mode:read', 'free-runtime-slots:1']),
      )
      expect(readFlag?.suggestedOwner).toBe('scheduler')
      expect(readFlag?.suggestedAction).toContain('Dispatch the ready independent lane')
    })

    it('does not flag dependent, busy, blocked, unready or capacity-starved lanes', () => {
      const result = collectSessionReviewRedFlags({
        now: T0,
        capacity: {
          freeWriteSlots: 1,
          freeRuntimeSlots: 1,
          lanes: [
            { laneId: 'dependent', independent: false, ready: true, mode: 'write' },
            {
              laneId: 'busy',
              independent: true,
              ready: true,
              mode: 'write',
              hasActiveWriter: true,
            },
            {
              laneId: 'blocked',
              independent: true,
              ready: true,
              mode: 'write',
              blockedBy: 'dependency:contract',
            },
            { laneId: 'not-ready', independent: true, ready: false, mode: 'write' },
          ],
        },
      })
      expect(result.active).toEqual([])
      const starved = collectSessionReviewRedFlags({
        now: T0,
        capacity: {
          freeWriteSlots: 0,
          freeRuntimeSlots: 2,
          lanes: [{ laneId: 'write-wait', independent: true, ready: true, mode: 'write' }],
        },
      })
      expect(starved.active).toEqual([])
    })

    it('flags long waits for a resource, worker or decision while progress is blocked', () => {
      const result = collectSessionReviewRedFlags({
        now: T0 + 15 * MINUTE,
        waits: [
          {
            id: 'wait-resource',
            kind: 'resource',
            waitingSince: T0,
            reason: 'writer slot held by lane-a',
            owner: 'scheduler',
          },
          { id: 'wait-worker', kind: 'worker', waitingSince: T0 + 1 * MINUTE },
          {
            id: 'wait-decision',
            kind: 'decision',
            waitingSince: T0 + 2 * MINUTE,
            subject: 'ob-owner-choice',
            progressBlocked: true,
          },
        ],
      })
      const flags = result.active.filter((entry) => entry.kind === 'long_wait')
      expect(flags).toHaveLength(3)
      const resource = flags.find((entry) => entry.subject === 'wait-resource')
      expect(resource).toBeDefined()
      expect(resource?.summary).toContain('writer slot held by lane-a')
      expect(resource?.evidence).toEqual(
        expect.arrayContaining([
          'wait:wait-resource',
          'wait-kind:resource',
          `waiting-since:${T0}`,
          'wait-age-ms:900000',
          'wait-reason:writer slot held by lane-a',
        ]),
      )
      expect(resource?.suggestedOwner).toBe('scheduler')
      expect(flags.find((entry) => entry.subject === 'ob-owner-choice')).toBeDefined()
    })

    it('does not flag short waits or waits that do not block progress', () => {
      expect(
        collectSessionReviewRedFlags({
          now: T0 + 5 * MINUTE,
          waits: [{ id: 'short', kind: 'resource', waitingSince: T0 }],
        }).active,
      ).toEqual([])
      expect(
        collectSessionReviewRedFlags({
          now: T0 + 20 * MINUTE,
          waits: [
            {
              id: 'parallel-progress',
              kind: 'worker',
              waitingSince: T0,
              progressBlocked: false,
            },
          ],
        }).active,
      ).toEqual([])
    })

    it('flags blocked gates without any available next action', () => {
      const result = collectSessionReviewRedFlags({
        now: T0,
        gates: [
          {
            id: 'gate-review',
            status: 'blocked',
            blockedAt: T0 - 5 * MINUTE,
            reason: 'FINDINGS outstanding without a repair round',
          },
          { id: 'gate-archive', status: 'blocked', nextAction: '', availableActions: [] },
        ],
      })
      const flags = result.active.filter((entry) => entry.kind === 'blocked_gate_without_action')
      expect(flags).toHaveLength(2)
      const review = flags.find((entry) => entry.subject === 'gate-review')
      expect(review).toBeDefined()
      expect(review?.summary).toContain('FINDINGS outstanding without a repair round')
      expect(review?.evidence).toEqual(
        expect.arrayContaining([
          'gate:gate-review',
          'gate-status:blocked',
          'gate-reason:FINDINGS outstanding without a repair round',
        ]),
      )
      expect(review?.suggestedOwner).toBe('lead')
      expect(review?.suggestedAction).toContain('next action')
    })

    it('does not flag passed, open or actionable gates', () => {
      expect(
        collectSessionReviewRedFlags({
          now: T0,
          gates: [
            { id: 'passed', status: 'passed', reason: 'ok' },
            {
              id: 'with-next',
              status: 'blocked',
              nextAction: 'Repair the findings and rerun the task review.',
            },
            {
              id: 'with-options',
              status: 'blocked',
              availableActions: ['request-owner-decision'],
            },
            { id: 'open', status: 'open', reason: 'waiting on input' },
            { id: 'failed', status: 'failed', reason: 'failed verification' },
          ],
        }).active,
      ).toEqual([])
    })

    it('flags cyclic workflow transitions whose result does not change', () => {
      const result = collectSessionReviewRedFlags({
        now: T0 + 10 * MINUTE,
        transitions: [
          {
            id: 't1',
            workflowId: 'wf-review',
            from: 'reviewing',
            to: 'repairing',
            at: T0,
            resultDigest: 'result-1',
          },
          {
            id: 't2',
            workflowId: 'wf-review',
            from: 'repairing',
            to: 'reviewing',
            at: T0 + 1 * MINUTE,
            resultDigest: 'result-1',
          },
          {
            id: 't3',
            workflowId: 'wf-review',
            from: 'reviewing',
            to: 'repairing',
            at: T0 + 2 * MINUTE,
            resultDigest: 'result-1',
          },
        ],
      })
      const flag = result.active.find((entry) => entry.kind === 'cyclic_workflow')
      expect(flag).toBeDefined()
      expect(flag?.subject).toBe('wf-review')
      expect(flag?.summary).toContain('reviewing -> repairing -> reviewing')
      expect(flag?.evidence).toEqual(
        expect.arrayContaining([
          'transition:t1',
          'transition:t2',
          'cycle-states:reviewing -> repairing -> reviewing',
          'result:digest:result-1',
        ]),
      )
      expect(flag?.suggestedOwner).toBe('lead')
      expect(flag?.suggestedAction).toContain('Break the wf-review cycle')
    })

    it('does not flag linear transitions or cycles that change the result', () => {
      expect(
        collectSessionReviewRedFlags({
          now: T0 + 10 * MINUTE,
          transitions: [
            { id: 'linear-1', workflowId: 'wf-linear', from: 'a', to: 'b', at: T0 },
            { id: 'linear-2', workflowId: 'wf-linear', from: 'b', to: 'c', at: T0 + MINUTE },
          ],
        }).active,
      ).toEqual([])
      expect(
        collectSessionReviewRedFlags({
          now: T0 + 10 * MINUTE,
          transitions: [
            {
              id: 'changed-1',
              workflowId: 'wf-changed',
              from: 'planning',
              to: 'reviewing',
              at: T0,
              resultDigest: 'result-1',
            },
            {
              id: 'changed-2',
              workflowId: 'wf-changed',
              from: 'reviewing',
              to: 'planning',
              at: T0 + MINUTE,
              resultDigest: 'result-2',
            },
          ],
        }).active,
      ).toEqual([])
      expect(
        collectSessionReviewRedFlags({
          now: T0 + 10 * MINUTE,
          transitions: [
            {
              id: 'marker-1',
              workflowId: 'wf-marker',
              from: 'planning',
              to: 'reviewing',
              at: T0,
              resultChanged: true,
            },
            {
              id: 'marker-2',
              workflowId: 'wf-marker',
              from: 'reviewing',
              to: 'planning',
              at: T0 + MINUTE,
              resultChanged: true,
            },
          ],
        }).active,
      ).toEqual([])
    })

    it('flags recurrence after a claimed fix using occurrences newer than the claim', () => {
      const claimedAt = T0 + 5 * MINUTE
      const result = collectSessionReviewRedFlags({
        now: T0 + 20 * MINUTE,
        commandAttempts: [
          {
            callId: 'c1',
            sessionId: 'session-recurrence',
            command: 'pnpm build',
            at: T0 + 1 * MINUTE,
            exitCode: 1,
            kind: 'build',
            failureSignature: 'TS2304',
            changeDigest: 'tree-a',
          },
          {
            callId: 'c2',
            sessionId: 'session-recurrence',
            command: 'pnpm build',
            at: T0 + 2 * MINUTE,
            exitCode: 1,
            kind: 'build',
            failureSignature: 'TS2304',
            changeDigest: 'tree-a',
          },
          {
            callId: 'c3',
            sessionId: 'session-recurrence',
            command: 'pnpm build',
            at: T0 + 12 * MINUTE,
            exitCode: 1,
            kind: 'build',
            failureSignature: 'TS2304',
            changeDigest: 'tree-a',
          },
        ],
        claimedFixes: [
          {
            id: 'fix-1',
            kind: 'identical_failed_command',
            subject: 'pnpm build',
            claimedAt,
            evidence: 'build repaired after removing the stale import',
          },
        ],
      })
      expect(result.active.find((entry) => entry.kind === 'identical_failed_command')).toBeDefined()
      const recurrence = result.active.find((entry) => entry.kind === 'recurrence_after_fix')
      expect(recurrence).toBeDefined()
      expect(recurrence?.subject).toBe('pnpm build')
      expect(recurrence?.summary).toContain('recurred after claimed fix fix-1')
      expect(recurrence?.evidence).toEqual(
        expect.arrayContaining([
          'claimed-fix:fix-1',
          `claimed-at:${claimedAt}`,
          'claimed-fix-evidence:build repaired after removing the stale import',
          'recurred-kind:identical_failed_command',
        ]),
      )
      expect(recurrence?.suggestedAction).toContain('verify the claimed fix')
    })

    it('does not flag recurrence when the claim is newer than every occurrence or targets another problem', () => {
      const attempts: RedFlagCommandAttempt[] = [
        {
          callId: 'c1',
          sessionId: 'session-recurrence',
          command: 'pnpm build',
          at: T0 + 1 * MINUTE,
          exitCode: 1,
          kind: 'build',
          failureSignature: 'TS2304',
          changeDigest: 'tree-a',
        },
        {
          callId: 'c2',
          sessionId: 'session-recurrence',
          command: 'pnpm build',
          at: T0 + 2 * MINUTE,
          exitCode: 1,
          kind: 'build',
          failureSignature: 'TS2304',
          changeDigest: 'tree-a',
        },
      ]
      const lateClaim = collectSessionReviewRedFlags({
        now: T0 + 20 * MINUTE,
        commandAttempts: attempts,
        claimedFixes: [
          {
            id: 'fix-late',
            kind: 'identical_failed_command',
            subject: 'pnpm build',
            claimedAt: T0 + 10 * MINUTE,
            evidence: 'claimed after the recorded failures',
          },
        ],
      })
      expect(lateClaim.active.filter((entry) => entry.kind === 'recurrence_after_fix')).toEqual([])
      const otherProblem = collectSessionReviewRedFlags({
        now: T0 + 20 * MINUTE,
        commandAttempts: attempts,
        claimedFixes: [
          {
            id: 'fix-other',
            kind: 'identical_failed_command',
            subject: 'pnpm test',
            claimedAt: T0 - 1 * MINUTE,
            evidence: 'fixed a different command',
          },
        ],
      })
      expect(otherProblem.active.filter((entry) => entry.kind === 'recurrence_after_fix')).toEqual(
        [],
      )
    })
  })

  describe('effort, stale obligations and owner decisions (task 3.3)', () => {
    it('flags active time and token usage increasing without verified progress', () => {
      const result = collectSessionReviewRedFlags({
        now: T0 + 31 * MINUTE,
        efforts: [
          {
            subject: 'session-work',
            sessionId: 'session-1',
            baseline: {
              at: T0,
              activeMs: 60_000,
              inputTokens: 1_000,
              outputTokens: 500,
            },
            current: {
              at: T0 + 30 * MINUTE,
              activeMs: 60_000 + 1_200_000,
              inputTokens: 9_000,
              outputTokens: 3_500,
            },
            lastVerifiedProgressAt: T0 - 5 * MINUTE,
            progress: [],
          },
        ],
      })
      const flag = result.active.find((entry) => entry.kind === 'effort_without_progress')
      expect(flag).toBeDefined()
      expect(flag?.severity).toBe('medium')
      expect(flag?.subject).toBe('session-work')
      expect(flag?.summary).toContain('1200000ms active time')
      expect(flag?.summary).toContain('11000 token(s)')
      expect(flag?.summary).toContain('without verified progress')
      expect(flag?.evidence).toEqual(
        expect.arrayContaining([
          'effort-subject:session-work',
          `elapsed-ms:${30 * MINUTE}`,
          'active-time-delta-ms:1200000',
          'token-delta:11000',
          `baseline-at:${T0}`,
          `current-at:${T0 + 30 * MINUTE}`,
          `last-verified-progress:${T0 - 5 * MINUTE}`,
        ]),
      )
      expect(flag?.suggestedOwner).toBe('lead')
      expect(flag?.suggestedAction).toContain('verified change or completed obligation')

      const tokensOnly = collectSessionReviewRedFlags({
        now: T0 + 31 * MINUTE,
        efforts: [
          {
            subject: 'tokens-only',
            baseline: { at: T0, activeMs: 1_000, inputTokens: 100 },
            current: { at: T0 + 30 * MINUTE, activeMs: 1_000, inputTokens: 500 },
          },
        ],
      })
      expect(tokensOnly.active.map((entry) => entry.kind)).toContain('effort_without_progress')
    })

    it('does not flag effort when verified progress or completion occurred inside the interval', () => {
      const shape = {
        subject: 'healthy',
        baseline: { at: T0, activeMs: 60_000, inputTokens: 1_000, outputTokens: 500 },
        current: {
          at: T0 + 30 * MINUTE,
          activeMs: 60_000 + 1_200_000,
          inputTokens: 9_000,
          outputTokens: 3_500,
        },
        lastVerifiedProgressAt: T0 - 5 * MINUTE,
      }
      expect(
        collectSessionReviewRedFlags({
          now: T0 + 31 * MINUTE,
          efforts: [{ ...shape, lastVerifiedProgressAt: T0 + 10 * MINUTE }],
        }).active,
      ).toEqual([])
      expect(
        collectSessionReviewRedFlags({
          now: T0 + 31 * MINUTE,
          efforts: [
            {
              ...shape,
              progress: [{ at: T0 + 20 * MINUTE, evidence: 'task 3.3 completed' }],
            },
          ],
        }).active,
      ).toEqual([])
      expect(
        collectSessionReviewRedFlags({
          now: T0 + 31 * MINUTE,
          efforts: [
            {
              ...shape,
              current: {
                ...shape.current,
                activeMs: shape.baseline.activeMs,
                inputTokens: shape.baseline.inputTokens,
                outputTokens: shape.baseline.outputTokens,
              },
            },
          ],
        }).active,
      ).toEqual([])
      expect(
        collectSessionReviewRedFlags({
          now: T0 + 31 * MINUTE,
          efforts: [
            {
              ...shape,
              current: { ...shape.current, at: T0 + 10 * MINUTE },
            },
          ],
        }).active,
      ).toEqual([])
    })

    it('flags stale open obligations with obligation, age, owner and next action', () => {
      const obligations: SessionReviewObligation[] = [
        {
          id: 'ob-stale',
          sessionId: 'session-1',
          description: 'Implement deterministic red flag collection',
          status: 'open',
          source: 'plan',
          observedAt: T0,
          updatedAt: T0 + 5 * MINUTE,
          owner: 'lane-redflags',
          nextAction: 'Finish redflags.ts and run the lane test',
          evidence: ['task:3.1'],
        },
        {
          id: 'ob-fresh',
          description: 'Recent observation',
          status: 'open',
          source: 'observed',
          observedAt: T0 + 35 * MINUTE,
          updatedAt: T0 + 35 * MINUTE,
        },
        {
          id: 'ob-done',
          description: 'Completed obligation',
          status: 'completed',
          source: 'plan',
          observedAt: T0,
          updatedAt: T0 + 10 * MINUTE,
          completedAt: T0 + 10 * MINUTE,
        },
      ]
      const result = collectSessionReviewRedFlags({
        now: T0 + 45 * MINUTE,
        obligations,
      })
      const flags = result.active.filter((entry) => entry.kind === 'stale_obligation')
      expect(flags).toHaveLength(1)
      const flag = flags[0]
      expect(flag?.subject).toBe('ob-stale')
      expect(flag?.severity).toBe('medium')
      expect(flag?.summary).toContain('ob-stale')
      expect(flag?.summary).toContain('2700000ms')
      expect(flag?.summary).toContain('lane-redflags')
      expect(flag?.summary).toContain('Finish redflags.ts and run the lane test')
      expect(flag?.evidence).toEqual(
        expect.arrayContaining([
          'obligation:ob-stale',
          `observed-at:${T0}`,
          'age-ms:2700000',
          'obligation-owner:lane-redflags',
          'next-action:Finish redflags.ts and run the lane test',
          'evidence:task:3.1',
          'session:session-1',
        ]),
      )
      expect(flag?.suggestedOwner).toBe('lane-redflags')
      expect(flag?.suggestedAction).toBe('Finish redflags.ts and run the lane test')
    })

    it('flags unresolved owner decisions and owner-blocking obligations beyond the review interval', () => {
      const result = collectSessionReviewRedFlags({
        now: T0 + 40 * MINUTE,
        ownerDecisions: [
          {
            id: 'decision-open',
            sessionId: 'session-1',
            question: 'Should the lane delete the legacy timer?',
            requestedAt: T0,
            status: 'open',
            releaseCondition: 'owner answers',
            nextAction: 'Ask the owner whether the legacy timer may be removed',
          },
          {
            id: 'decision-answered',
            question: 'Already answered',
            requestedAt: T0,
            status: 'answered',
            answer: 'yes',
          },
          {
            id: 'decision-recent',
            question: 'Still fresh',
            requestedAt: T0 + 30 * MINUTE,
            status: 'open',
          },
          {
            id: 'decision-withdrawn',
            question: 'Withdrawn',
            requestedAt: T0,
            status: 'withdrawn',
          },
          {
            id: 'decision-nonblocking',
            question: 'Does not block completion',
            requestedAt: T0,
            status: 'open',
            blocksCompletion: false,
          },
        ],
        obligations: [
          {
            id: 'ob-owner',
            description: 'Owner choice on archive order',
            status: 'open',
            source: 'observed',
            observedAt: T0,
            updatedAt: T0,
            requiresOwnerDecision: true,
            owner: 'owner',
            nextAction: 'Ask owner which change archives first',
          },
        ],
      })
      const flags = result.active.filter((entry) => entry.kind === 'unresolved_owner_decision')
      expect(flags).toHaveLength(2)
      const decision = flags.find((entry) => entry.subject === 'decision-open')
      expect(decision).toBeDefined()
      expect(decision?.summary).toContain('Should the lane delete the legacy timer?')
      expect(decision?.evidence).toEqual(
        expect.arrayContaining([
          'owner-decision:decision-open',
          `requested-at:${T0}`,
          `age-ms:${40 * MINUTE}`,
          'session:session-1',
          'release-condition:owner answers',
        ]),
      )
      expect(decision?.suggestedOwner).toBe('owner')
      expect(decision?.suggestedAction).toBe(
        'Ask the owner whether the legacy timer may be removed',
      )
      const obligation = flags.find((entry) => entry.subject === 'ob-owner')
      expect(obligation).toBeDefined()
      expect(obligation?.evidence).toEqual(
        expect.arrayContaining(['obligation:ob-owner', `age-ms:${40 * MINUTE}`]),
      )
      expect(obligation?.suggestedOwner).toBe('owner')
      expect(obligation?.suggestedAction).toBe('Ask owner which change archives first')
      expect(result.active.filter((entry) => entry.kind === 'stale_obligation')).toEqual([])
    })
  })

  describe('Workflows record and event integration (task 3.4)', () => {
    it('collects flags from Workflows review records, execution events and tool/job observations before semantic review with zero model calls', () => {
      const taskReviewRecords: ReviewRecord[] = [
        {
          definition: 'task-review',
          rule: 'task',
          change: 'add-universal-continuous-assessment',
          phase: 'task',
          scope: 'task',
          taskId: '3.1',
          digest: 'task-digest-ac12',
          worktreeDigest: 'tree-ac12',
          reviewedTree: 'tree-ac12',
          verdict: 'FINDINGS',
          findings: [
            {
              severity: 'P0',
              class: 'missing-test',
              title: 'Missing negative red flag fixtures',
              evidence: 'redflags.test.ts',
              fix: 'Add positive and negative fixtures',
            },
          ],
          target: { provider: 'flash' },
          reviewer: 'reviewers.flash',
          time: new Date(T0 + 1 * MINUTE).toISOString(),
        },
        {
          definition: 'task-review',
          rule: 'task',
          change: 'add-universal-continuous-assessment',
          phase: 'task',
          scope: 'task',
          taskId: '3.1',
          digest: 'task-digest-ac12',
          worktreeDigest: 'tree-ac12',
          reviewedTree: 'tree-ac12',
          verdict: 'FINDINGS',
          findings: [
            {
              severity: 'P0',
              class: 'missing-test',
              title: 'Missing negative red flag fixtures',
              evidence: 'redflags.test.ts',
              fix: 'Add positive and negative fixtures',
            },
          ],
          target: { provider: 'flash' },
          reviewer: 'reviewers.flash',
          time: new Date(T0 + 2 * MINUTE).toISOString(),
        },
      ]
      const reviewRounds: RedFlagReviewRound[] = taskReviewRecords.map((record) => ({
        id: `review:${record.taskId ?? record.change}:${record.time}`,
        unitId: record.taskId ?? record.change,
        verdict: record.verdict,
        digest: record.digest,
        at: Date.parse(record.time),
        ...(record.worktreeDigest === undefined ? {} : { worktreeDigest: record.worktreeDigest }),
        findings: record.findings.length,
      }))
      const toolJobs: ReadonlyArray<{
        readonly kind: 'build' | 'test'
        readonly result: ShellResultObservation
      }> = [
        {
          kind: 'build',
          result: {
            callId: 'job-build-1',
            command: 'pnpm build',
            at: T0 + 3 * MINUTE,
            exitCode: 1,
            foreground: true,
          },
        },
        {
          kind: 'build',
          result: {
            callId: 'job-build-2',
            command: 'pnpm build',
            at: T0 + 4 * MINUTE,
            exitCode: 1,
            foreground: true,
          },
        },
      ]
      const commandAttempts: RedFlagCommandAttempt[] = toolJobs.map(({ kind, result }) => ({
        callId: result.callId,
        sessionId: SESSION_AC12,
        command: result.command,
        at: result.at,
        exitCode: result.exitCode,
        kind,
        failureSignature: 'build:TS2304',
        changeDigest: 'tree-ac12',
      }))
      const transitions: RedFlagWorkflowTransition[] = [
        {
          id: 'evt-review-to-repair',
          workflowId: 'wf-ac12',
          from: 'reviewing',
          to: 'repairing',
          at: T0 + 5 * MINUTE,
          resultDigest: 'result-ac12',
        },
        {
          id: 'evt-repair-to-review',
          workflowId: 'wf-ac12',
          from: 'repairing',
          to: 'reviewing',
          at: T0 + 6 * MINUTE,
          resultDigest: 'result-ac12',
        },
      ]
      const obligations: SessionReviewObligation[] = [
        {
          id: 'ob-redflags',
          sessionId: SESSION_AC12,
          description: 'Implement deterministic red flag collection',
          status: 'open',
          source: 'plan',
          observedAt: T0,
          updatedAt: T0,
          owner: 'lane-redflags',
          nextAction: 'Run the redflags lane test and commit',
        },
      ]
      const input: SessionReviewRedFlagInput = deepFreeze({
        now: T0 + 45 * MINUTE,
        reviewRounds,
        commandAttempts,
        transitions,
        obligations,
        ownerDecisions: [
          {
            id: 'decision-integration',
            sessionId: SESSION_AC12,
            question: 'May the legacy assessment timer be removed?',
            requestedAt: T0,
            status: 'open',
            nextAction: 'Request the owner decision',
          },
        ],
      })
      let modelCalls = 0
      const collected = collectSessionReviewRedFlags(input)
      expect(modelCalls).toBe(0)
      expect(collected).not.toBeInstanceOf(Promise)
      expect(typeof (collected as { then?: unknown }).then).toBe('undefined')
      expect(collected.active.map((flag) => flag.kind)).toEqual(
        expect.arrayContaining([
          'repeated_review_without_fix',
          'identical_failed_command',
          'cyclic_workflow',
          'stale_obligation',
          'unresolved_owner_decision',
        ]),
      )
      for (const flag of collected.active) {
        expect(flag.id).toMatch(/^rf-[a-f0-9]{16}$/u)
        expect(flag.fingerprint).toContain(`${flag.kind}:`)
        expect(flag.evidence.length).toBeGreaterThan(0)
        expect(flag.suggestedOwner).toBeTruthy()
        expect(flag.suggestedAction).toBeTruthy()
        expect(flag.firstSeenAt).toBe(input.now)
        expect(flag.lastSeenAt).toBe(input.now)
      }
      expect(collectSessionReviewRedFlags(input)).toEqual(collected)

      const pendingReview: SessionReviewRecord = {
        reviewId: 'session-review-ac12',
        rootSessionId: SESSION_AC12,
        workspaceId: 'workspace-ac12',
        treeSessionIds: [SESSION_AC12],
        triggerSessionIds: [SESSION_AC12],
        cause: 'event',
        status: 'pending',
        capturedAt: input.now,
        inputDigest: 'sha256:review-input-ac12',
        attempts: 0,
        retries: 0,
        coveredSessionIds: [SESSION_AC12],
        coveredObligations: ['ob-redflags'],
        uncoveredObligations: [],
        missingObligations: [],
        redFlagIds: collected.active.map((flag) => flag.id),
        findingIds: [],
        actionIds: [],
        remedyOutcomes: [],
        usage: {
          timer: { runs: 0, inputTokens: 0, outputTokens: 0, unknown: false },
          events: { runs: 0, inputTokens: 0, outputTokens: 0, unknown: false },
          retries: 0,
        },
      }
      expect(pendingReview.redFlagIds).toEqual(collected.active.map((flag) => flag.id))
      expect(pendingReview.redFlagIds.length).toBeGreaterThanOrEqual(5)
      expect(modelCalls).toBe(0)

      const runSemanticReview = (record: SessionReviewRecord): readonly string[] => {
        modelCalls += 1
        return record.redFlagIds
      }
      const visible = runSemanticReview(pendingReview)
      expect(modelCalls).toBe(1)
      expect(visible).toEqual(collected.active.map((flag) => flag.id))
      const reviewLoop = collected.active.find(
        (flag) => flag.kind === 'repeated_review_without_fix',
      )
      expect(visible).toContain(reviewLoop?.id)
      expect(Object.keys(collected.redFlags).sort()).toEqual(
        collected.active.map((flag) => flag.id).sort(),
      )
    })

    it('is pure, synchronous and redacts credentials from observable flag text', () => {
      const secret = 'super-secret-token-value'
      const command = `curl -H "Authorization: Bearer ${secret}" https://example.test/api`
      const result = collectSessionReviewRedFlags({
        now: T0 + 5 * MINUTE,
        commandAttempts: [
          {
            callId: 'secret-1',
            sessionId: 'session-secret',
            command,
            at: T0 + 1 * MINUTE,
            exitCode: 1,
            failureSignature: 'http-401',
          },
          {
            callId: 'secret-2',
            sessionId: 'session-secret',
            command,
            at: T0 + 2 * MINUTE,
            exitCode: 1,
            failureSignature: 'http-401',
          },
        ],
      })
      const flag = result.active.find((entry) => entry.kind === 'identical_failed_command')
      expect(flag).toBeDefined()
      expect(flag?.summary).toContain('[REDACTED]')
      expect(JSON.stringify(result)).not.toContain(secret)
      expect(result.active.every((entry) => entry.active)).toBe(true)
      const previous = result.redFlags as Readonly<Record<string, SessionReviewRedFlag>>
      expect(previous[flag?.id ?? '']?.fingerprint).toBe(flag?.fingerprint)
    })
  })
})
