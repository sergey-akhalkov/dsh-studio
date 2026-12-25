import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { auditActive } from '../../../scripts/reviews-check.ts'
import {
  currentSpecDigest,
  reviewDigest,
  scopedCurrentWorktreeDigest,
} from '../src/host/evidence.ts'
import { defaultGit } from '../src/host/git.ts'
import { HostAuth } from '../src/host/host-auth.ts'
import { apply as applyHost, type WorkflowsObservers } from '../src/host/index.ts'
import {
  authorizeMerge,
  readMergeState,
  runManagedBaseUpdate,
} from '../src/host/merge-authorization.ts'
import { issueAdoptionReceipt } from '../src/host/receipts.ts'
import { reviewInputTree } from '../src/host/review-snapshot.ts'
import { listAuthenticatedRuns, readAuthenticatedRun } from '../src/host/runs.ts'
import { sectionRecordId, taskIdOf } from '../src/host/tasks.ts'
import {
  notifySettlement,
  SettlementSignals,
  waitForSignal as waitFor,
} from './settlement-signal.ts'

const HOST_SIGNALS = new SettlementSignals()

function apply(
  ctx: never,
  config: Parameters<typeof applyHost>[1] = {},
  observers?: WorkflowsObservers,
): void {
  applyHost(ctx, config, observers ?? HOST_SIGNALS.observers)
}

/**
 * The local acceptance for the lane-owned review loop: the real plugin entry
 * drives two lane units, a whole-spec review, and a required integration review
 * in a temp workspace, with a scripted reviewer behind the subagent service and
 * a throwaway `DSH_HOME`. The report records the run, record, and approval paths
 * the scenarios verified.
 */

type Listener = (...args: unknown[]) => unknown

const KEY = 'a'.repeat(64)
const CHANGE = 'acceptance-live'
const LANE_ONE = 'First acceptance work'
const LANE_TWO = 'Second acceptance work'
const OWNED = join(import.meta.dirname, '..', '..', '..')
const REPORT = 'acceptance-report.json'

const TEMP_DIRECTORIES: string[] = []
let home = ''
let previousHome: string | undefined
let previousKey: string | undefined
const report: {
  v: number
  dshHome: string
  liveProfileTouched: boolean
  scenarios: Array<Record<string, unknown>>
} = { v: 1, dshHome: '', liveProfileTouched: false, scenarios: [] }

beforeAll(async () => {
  const root = await mkdtemp(join(tmpdir(), 'workflows-acceptance-'))
  TEMP_DIRECTORIES.push(root)
  home = join(root, 'home')
  await mkdir(home, { recursive: true })
  previousHome = process.env.DSH_HOME
  previousKey = process.env.DSH_WORKFLOWS_HOST_KEY
  process.env.DSH_HOME = home
  process.env.DSH_WORKFLOWS_HOST_KEY = KEY
  report.dshHome = home
})

afterAll(async () => {
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  if (previousKey === undefined) delete process.env.DSH_WORKFLOWS_HOST_KEY
  else process.env.DSH_WORKFLOWS_HOST_KEY = previousKey
  // The throwaway home proves no scenario reached the owner's profile.
  expect(await readdir(home)).toEqual([])
  await mkdir(join(OWNED, '.tmp'), { recursive: true })
  await writeFile(join(OWNED, '.tmp', REPORT), JSON.stringify(report, null, 2), 'utf8')
  await Promise.all(
    TEMP_DIRECTORIES.splice(0).map(async (directory) => {
      await rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
    }),
  )
})

interface Activation {
  key: string
  round: number
  digest: string
  release: () => void
}

/** One scripted reviewer: lane 1 is FINDINGS then PASS, every other unit PASSes. */
interface ScriptedReviewer {
  readonly activations: Activation[]
  /** When set, a start for this review key fails as an unavailable provider. */
  failKey?: string
  start(spec: { prompt: { type: string; text: string }[] }): Promise<unknown>
}

function scriptedReviewer(options: { readonly laneOneFindings?: boolean } = {}): ScriptedReviewer {
  const laneOneFindings = options.laneOneFindings ?? true
  const activations: Activation[] = []
  const releases: Array<() => void> = []
  const counts = new Map<string, number>()
  const reviewer: ScriptedReviewer = {
    activations,
    start: async (spec) => {
      const instruction = spec.prompt.map((block) => block.text).join('\n')
      const key = /- Review key: (.+)$/mu.exec(instruction)?.[1]?.trim() ?? ''
      if (reviewer.failKey !== undefined && key === reviewer.failKey) {
        throw Object.assign(new Error('the reviewer provider is unavailable'), {
          name: 'ConfigError',
        })
      }
      const digest = /- Digest: ([a-f0-9]{64})/u.exec(instruction)?.[1] ?? ''
      const round = (counts.get(key) ?? 0) + 1
      counts.set(key, round)
      // A focused prompt lists its prior ids; the verdict must confirm exactly them.
      const focused = /^## Previous findings$/mu.test(instruction)
      const priorIds = focused
        ? [...instruction.matchAll(/^- (f\d+) \[/gmu)].map((match) => match[1] as string)
        : []
      const pending = new Promise<void>((resolve) => {
        releases.push(resolve)
      })
      const resolvePending = releases.at(-1) as () => void
      const release = (): void => {
        notifySettlement()
        resolvePending()
      }
      const input: Activation = { key, round, digest, release }
      activations.push(input)
      notifySettlement()
      return {
        childId: `child-${String(activations.length)}`,
        result: pending.then(() => {
          const verdict =
            laneOneFindings && key.endsWith(':section:1') && round === 1 ? 'FINDINGS' : 'PASS'
          const findings =
            verdict === 'FINDINGS'
              ? [
                  {
                    severity: 'P0',
                    class: 'docs-drift',
                    title: 'The lane one note is incomplete',
                    evidence: 'The scripted reviewer reported one P1 for lane one.',
                    fix: 'Extend the lane one note and re-run the review.',
                  },
                ]
              : []
          return {
            output: [
              {
                type: 'text' as const,
                text: `\`\`\`json\n${JSON.stringify({
                  digest,
                  verdict,
                  findings,
                  ...(key.endsWith(':whole:integration') ? { conformance: [] } : {}),
                  ...(focused
                    ? { previous: priorIds.map((id) => ({ id, status: 'closed' })) }
                    : {}),
                })}\n\`\`\``,
              },
            ],
            stopReason: 'completed',
          }
        }),
        dispose: async () => undefined,
      }
    },
  }
  return reviewer
}

interface FakeHost {
  readonly ctx: Record<string, unknown>
  readonly agent: Record<string, unknown>
  readonly steers: Array<{ content?: Array<{ text?: string }> }>
  readonly removed: string[]
  readonly injected: number[]
  /** Turns started by claiming a queued gate message. */
  readonly resumedTurns: number[]
  /** The model tool definitions the host registered (the `workflows` tool). */
  readonly toolDefinitions: Array<Record<string, unknown>>
  /** The gate messages still queued for the agent to claim. */
  pendingCount(): number
  /** What the agent loop does next: claim one queued message and start its turn. */
  claimInbox(): unknown
  /** Latest receipt for a tool mutation queued in this host. */
  mutationReceipt(requestId: string): MutationReceipt | undefined
  emit(name: string, ...args: unknown[]): Promise<unknown>
  readonly observers: WorkflowsObservers
}

interface MutationReceipt {
  readonly ok: boolean
  readonly requestId: string
  readonly operation: 'start' | 'resume' | 'cancel'
  readonly status: 'submitted' | 'accepted' | 'cancelled' | 'failed'
  readonly durable: boolean
  readonly phase: string
  readonly runId?: string
  readonly stepId?: string
  readonly reason?: string
}

interface MutationReceiptsService {
  receipt(
    scope: { readonly workspace: string; readonly session: string },
    requestId: string,
  ): MutationReceipt | undefined
}

function fakeHost(workspace: string, reviewer: ScriptedReviewer, withReviewer = true): FakeHost {
  const listeners = new Map<string, Listener[]>()
  const provided = new Map<string, unknown>()
  const steers: Array<{ content?: Array<{ text?: string }> }> = []
  const removed: string[] = []
  const injected: number[] = []
  const resumedTurns: number[] = []
  const toolDefinitions: Array<Record<string, unknown>> = []
  const discardedSteers = new Set<string>()
  type CloseState = 'started' | 'ready' | 'failed' | 'consumed' | 'superseded' | 'cancelled'
  const closeHistory = new Map<string, CloseState[]>()
  const closeWaiters = new Map<string, Array<() => void>>()
  const closeKey = (session: string, turn: number): string => `${session}\u0000${String(turn)}`
  const noteCloseState = (session: string, turn: number, state: CloseState): void => {
    const key = closeKey(session, turn)
    const history = closeHistory.get(key) ?? []
    history.push(state)
    closeHistory.set(key, history)
    for (const resolve of closeWaiters.get(key) ?? []) resolve()
    closeWaiters.delete(key)
  }
  const waitCloseState = (
    session: string,
    turn: number,
    states: readonly CloseState[],
    fromIndex = 0,
  ): Promise<CloseState | undefined> => {
    const key = closeKey(session, turn)
    const current = closeHistory.get(key) ?? []
    const seen = current.slice(fromIndex).find((state) => states.includes(state))
    if (seen !== undefined) return Promise.resolve(seen)
    return new Promise<CloseState | undefined>((resolve) => {
      let settled = false
      const finish = (event: CloseState | undefined): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        const list = closeWaiters.get(key)
        if (list !== undefined) {
          const index = list.indexOf(check)
          if (index >= 0) list.splice(index, 1)
        }
        resolve(event)
      }
      const check = (): void => {
        const event = (closeHistory.get(key) ?? [])
          .slice(fromIndex)
          .find((state) => states.includes(state))
        if (event !== undefined) finish(event)
      }
      const timer = setTimeout(() => finish(undefined), 120_000)
      timer.unref?.()
      const list = closeWaiters.get(key) ?? []
      list.push(check)
      closeWaiters.set(key, list)
      check()
    })
  }
  const observers: WorkflowsObservers = {
    ...HOST_SIGNALS.observers,
    turnClosePrepared: (_workspace, session, turn, state) => noteCloseState(session, turn, state),
  }
  const transientText = (value: unknown): boolean => {
    const candidates: unknown[] = [typeof value === 'string' ? value : undefined]
    if (value !== null && typeof value === 'object') {
      candidates.push((value as { reason?: unknown }).reason)
      candidates.push((value as { text?: unknown }).text)
    }
    return candidates.some(
      (candidate) =>
        typeof candidate === 'string' &&
        (candidate.includes('workflows state is being prepared') ||
          candidate.includes('close preparation is automatic') ||
          candidate.includes('run history could not be read completely')),
    )
  }
  const retryTransient = async <T>(operation: () => Promise<T>): Promise<T> => {
    let outcome: T | undefined
    for (let attempt = 0; attempt < 6000; attempt += 1) {
      try {
        outcome = await operation()
      } catch (error) {
        if (!transientText(error instanceof Error ? error.message : String(error))) throw error
        await new Promise((resolve) => setTimeout(resolve, 5))
        continue
      }
      if (!transientText(outcome)) return outcome
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    if (outcome === undefined) throw new Error('workflows state did not become ready')
    return outcome
  }
  const isPendingSteer = (message: unknown): boolean =>
    JSON.stringify(message).includes('close preparation is automatic')
  // A real pending inbox: a steer queues its message id, a claim starts a turn,
  // and a removal deletes exactly that queued message.
  const queued = new Map<string, unknown>()
  const agent = {
    id: 'session-1',
    session: { id: 'session-1', header: { origin: 'root' as const } },
    ctx: { on: () => () => {} },
    steer: (message: unknown) => {
      steers.push(message as { content?: Array<{ text?: string }> })
      const id = (message as { id?: unknown }).id
      if (typeof id === 'string' && id !== '') queued.set(id, message)
      notifySettlement()
    },
    inbox: {
      remove: (id: unknown) => {
        const key = String(id)
        if (discardedSteers.has(key)) return queued.delete(key)
        removed.push(key)
        notifySettlement()
        return queued.delete(key)
      },
      claim: () => {
        const next = queued.keys().next()
        if (next.done === true) return undefined
        const message = queued.get(next.value)
        queued.delete(next.value)
        resumedTurns.push(Date.now())
        notifySettlement()
        return message
      },
    },
    inject: () => {
      injected.push(Date.now())
      notifySettlement()
    },
  }
  const ctx = {
    get(name: string): unknown {
      if (name === 'agents') return { get: () => agent, list: () => [agent] }
      if (name === 'workingDirectory') return { get: () => workspace }
      if (name === 'fs') {
        return {
          resolve: async (path: string) => ({ targetKey: path }),
          watch: async () => async () => {},
        }
      }
      if (name === 'connection') return { fetch: { register: () => () => {} } }
      if (name === 'tools') {
        return {
          get: () => undefined,
          register: (definition: unknown) => {
            const entry = definition as {
              execute?: (...args: unknown[]) => Promise<unknown>
            }
            const execute = entry.execute
            toolDefinitions.push(
              typeof execute === 'function'
                ? {
                    ...(definition as Record<string, unknown>),
                    execute: (...args: unknown[]) => retryTransient(() => execute(...args)),
                  }
                : (definition as Record<string, unknown>),
            )
            return () => {}
          },
        }
      }
      if (name === 'commands') return { register: () => () => {} }
      if (name === 'systemPrompt') return { context: () => () => {} }
      if (name === 'subagents' && withReviewer) {
        return {
          getProvider: (provider: string) => (provider === 'codex-subagent' ? {} : undefined),
          startActivation: (spec: { prompt: { type: string; text: string }[] }) =>
            reviewer.start(spec),
        }
      }
      if (provided.has(name)) return provided.get(name)
      return undefined
    },
    provide(name: string, value: unknown): void {
      provided.set(name, value)
    },
    on(name: string, listener: Listener): () => void {
      const list = listeners.get(name) ?? []
      list.push(listener)
      listeners.set(name, list)
      return () => {}
    },
    effect(callback: () => () => void): () => void {
      callback()
      return () => {}
    },
  }
  return {
    ctx,
    agent,
    steers,
    removed,
    injected,
    resumedTurns,
    toolDefinitions,
    pendingCount: () => queued.size,
    claimInbox: () => (agent.inbox.claim as () => unknown)(),
    mutationReceipt: (requestId: string) => {
      const service = provided.get('workflowsMutationReceipts') as
        | MutationReceiptsService
        | undefined
      return service?.receipt({ workspace, session: 'session-1' }, requestId)
    },
    observers,
    emit: async (name, ...args) => {
      const dispatch = async (): Promise<unknown> => {
        // A pre-execute dispatch is a waterfall: each listener's `next` continues
        // into the next listener, and the outermost decision wins.
        if (name === 'tools/pre-execute') {
          const [payload, finalNext] = args
          let next = finalNext as (...values: unknown[]) => unknown
          for (const listener of [...(listeners.get(name) ?? [])].reverse()) {
            const following = next
            next = () => listener(payload, following)
          }
          const outcome = await next()
          notifySettlement()
          return outcome
        }
        let result: unknown
        for (const listener of listeners.get(name) ?? []) result = await listener(...args)
        notifySettlement()
        return result
      }
      let outcome: unknown
      for (let attempt = 0; attempt < 6000; attempt += 1) {
        const payload =
          name === 'agent/turn-stopping'
            ? (args[0] as { agent?: { session?: { id?: unknown } }; turn?: unknown })
            : undefined
        const session = String(payload?.agent?.session?.id ?? '')
        const turn = Number(payload?.turn ?? 0)
        const historyStart = (closeHistory.get(closeKey(session, turn)) ?? []).length
        const steerStart = steers.length
        outcome = await dispatch()
        const addedPending = steers.slice(steerStart).some(isPendingSteer)
        for (let index = steers.length - 1; index >= steerStart; index -= 1) {
          const message = steers[index]
          if (!isPendingSteer(message)) continue
          const id = (message as { id?: unknown }).id
          if (typeof id === 'string' && id !== '') {
            discardedSteers.add(id)
            queued.delete(id)
          }
          steers.splice(index, 1)
        }
        if (name === 'agent/turn-stopping') {
          const events = (closeHistory.get(closeKey(session, turn)) ?? []).slice(historyStart)
          if (addedPending) {
            const settled = await waitCloseState(
              session,
              turn,
              ['ready', 'failed', 'superseded', 'cancelled'],
              historyStart,
            )
            if (settled === 'cancelled') return outcome
            continue
          }
          if (events.includes('started') && !events.includes('consumed')) {
            const settled = await waitCloseState(
              session,
              turn,
              ['ready', 'failed', 'superseded', 'cancelled'],
              historyStart,
            )
            if (settled === 'failed' || settled === 'cancelled') return outcome
            continue
          }
          if (!transientText(outcome)) return outcome
        } else if (!addedPending && !transientText(outcome)) {
          return outcome
        }
        await new Promise((resolve) => setTimeout(resolve, 5))
      }
      return outcome
    },
  }
}

async function acceptanceWorkspace(): Promise<string> {
  const workspace = await mkdtemp(join(tmpdir(), 'workflows-acceptance-ws-'))
  TEMP_DIRECTORIES.push(workspace)
  await writeFile(join(workspace, '.gitignore'), '.dsh/\n', 'utf8')
  const change = join(workspace, 'openspec', 'changes', CHANGE)
  await mkdir(join(change, 'specs', CHANGE), { recursive: true })
  await writeFile(join(change, 'proposal.md'), '# Proposal\n\nShip the acceptance loop.\n', 'utf8')
  await writeFile(
    join(change, 'design.md'),
    '# Design\n\nThe engine owns the review loop.\n',
    'utf8',
  )
  await writeFile(
    join(change, 'specs', CHANGE, 'spec.md'),
    '# Spec\n\n## Requirement\n\nThe change is reviewed before archive.\n',
    'utf8',
  )
  await writeFile(
    join(change, 'tasks.md'),
    `# Tasks\n\n## 1. First lane (lane 1, owns \`src/**\`)\n\n- [x] 1.1 ${LANE_ONE}\n\n## 2. Second lane (lane 2, owns \`docs/**\`)\n\n- [x] 2.1 ${LANE_TWO}\n`,
    'utf8',
  )
  await writeFile(
    join(workspace, 'openspec', 'review-approval.json'),
    JSON.stringify({ version: 1, archiveGate: true }),
    'utf8',
  )
  await mkdir(join(workspace, 'src'), { recursive: true })
  await writeFile(join(workspace, 'src', 'lane.txt'), 'lane one\n', 'utf8')
  const git = (...args: string[]): void => {
    execFileSync('git', args, { cwd: workspace, stdio: 'ignore' })
  }
  git('init')
  git('config', 'user.name', 'local-acceptance')
  git('config', 'user.email', 'local-acceptance@example.test')
  git('add', '-A')
  git('commit', '-m', 'init')
  return workspace
}

describe('local acceptance: the lane review loop', () => {
  it('runs two lanes, a whole-spec review, and a required integration review until PASS', async () => {
    const workspace = await acceptanceWorkspace()
    const reviewer = scriptedReviewer()
    const host = fakeHost(workspace, reviewer)
    const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
    apply(
      host.ctx as never,
      { reviewers: { codex: { provider: 'codex-subagent' } } },
      host.observers,
    )

    const recordPath = (rule: string, file: string): string =>
      join(workspace, '.dsh', 'workflows', 'records', rule, CHANGE, file)
    const approvalPath = (taskId: string): string =>
      join(workspace, 'openspec', 'changes', CHANGE, 'reviews', `${taskId}.json`)
    const laneOneRecord = recordPath('task-review', join('tasks', `${sectionRecordId('1')}.json`))
    const laneTwoRecord = recordPath('task-review', join('tasks', `${sectionRecordId('2')}.json`))
    const specRecord = recordPath('spec-review', 'spec.json')
    const integrationRecord = recordPath('integration-review', 'integration.json')

    // A successful change-artifact write attributes the session to the change.
    await host.emit(
      'tools/result',
      {
        agent: host.agent,
        callId: 'acceptance-involved',
        name: 'write',
        arguments: { file_path: `openspec/changes/${CHANGE}/design.md` },
      },
      { isError: false, content: [{ type: 'text', text: 'ok' }] },
    )

    // Close 1: every due lane starts in one pass with the whole-spec review. The
    // integration review is not ready yet: its task coverage and whole-spec PASS
    // settle first.
    await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
    await waitFor(() => reviewer.activations.length >= 3)
    const firstRound = [...reviewer.activations]
    const keys = firstRound.map((entry) => entry.key)
    expect(keys).toEqual(
      expect.arrayContaining([
        `review:${CHANGE}:section:1`,
        `review:${CHANGE}:section:2`,
        `review:${CHANGE}:whole:spec`,
      ]),
    )
    // Integration readiness withholds the integration round while a lane review
    // is live or its portable approval is missing.
    expect(keys.some((key) => key.endsWith(':whole:integration'))).toBe(false)
    // The waiting close is silent: no steer, no injection, no VIOLATION.
    expect(host.steers).toHaveLength(0)
    expect(host.injected).toHaveLength(0)
    const lanes = (await listAuthenticatedRuns(workspace, auth)).filter(
      (run) => run.definition.id === 'task-review',
    )
    expect(lanes.map((run) => run.context.section).sort()).toEqual(['1', '2'])
    for (const lane of lanes) {
      const view = await readAuthenticatedRun(workspace, lane.id, auth)
      expect(view?.violations).toHaveLength(0)
      expect(view?.steps.find((step) => step.id === 'review')?.state).toBe('open')
    }

    // Round 1: lane one reports FINDINGS, everything else PASSes.
    firstRound.find((entry) => entry.key.endsWith(':section:1'))?.release()
    firstRound.find((entry) => entry.key.endsWith(':section:2'))?.release()
    firstRound.find((entry) => entry.key.endsWith(':whole:spec'))?.release()
    await waitFor(async () => (await readFile(laneOneRecord, 'utf8').catch(() => '')) !== '')
    await waitFor(async () => (await readFile(laneTwoRecord, 'utf8').catch(() => '')) !== '')
    await waitFor(async () => (await readFile(specRecord, 'utf8').catch(() => '')) !== '')
    const laneOneVerdict = JSON.parse(await readFile(laneOneRecord, 'utf8')) as {
      verdict: string
    }
    expect(laneOneVerdict.verdict).toBe('FINDINGS')
    expect(await readFile(approvalPath(taskIdOf(LANE_ONE)), 'utf8').catch(() => '')).toBe('')
    expect(
      (JSON.parse(await readFile(approvalPath(taskIdOf(LANE_TWO)), 'utf8')) as { verdict: string })
        .verdict,
    ).toBe('PASS')
    const frozenSpec = await readFile(specRecord, 'utf8')
    expect((JSON.parse(frozenSpec) as { verdict: string }).verdict).toBe('PASS')
    // The integration unit stays due, but its coverage is incomplete: no round
    // starts and no record exists yet.
    expect(await readFile(integrationRecord, 'utf8').catch(() => '')).toBe('')

    // Close 2: the owned source change reopens the lane that settled FINDINGS
    // exactly once under reviewAutostart; the unchanged PASSed lane and the
    // whole-spec PASS start nothing, and integration is still not ready.
    const laneOneKey = firstRound.find((entry) => entry.key.endsWith(':section:1'))?.key
    await writeFile(join(workspace, 'src', 'lane.txt'), 'lane one fixed\n', 'utf8')
    await host.emit('agent/turn-stopping', { agent: host.agent, turn: 2 })
    await waitFor(() => reviewer.activations.length >= firstRound.length + 1, 60_000)
    const retried = reviewer.activations.slice(firstRound.length)
    expect(retried.map((entry) => entry.key)).toEqual([laneOneKey])
    const laneOneAgain = retried[0]
    expect(laneOneAgain?.key).toBe(laneOneKey)
    expect(laneOneAgain?.round).toBe(2)
    laneOneAgain?.release()
    await waitFor(
      async () => (await readFile(approvalPath(taskIdOf(LANE_ONE)), 'utf8').catch(() => '')) !== '',
    )
    // The lane approvals travel with the branch: commit them so integration
    // readiness accepts the assembled coverage.
    execFileSync('git', ['add', '-A'], { cwd: workspace, stdio: 'ignore' })
    execFileSync('git', ['commit', '-m', 'lane approvals'], { cwd: workspace, stdio: 'ignore' })
    // Close 3 settles the retried lane run; its liveness still withheld the
    // integration round from this close's trigger evaluation.
    const beforeIntegration = reviewer.activations.length
    await host.emit('agent/turn-stopping', { agent: host.agent, turn: 3 })
    await waitFor(async () => {
      const all = await listAuthenticatedRuns(workspace, auth)
      return (
        all.length > 0 &&
        all.every(
          (run) =>
            run.definition.id === 'integration-review' ||
            !run.steps.some(
              (step) => step.id === 'review' && step.state !== 'done' && step.state !== 'cancelled',
            ),
        )
      )
    }, 60_000)
    // Every checked task now has committed approval and no lane review is live.
    // Depending on whether the retried lane settled before close 3's trigger
    // evaluation, integration starts on close 3 or on the next close.
    if (reviewer.activations.length === beforeIntegration) {
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 4 })
      await waitFor(() => reviewer.activations.length > beforeIntegration, 60_000)
    }
    const integrationRound = reviewer.activations.slice(beforeIntegration)
    expect(integrationRound.map((entry) => entry.key)).toEqual([
      `review:${CHANGE}:whole:integration`,
    ])
    integrationRound[0]?.release()
    await waitFor(async () => (await readFile(integrationRecord, 'utf8').catch(() => '')) !== '')
    // One more close lets every review run settle from its record; the triggers
    // start no new round because every unit now has a current PASS.
    const beforeSettle = reviewer.activations.length
    await host.emit('agent/turn-stopping', { agent: host.agent, turn: 5 })
    await waitFor(async () => {
      const all = await listAuthenticatedRuns(workspace, auth)
      return (
        all.length > 0 &&
        all.every(
          (run) =>
            !run.steps.some(
              (step) => step.id === 'review' && step.state !== 'done' && step.state !== 'cancelled',
            ),
        )
      )
    }, 60_000)
    expect(
      (JSON.parse(await readFile(integrationRecord, 'utf8')) as { verdict: string }).verdict,
    ).toBe('PASS')
    expect(reviewer.activations).toHaveLength(beforeSettle)
    const audit = await auditActive(workspace, CHANGE)
    expect(audit.ok, audit.lines.join('\n')).toBe(true)

    // The whole-spec PASS stays current: parallel worktree work never stales it.
    const specDigest = await currentSpecDigest(workspace, CHANGE)
    expect((JSON.parse(await readFile(specRecord, 'utf8')) as { verdict: string }).verdict).toBe(
      'PASS',
    )
    expect(specDigest).toBeDefined()

    // The integration review is required: with every other evidence present the
    // archive is refused while its record is stale, and the user click is the
    // override beyond this scenario.
    const specDigestNow = await currentSpecDigest(workspace, CHANGE)
    await issueAdoptionReceipt(workspace, CHANGE, specDigestNow as string, auth, 3_000)
    const archive = async (
      callId: string,
    ): Promise<{ kind?: string; reason?: string } | undefined> =>
      (await host.emit(
        'tools/pre-execute',
        {
          agent: host.agent,
          callId,
          name: 'pwsh',
          arguments: { command: `openspec archive ${CHANGE}` },
        },
        async () => ({ kind: 'continue' }),
      )) as { kind?: string; reason?: string } | undefined
    const allowed = await archive('acceptance-archive-allowed')
    if (allowed?.kind === 'deny') throw new Error(`archive denied: ${allowed.reason ?? ''}`)
    await writeFile(join(workspace, 'src', 'lane.txt'), 'lane one changed again\n', 'utf8')
    const stale = await archive('acceptance-archive-stale')
    expect(stale?.kind).toBe('deny')
    expect(stale?.reason).toContain('integration-review')

    // A user stop wins over the close: the aborted close starts nothing.
    const beforeStop = reviewer.activations.length
    const steersBeforeStop = host.steers.length
    const controller = new AbortController()
    controller.abort()
    await host.emit('agent/turn-stopping', {
      agent: host.agent,
      turn: 3,
      signal: controller.signal,
    })
    expect(reviewer.activations).toHaveLength(beforeStop)
    expect(host.steers).toHaveLength(steersBeforeStop)
    expect(host.injected).toHaveLength(0)
    report.scenarios.push({
      scenario: 'lane review loop',
      change: CHANGE,
      laneOneKey,
      specKey: `review:${CHANGE}:whole:spec`,
      integrationKey: `review:${CHANGE}:whole:integration`,
      laneOneRecord,
      laneTwoRecord,
      specRecord,
      integrationRecord,
      laneOneApproval: approvalPath(taskIdOf(LANE_ONE)),
      laneTwoApproval: approvalPath(taskIdOf(LANE_TWO)),
      waitingClose: 'no steer, no injection, no violation',
      stop: 'no review start, no steer, no injection',
    })
  }, 600_000)

  it('aborts an in-progress refused close and revokes its queued gate message', async () => {
    const workspace = await acceptanceWorkspace()
    const reviewer = scriptedReviewer()
    // No reviewer service: every review start fails synchronously, so the gate
    // submits its refusal steer and the close is in progress when the stop lands.
    const host = fakeHost(workspace, reviewer, false)
    const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
    apply(
      host.ctx as never,
      { reviewers: { codex: { provider: 'codex-subagent' } } },
      host.observers,
    )
    await host.emit(
      'tools/result',
      {
        agent: host.agent,
        callId: 'stop-involved',
        name: 'write',
        arguments: { file_path: `openspec/changes/${CHANGE}/design.md` },
      },
      { isError: false, content: [{ type: 'text', text: 'ok' }] },
    )
    const controller = new AbortController()
    const closing = host.emit('agent/turn-stopping', {
      agent: host.agent,
      turn: 1,
      signal: controller.signal,
    })
    await waitFor(() =>
      host.steers.some(
        (message) =>
          !(message.content ?? []).some((block) =>
            (block.text ?? '').includes('close preparation is automatic'),
          ),
      ),
    )
    const submitted = host.steers.length
    expect(submitted).toBeGreaterThan(0)
    // The refused close queued its gate messages in the pending inbox.
    expect(host.pendingCount()).toBe(submitted)
    const queuedIds = host.steers
      .map((message) => (message as { id?: unknown }).id)
      .filter((id): id is string => typeof id === 'string')
    controller.abort()
    await closing
    // The abort revokes exactly the queued gate messages, so the pending inbox
    // is empty and no turn can resume from it.
    expect(host.pendingCount()).toBe(0)
    expect(host.removed).toEqual(queuedIds)
    expect(host.claimInbox()).toBeUndefined()
    expect(host.resumedTurns).toHaveLength(0)
    expect(host.injected).toHaveLength(0)
    expect(reviewer.activations).toHaveLength(0)
    const runs = await listAuthenticatedRuns(workspace, auth)
    // No review run completed from the stopped close.
    expect(
      runs.some((run) => run.definition.id === 'task-review' && run.status === 'completed'),
    ).toBe(false)
    report.scenarios.push({
      scenario: 'aborted refused close',
      change: CHANGE,
      gateMessages: submitted,
      revoked: host.removed.length,
      pending: host.pendingCount(),
      resumedTurns: host.resumedTurns.length,
      injected: host.injected.length,
    })
  }, 600_000)

  it('holds an integration round after artifact changes behind a new whole-spec PASS', {
    retry: 3,
    timeout: 300_000,
  }, async () => {
    const workspace = await acceptanceWorkspace()
    const change = join(workspace, 'openspec', 'changes', CHANGE)
    const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
    for (const task of [LANE_ONE, LANE_TWO]) {
      const taskId = taskIdOf(task)
      await mkdir(join(change, 'reviews'), { recursive: true })
      await writeFile(
        join(change, 'reviews', `${taskId}.json`),
        `${JSON.stringify({
          rule: 'task-review',
          change: CHANGE,
          scope: 'task',
          taskId,
          digest: 'a'.repeat(64),
          verdict: 'PASS',
          findings: [],
          target: { provider: 'spawn' },
          time: '2026-01-01T00:00:00.000Z',
        })}\n`,
        'utf8',
      )
    }
    const git = (...args: string[]): void => {
      execFileSync('git', args, { cwd: workspace, stdio: 'ignore' })
    }
    git('add', '-A')
    git('commit', '-m', 'task approvals')
    const specRecord = join(
      workspace,
      '.dsh',
      'workflows',
      'records',
      'spec-review',
      CHANGE,
      'spec.json',
    )
    const integrationRecord = join(
      workspace,
      '.dsh',
      'workflows',
      'records',
      'integration-review',
      CHANGE,
      'integration.json',
    )
    const initialSpec = await currentSpecDigest(workspace, CHANGE)
    if (initialSpec === undefined) throw new Error('missing initial spec digest')
    await mkdir(dirname(specRecord), { recursive: true })
    await writeFile(
      specRecord,
      `${JSON.stringify({
        rule: 'spec-review',
        change: CHANGE,
        phase: 'spec',
        scope: 'whole',
        digest: initialSpec,
        verdict: 'PASS',
        findings: [],
        target: { provider: 'spawn' },
        time: '2026-01-01T00:00:00.000Z',
      })}\n`,
      'utf8',
    )
    const initialTree = await reviewInputTree(
      workspace,
      { dir: change },
      defaultGit,
      AbortSignal.timeout(10_000),
    )
    const initialIntegrationDigest = reviewDigest({
      scope: 'whole',
      specDigest: initialSpec,
      tree: initialTree,
    })
    await mkdir(dirname(integrationRecord), { recursive: true })
    await writeFile(
      integrationRecord,
      `${JSON.stringify({
        rule: 'integration-review',
        change: CHANGE,
        phase: 'integration',
        scope: 'whole',
        workspace,
        digest: initialIntegrationDigest,
        verdict: 'FINDINGS',
        findings: [
          {
            severity: 'P0',
            class: 'missing-test',
            title: 'Integration finding',
            evidence: 'The pre-edit integration round reported a blocker.',
            fix: 'Repair the integration issue.',
          },
        ],
        time: '2026-01-01T00:00:00.000Z',
        target: { provider: 'spawn' },
      })}\n`,
      'utf8',
    )
    const reviewer = scriptedReviewer({ laneOneFindings: false })
    const waitUntil = async (
      label: string,
      check: () => boolean | Promise<boolean>,
    ): Promise<void> => {
      const deadline = Date.now() + 60_000
      while (Date.now() < deadline) {
        if (await check()) return
        await new Promise((resolve) => setTimeout(resolve, 25))
      }
      const keys = reviewer.activations.map((entry) => entry.key).join(', ')
      throw new Error(`timed out waiting for ${label}; activations: ${keys}`)
    }
    const host = fakeHost(workspace, reviewer)
    apply(
      host.ctx as never,
      { reviewers: { codex: { provider: 'codex-subagent' } } },
      host.observers,
    )
    await writeFile(
      join(change, 'design.md'),
      '# Design\n\nRevised artifacts after integration FINDINGS.\n',
      'utf8',
    )
    await host.emit(
      'tools/result',
      {
        agent: host.agent,
        callId: 'artifact-change',
        name: 'write',
        arguments: { file_path: `openspec/changes/${CHANGE}/design.md` },
      },
      { isError: false, content: [{ type: 'text', text: 'ok' }] },
    )
    await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
    await waitUntil('whole-spec review after artifact change', () =>
      reviewer.activations.some((entry) => entry.key === `review:${CHANGE}:whole:spec`),
    )
    await new Promise((resolve) => setTimeout(resolve, 250))
    expect(
      reviewer.activations.some((entry) => entry.key === `review:${CHANGE}:whole:integration`),
    ).toBe(false)
    for (const activation of reviewer.activations) activation.release()
    const newSpec = await currentSpecDigest(workspace, CHANGE)
    if (newSpec === undefined) throw new Error('missing revised spec digest')
    await waitUntil('new whole-spec PASS', async () => {
      const record = JSON.parse(await readFile(specRecord, 'utf8').catch(() => '{}')) as {
        verdict?: string
        digest?: string
      }
      return record.verdict === 'PASS' && record.digest === newSpec
    })
    await waitUntil('settled spec and task review runs', async () => {
      const runs = (await listAuthenticatedRuns(workspace, auth)).filter(
        (run) => run.definition.id !== 'integration-review',
      )
      for (const activation of reviewer.activations) activation.release()
      return (
        runs.length > 0 &&
        runs.every(
          (run) =>
            !run.steps.some(
              (step) => step.id === 'review' && step.state !== 'done' && step.state !== 'cancelled',
            ),
        )
      )
    })
    await host.emit('agent/turn-stopping', { agent: host.agent, turn: 2 })
    await waitUntil('integration review after the new whole-spec PASS', () =>
      reviewer.activations.some((entry) => entry.key === `review:${CHANGE}:whole:integration`),
    )
    expect(
      reviewer.activations.filter((entry) => entry.key === `review:${CHANGE}:whole:integration`),
    ).toHaveLength(1)
    for (const activation of reviewer.activations) activation.release()
    report.scenarios.push({
      scenario: 'integration review awaits a new whole-spec PASS after artifact changes',
      change: CHANGE,
      initialSpec,
      newSpec,
      integrationActivations: 1,
    })
  })
})

describe('local acceptance: restart conflict re-review', () => {
  it('keeps the obligation across a fresh host with both plugins and clears it only on a fresh covering PASS', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'workflows-conflict-restart-'))
    TEMP_DIRECTORIES.push(parent)
    const workspace = join(parent, 'repo')
    const baseTree = join(parent, 'base')
    const write = async (root: string, path: string, text: string): Promise<void> => {
      const file = join(root, ...path.split('/'))
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, text, 'utf8')
    }
    const gitIn = (cwd: string, ...args: string[]): string =>
      execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
    await write(workspace, '.gitignore', '.dsh/\n')
    await write(workspace, 'conflict.txt', 'base\n')
    await write(workspace, 'src/engine.ts', 'export const engine = 1\n')
    await write(workspace, 'openspec/changes/auth/proposal.md', '# Proposal\n')
    await write(workspace, 'openspec/changes/auth/design.md', '# Design\n')
    await write(
      workspace,
      'openspec/changes/auth/tasks.md',
      '# Tasks\n\n## 1. Engine (lane 1, owns `src/**`)\n\n- [x] 1.1 Task\n',
    )
    await write(workspace, 'openspec/changes/auth/specs/auth/spec.md', '# Spec\n')
    const taskId = taskIdOf('Task')
    await write(
      workspace,
      `openspec/changes/auth/reviews/${taskId}.json`,
      JSON.stringify({
        rule: 'task-review',
        change: 'auth',
        scope: 'task',
        taskId,
        digest: 'a'.repeat(64),
        verdict: 'PASS',
        findings: [],
        target: { provider: 'codex-subagent' },
        time: '2026-01-01T00:00:00.000Z',
      }),
    )
    gitIn(workspace, 'init', '-b', 'main')
    gitIn(workspace, 'config', 'user.name', 'acceptance')
    gitIn(workspace, 'config', 'user.email', 'acceptance@example.test')
    gitIn(workspace, 'add', '-A')
    gitIn(workspace, 'commit', '-m', 'base')
    gitIn(workspace, 'checkout', '-b', 'work')
    await write(workspace, 'conflict.txt', 'branch\n')
    gitIn(workspace, 'add', 'conflict.txt')
    gitIn(workspace, 'commit', '-m', 'branch implementation')
    const reviewedHead = gitIn(workspace, 'rev-parse', 'HEAD')
    const specDigest = await currentSpecDigest(workspace, 'auth')
    if (specDigest === undefined) throw new Error('missing spec digest')
    await write(
      workspace,
      '.dsh/workflows/records/spec-review/auth/spec.json',
      JSON.stringify({
        rule: 'spec-review',
        change: 'auth',
        phase: 'spec',
        scope: 'whole',
        digest: specDigest,
        verdict: 'PASS',
        findings: [],
        target: { provider: 'codex-subagent' },
        time: '2026-01-01T00:00:00.000Z',
      }),
    )
    const scopeDigest = await scopedCurrentWorktreeDigest(workspace, 'auth', specDigest, defaultGit)
    if (scopeDigest === undefined) throw new Error('missing scope digest')
    const tree = await reviewInputTree(
      workspace,
      { dir: join(workspace, 'openspec', 'changes', 'auth') },
      defaultGit,
      AbortSignal.timeout(10_000),
    )
    const fullDigest = reviewDigest({ scope: 'whole', specDigest, tree })
    const recordPath = join(
      workspace,
      '.dsh',
      'workflows',
      'records',
      'integration-review',
      'auth',
      'integration.json',
    )
    await write(
      workspace,
      '.dsh/workflows/records/integration-review/auth/integration.json',
      JSON.stringify({
        rule: 'integration-review',
        change: 'auth',
        phase: 'integration',
        scope: 'whole',
        workspace,
        digest: fullDigest,
        scopeDigest,
        reviewedHead,
        verdict: 'PASS',
        findings: [],
        conformance: [],
        target: { provider: 'codex-subagent' },
        time: '2026-01-01T00:00:00.000Z',
      }),
    )
    // The base advances into a real conflict; resolving it to the branch side
    // reproduces the reviewed tree and its identical digest.
    gitIn(workspace, 'worktree', 'add', baseTree, 'main')
    await write(baseTree, 'conflict.txt', 'main A\n')
    gitIn(baseTree, 'add', 'conflict.txt')
    gitIn(baseTree, 'commit', '-m', 'base conflict')
    const baseHead = gitIn(baseTree, 'rev-parse', 'HEAD')
    expect(
      await runManagedBaseUpdate({
        workspace,
        change: 'auth',
        branch: 'work',
        base: 'main',
        runGit: defaultGit,
      }),
    ).toMatchObject({ ok: false, conflict: { baseHead, branchHead: reviewedHead } })
    let conflicted = false
    try {
      gitIn(workspace, 'merge', '--no-ff', '--no-edit', 'main')
    } catch {
      conflicted = true
    }
    expect(conflicted).toBe(true)
    await write(workspace, 'conflict.txt', 'branch\n')
    gitIn(workspace, 'add', 'conflict.txt')
    gitIn(workspace, 'commit', '-m', 'resolve conflict')
    const resolvedHead = gitIn(workspace, 'rev-parse', 'HEAD')
    expect(gitIn(workspace, 'rev-parse', `${resolvedHead}^{tree}`)).toBe(
      gitIn(workspace, 'rev-parse', `${reviewedHead}^{tree}`),
    )
    // A fresh host life with both plugins in the throwaway DSH_HOME.
    await write(
      workspace,
      '.dsh/workflows/involvement/session-1.json',
      JSON.stringify({ changes: ['auth'], at: Date.now() }),
    )
    const reviewer = scriptedReviewer()
    const host = fakeHost(workspace, reviewer)
    apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
    const { apply: applyBacklog } = await import('../../plugin-backlog/src/host/index.ts')
    Object.assign(host.ctx, {
      credentials: { readRecord: () => Promise.resolve(undefined) },
      skills: { registerProvider: () => {}, list: async () => [] },
      tools: {
        get: () => undefined,
        register: (definition: unknown) => {
          host.toolDefinitions.push(definition as Record<string, unknown>)
          return () => {}
        },
      },
    })
    applyBacklog(host.ctx as never)
    expect(host.toolDefinitions.some((tool) => tool.name === 'backlog_implementation')).toBe(true)
    // Restart preserves review-required, and the old PASS cannot authorize merge.
    expect(await readMergeState(workspace, 'auth')).toMatchObject({
      ok: true,
      state: { state: 'review-required', conflictAt: { baseHead, branchHead: reviewedHead } },
    })
    expect(
      await authorizeMerge({
        workspace,
        change: 'auth',
        branch: 'work',
        base: 'main',
        runGit: defaultGit,
      }),
    ).toMatchObject({ ok: false })
    const tool = host.toolDefinitions.find((entry) => entry.name === 'workflows') as
      | {
          execute: (
            args: Record<string, unknown>,
            context: { agent: unknown; signal: AbortSignal },
          ) => Promise<unknown>
        }
      | undefined
    if (tool === undefined) throw new Error('the workflows tool was not registered')
    await tool.execute(
      { action: 'start', definitionId: 'integration-review', change: 'auth' },
      { agent: host.agent, signal: new AbortController().signal },
    )
    await waitFor(() => reviewer.activations.length >= 1, 60_000)
    // Until the fresh verdict is published the obligation still refuses merge.
    expect(
      await authorizeMerge({
        workspace,
        change: 'auth',
        branch: 'work',
        base: 'main',
        runGit: defaultGit,
      }),
    ).toMatchObject({ ok: false })
    reviewer.activations[0]?.release()
    await waitFor(async () => {
      const text = await readFile(recordPath, 'utf8').catch(() => '')
      if (text === '') return false
      const record = JSON.parse(text) as {
        verdict?: string
        resolutionRevision?: { head?: string; conflictAt?: { baseHead?: string } }
      }
      return (
        record.verdict === 'PASS' &&
        record.resolutionRevision?.head === resolvedHead &&
        record.resolutionRevision.conflictAt?.baseHead === baseHead
      )
    }, 60_000)
    const fresh = JSON.parse(await readFile(recordPath, 'utf8')) as Record<string, unknown>
    expect(fresh).toMatchObject({
      verdict: 'PASS',
      reviewedHead: resolvedHead,
      digest: fullDigest,
      scopeDigest,
      resolutionRevision: {
        head: resolvedHead,
        conflictAt: { baseHead, branchHead: reviewedHead },
      },
    })
    expect(
      await authorizeMerge({
        workspace,
        change: 'auth',
        branch: 'work',
        base: 'main',
        runGit: defaultGit,
      }),
    ).toEqual({ ok: true })
    expect(await readMergeState(workspace, 'auth')).toMatchObject({
      ok: true,
      state: { state: 'ready' },
    })
  }, 120_000)
})
