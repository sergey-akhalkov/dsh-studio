import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { auditActive } from '../../../scripts/reviews-check.ts'
import { currentSpecDigest } from '../src/host/evidence.ts'
import { HostAuth } from '../src/host/host-auth.ts'
import { apply as applyHost, type WorkflowsObservers } from '../src/host/index.ts'
import { issueAdoptionReceipt } from '../src/host/receipts.ts'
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

function scriptedReviewer(): ScriptedReviewer {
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
          const verdict = key.endsWith(':section:1') && round === 1 ? 'FINDINGS' : 'PASS'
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

interface AcceptedMutationReceipt extends MutationReceipt {
  readonly status: 'accepted'
  readonly durable: true
  readonly runId: string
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
    JSON.stringify(message).includes('workflows state is being prepared')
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

async function acceptMutation(
  host: FakeHost,
  call: Promise<{ readonly text?: string }>,
): Promise<AcceptedMutationReceipt> {
  const result = await call
  const submitted = JSON.parse(result?.text ?? '') as MutationReceipt
  expect(submitted).toMatchObject({
    ok: true,
    status: 'submitted',
    durable: false,
    phase: 'queued',
  })
  const deadline = Date.now() + 30_000
  let receipt: MutationReceipt | undefined
  while (Date.now() < deadline) {
    receipt = host.mutationReceipt(submitted.requestId)
    if (receipt !== undefined && receipt.status !== 'submitted') break
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  if (receipt === undefined || receipt.status === 'submitted') {
    throw new Error(
      `the ${submitted.operation} request ${submitted.requestId} did not settle: ${JSON.stringify(receipt)}`,
    )
  }
  if (receipt.status !== 'accepted' || receipt.runId === undefined) {
    throw new Error(
      `the ${receipt.operation} request ${receipt.requestId} was not admitted: ${JSON.stringify(receipt)}`,
    )
  }
  return receipt as AcceptedMutationReceipt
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

    // Close 2: the lane FINDINGS is historical — a code fix does not restart it;
    // the close refuses with the verdict and the documented explicit remedy. The
    // integration unit is still not ready: its retried lane has no approval yet.
    const laneOneKey = firstRound.find((entry) => entry.key.endsWith(':section:1'))?.key
    await writeFile(join(workspace, 'src', 'lane.txt'), 'lane one fixed\n', 'utf8')
    await host.emit('agent/turn-stopping', { agent: host.agent, turn: 2 })
    expect(reviewer.activations).toHaveLength(firstRound.length)
    // The close never releases the settled lane unit: the refusal names the
    // verdict and its explicit fresh round.
    const steerText = host.steers
      .map((message) => (message.content ?? []).map((block) => block.text ?? '').join(''))
      .join('\n')
    expect(steerText).toContain('due review unit(s) have no live review')
    expect(steerText).toContain('only a current PASS ends the review')
    // The documented remedy starts exactly one fresh lane round on its unit key.
    const tool = host.toolDefinitions.find((entry) => entry.name === 'workflows') as
      | {
          execute: (
            args: Record<string, unknown>,
            context: { agent: unknown },
          ) => Promise<{ text?: string }>
        }
      | undefined
    if (tool === undefined) throw new Error('the workflows tool was not registered')
    const started = await acceptMutation(
      host,
      tool.execute(
        { action: 'start', definitionId: 'task-review', change: CHANGE, section: '1' },
        { agent: host.agent },
      ),
    )
    expect(started.runId).not.toBe('')
    await waitFor(() => reviewer.activations.length >= 4, 60_000)
    const laneOneAgain = reviewer.activations.find(
      (entry) => entry.key === laneOneKey && entry.round === 2,
    )
    expect(laneOneAgain).toBeDefined()
    expect(laneOneAgain?.key).toBe(laneOneKey)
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
    expect(reviewer.activations).toHaveLength(beforeIntegration)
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
    // Close 4: every checked task now has committed approval, no lane review is
    // live and the whole-spec PASS is current, so exactly one integration round
    // starts.
    await host.emit('agent/turn-stopping', { agent: host.agent, turn: 4 })
    await waitFor(() => reviewer.activations.length > beforeIntegration, 60_000)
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
            (block.text ?? '').includes('workflows state is being prepared'),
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
})
