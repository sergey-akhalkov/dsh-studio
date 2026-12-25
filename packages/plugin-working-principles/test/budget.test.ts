import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import type { PromptSection } from '@deepseek-ai/dsh-system-prompt'
import { renderPrompt } from '@deepseek-ai/dsh-system-prompt'
import { describe, expect, it } from 'vitest'
import {
  apply,
  DEFAULT_ON_PENDING_VARIABLE,
  GOAL_COMPLETION_POLICY_VARIABLE,
  GOAL_CREATION_VARIABLE,
  GOAL_PENDING_POLICY_VARIABLE,
} from '../lib/index.js'

/**
 * The always-on contract is paid on every model step of every session, so its
 * size is a hard budget rather than a preference. A token is estimated as one
 * quarter of the UTF-8 byte count, the same metric the documentation uses. The
 * registered section includes the footer, so both are measured.
 */

const packageDir = fileURLToPath(new URL('..', import.meta.url))
const contractPath = join(packageDir, 'assets', 'working-principles', 'contract.md')
const contract = readFileSync(contractPath, 'utf8')

interface FakePrompt {
  readonly sections: PromptSection[]
  readonly variables: Map<string, (context: unknown) => string | undefined>
}

function fakeContext(
  defaultOnPending: boolean,
  assumptionPolicy?: 'operational' | 'reversible',
  controller = false,
): { ctx: Context; prompt: FakePrompt } {
  const prompt: FakePrompt = { sections: [], variables: new Map() }
  const ctx = {
    skills: { registerProvider: () => () => undefined },
    systemPrompt: {
      section: (section: PromptSection) => {
        prompt.sections.push(section)
        return () => undefined
      },
      variable: (name: string, provider: (context: unknown) => string | undefined) => {
        prompt.variables.set(name, provider)
        return () => undefined
      },
    },
    get: (name: string) =>
      name === 'goalController' && controller
        ? {}
        : name === 'goalContinuityStatus'
          ? {
              automation: true,
              defaultOnPending,
              ...(assumptionPolicy === undefined ? {} : { assumptionPolicy }),
            }
          : undefined,
  } as unknown as Context
  return { ctx, prompt }
}

/** Render the registered section with the profile's actual policy provider. */
function registeredSection(
  defaultOnPending: boolean,
  assumptionPolicy?: 'operational' | 'reversible',
  controller = false,
): string {
  const { ctx, prompt } = fakeContext(defaultOnPending, assumptionPolicy, controller)
  apply(ctx)
  const section = prompt.sections[0] as PromptSection
  const pending = prompt.variables.get(DEFAULT_ON_PENDING_VARIABLE)
  const creation = prompt.variables.get(GOAL_CREATION_VARIABLE)
  const pendingPolicy = prompt.variables.get(GOAL_PENDING_POLICY_VARIABLE)
  const completionPolicy = prompt.variables.get(GOAL_COMPLETION_POLICY_VARIABLE)
  return renderPrompt({
    sections: [
      {
        name: section.name,
        text: section.text as string,
        ...(section.interpolate === undefined ? {} : { interpolate: section.interpolate }),
      },
    ],
    contexts: [],
    variables: {
      [DEFAULT_ON_PENDING_VARIABLE]: pending?.(undefined) ?? 'disabled',
      [GOAL_CREATION_VARIABLE]: creation?.(undefined) ?? 'legacy',
      [GOAL_PENDING_POLICY_VARIABLE]: pendingPolicy?.(undefined) ?? '',
      [GOAL_COMPLETION_POLICY_VARIABLE]: completionPolicy?.(undefined) ?? '',
    },
    tools: [],
  } as never)
}

const POLICY_CONFIGS = [
  { name: 'operational', defaultOnPending: true, assumptionPolicy: 'operational' as const },
  { name: 'reversible', defaultOnPending: true, assumptionPolicy: 'reversible' as const },
  { name: 'disabled', defaultOnPending: false, assumptionPolicy: undefined },
  { name: 'controller', defaultOnPending: false, assumptionPolicy: undefined, controller: true },
] as const
const registered = POLICY_CONFIGS.map((config) => ({
  ...config,
  // The registered section text already includes the always-on footer.
  bytes: Buffer.byteLength(
    registeredSection(
      config.defaultOnPending,
      config.assumptionPolicy,
      'controller' in config && config.controller,
    ),
    'utf8',
  ),
}))
const sectionBytes = Math.max(...registered.map((entry) => entry.bytes))
const estimatedTokens = sectionBytes / 4

const BUDGET_TOKENS = 1575
const MINIMUM_BYTES = 3200
// The documented ceiling is the registered section, footer included.
const MAX_SECTION_BYTES = 6300

describe('always-on contract budget', () => {
  it('stays inside the 6,300-byte section budget for each actual policy rendering', () => {
    for (const entry of registered) {
      expect(
        entry.bytes,
        `the ${entry.name} rendering of the registered working-principles section is ${entry.bytes} bytes, over the ${MAX_SECTION_BYTES}-byte budget`,
      ).toBeLessThanOrEqual(MAX_SECTION_BYTES)
    }
    expect(estimatedTokens).toBeLessThanOrEqual(BUDGET_TOKENS)
  })

  it('stays within the reviewed contract size range', () => {
    expect(Math.min(...registered.map((entry) => entry.bytes))).toBeGreaterThanOrEqual(
      MINIMUM_BYTES,
    )
  })

  it('requires overlapping heavy commands with independent work and reviews', () => {
    expect(contract).toContain('Overlap heavy commands with independent work/reviews; never idle.')
    const skill = readFileSync(
      join(packageDir, 'assets', 'working-principles', 'SKILL.md'),
      'utf8',
    ).replace(/\s+/g, ' ')
    expect(skill).toContain('While a heavy build, gate or verification runs')
    expect(skill).toContain('Never start or drive a live review on moving or uncommitted inputs')
    expect(skill).toContain('or run a build/gen while a live review runs')
    expect(skill).toContain(
      'Before starting any heavy command, list the parallel work it can overlap',
    )
  })

  it('states the quiz rule for a user decision', () => {
    expect(contract).toContain('`ask_user_question`')
    expect(contract).toContain('(Recommended)')
    expect(contract).toContain('plus/minus per option')
    expect(contract).toContain('no marginal')
    expect(contract).toContain('sole viable operational option: state/take it')
  })

  it('states laser focus in the existing delegation section', () => {
    const delegation = (
      contract.split('## Delegate only to parallelize')[1]?.split('## ')[0] ?? ''
    ).replace(/\s+/g, ' ')
    expect(delegation).toContain(
      'Laser focus: pick the minimal set using available capacity, finish same set, release if authorized',
    )
    expect(delegation).toContain(
      'use all spare capacity on other ready authorized work; return it at the first safe handoff, not while it is busy with an active review',
    )
    expect(delegation).not.toContain('pick what capacity allows')
    expect(delegation).not.toContain('until set needs it')
    expect(delegation).toContain('One agent default.')
  })

  it('names no invocation the Harness does not provide', () => {
    expect(contract).not.toMatch(/`\/[a-z-]+/)
  })

  it('states the goal-controller execution policy in the existing section', () => {
    const controller = registeredSection(false, undefined, true).replace(/\s+/gu, ' ')
    const legacy = registeredSection(false, undefined, false).replace(/\s+/gu, ' ')
    expect(controller).toContain('`job_output(wait: true)`')
    expect(controller).toContain('one checkable user-only obstacle')
    expect(controller).toContain('user-only')
    expect(controller).toContain('not menu')
    expect(controller).toContain('Runtime permission never blocks')
    expect(controller).toContain('evidence for every requirement')
    expect(controller).toContain('max_goal_rounds')
    expect(controller).toContain('Goal Controller sets `waiting-user`')
    expect(controller).toContain('why owner-only')
    expect(controller).toContain('goal_controller_propose_completion')
    expect(controller).toContain('legacy `.dsh/goal-continuity`')
    expect(controller).toContain('Late answers: accept choice')
    expect(controller).toContain('fix work under a different reversible default')
    expect(legacy).not.toContain('Goal Controller')
    expect(legacy).not.toContain('goal_controller_propose_completion')
  })

  it('states goal question continuation and forbids a continue question', () => {
    const controller = registeredSection(false, undefined, true).replace(/\s+/gu, ' ')
    expect(controller).toContain('Reversible defaults: `(Recommended)`')
    expect(controller).toContain('silence is not consent')
    expect(controller).toContain('payment/top-up, login/MFA, physical access')
    expect(controller).toContain('owner-held data, or authority beyond a grant')
    expect(controller).toContain('are not blockers')
    expect(controller).toContain('Propose action, why owner-only, alternatives checked')
    expect(controller).toContain('resolution re-evaluates without resume')
    expect(controller).toContain('`workspace` under either policy')
    expect(controller).toContain('`granted` fixture only under `reversible`')
    expect(controller).toContain(
      'scope/product/publication/credential/destructive/physical choices',
    )
    expect(controller).toContain('`timeout: -1`, block')
    expect(controller).toContain('Decisions never end a turn while independent work continues')
    const legacy = registeredSection(true, 'reversible', false).replace(/\s+/gu, ' ')
    expect(legacy).toContain('silence is not consent')
    expect(legacy).toContain(
      'Difficulty, uncertainty, checks, context loss, provider/internal limits',
    )
    expect(legacy).toContain('payment/top-up, login/MFA, physical access')
    expect(legacy).toContain('name the action, why owner-only, alternatives checked')
    expect(legacy).not.toContain('Goal Controller')
    expect(legacy).not.toContain('goal_controller_propose_completion')
  })

  it('states the configuration-over-constants rule', () => {
    const section = (contract.split('## Recover instead of repeating')[1] ?? '').replace(
      /\s+/g,
      ' ',
    )
    expect(section).toContain('Operational knob: documented configured default')
    expect(section).toContain('documented configured default, not a constant')
    expect(section).toContain('leave unrelated behavior fixed')
  })

  it('states the user-only blocker, means, and scope rules', () => {
    const scope = contract.split('## Scope belongs to the user')[1]?.split('## Delegate')[0] ?? ''
    expect(scope).toContain('a means')
    expect(scope).toContain('test-only activation')
    expect(scope).toContain('production behavior change')
    expect(scope).toContain('Scope decisions')
    expect(scope).toContain('lifecycle/acceptance scenario')
    expect(scope).toContain('Pick tests for agreed result')
    expect(contract).toContain('legacy `.dsh/goal-continuity`')
    expect(contract).toContain('Verify tools, commands, inputs first')
    expect(contract).toContain('tracked files/output')
    expect(contract).toContain('with authorized route')
    expect(contract).toContain('escalate with cause and remedy')
    const controller = registeredSection(false, undefined, true).replace(/\s+/gu, ' ')
    expect(controller).toContain('Completion and blockers are proposals')
    expect(controller).toContain('goal_controller_propose_completion')
    const legacy = registeredSection(false, undefined, false).replace(/\s+/gu, ' ')
    expect(legacy).not.toContain('Completion and blockers are proposals')
    expect(legacy).not.toContain('goal_controller_propose_completion')
    expect(legacy).toContain('An independent block review gates a proposed goal block')
    expect(legacy).toContain("denied block continues with the review's next action")
    expect(legacy).toContain('Report `complete` only from current evidence')
  })

  it('makes a multi-step task a goal and exempts single-turn requests', () => {
    const legacy = registeredSection(false, undefined, false).replace(/\s+/gu, ' ')
    expect(legacy).toContain('Multi-step task: goal before first step')
    expect(legacy).toContain('`continue` checkpoint adopts one')
    expect(legacy).toContain('`continue` checkpoint adopts one on eligible root turn')
    expect(legacy).toContain(
      'substantial turn adopts only with configured tool-call minimum, two written path groups, open todo',
    )
    expect(legacy).toContain('two written path groups')
    expect(legacy).toContain('worker start alone insufficient')
    expect(legacy).toContain('Stopped/done/one-line/single-turn requests adopt nothing')
    expect(legacy).not.toContain('create the goal yourself')
    expect(legacy).not.toContain('Goal Controller')
    expect(legacy).not.toContain('goal_controller_propose_completion')

    const controller = registeredSection(false, undefined, true).replace(/\s+/gu, ' ')
    expect(controller).toContain(
      'Multi-step task: create the goal yourself before the first step; pause is a round.',
    )
    expect(controller).toContain(
      'No automatic goal adoption exists in controller mode: the Goal Controller adopts no goal from a substantial turn or `continue` checkpoint, so an omitted goal stays absent.',
    )
    expect(controller).toContain(
      'Single-turn, one-line, or purely informational requests need no goal.',
    )
    expect(controller).not.toContain('`continue` checkpoint adopts one')
    expect(controller).not.toContain('substantial turn adopts only')
    expect(controller).toContain('Goal Controller sets `waiting-user`')
    expect(controller).toContain('goal_controller_propose_completion')
  })

  it('names the workflow as the review owner while the tools and records remain', () => {
    const claims = (contract.split('## Claims are evidence or they are nothing')[1] ?? '').replace(
      /\s+/g,
      ' ',
    )
    expect(claims).toContain('workflow owns review close')
    expect(claims).toContain('tools and records remain')
  })

  it('requires the run the user runs and a machine left as it was found', () => {
    const claims = (contract.split('## Claims are evidence or they are nothing')[1] ?? '').replace(
      /\s+/g,
      ' ',
    )
    // The reported failure: a fix announced from a log line, with the host it
    // started still holding the port the user's next run needs.
    expect(claims).toContain('Run what user runs, observe')
    expect(claims).toContain('leave nothing running')
  })

  it('carries the lane plan, bottleneck, remedy, and next action in a checkpoint', () => {
    const section = (contract.split('## Recover instead of repeating')[1] ?? '').replace(
      /\s+/g,
      ' ',
    )
    expect(contract).toContain('`work_checkpoint`')
    expect(section).toContain(
      'lanes, `verified`, `bottleneck` (owner, blocking lanes), remedy, `next`',
    )
    expect(section).toContain('execute remedy before close')
    expect(section).toContain(
      'Every independent runnable non-lead lane starts its tagged worker before close',
    )
    expect(section).toContain('integrate in main agent')
    expect(section).toContain('only verified managed capacity deferral leaves a start pending')
    expect(contract).not.toContain('serialReason')
    expect(contract).not.toContain('speedup')
  })

  it('requires a route change for a bottleneck surviving a second checkpoint', () => {
    const section = (contract.split('## Recover instead of repeating')[1] ?? '').replace(
      /\s+/g,
      ' ',
    )
    expect(section).toContain('Bottleneck surviving a second checkpoint: route change')
    expect(section).toContain('new owner, blocking lane, or user decision')
    expect(section).toContain('not a wait')
  })

  it('names independent lanes with owners and scopes and refreshes the plan', () => {
    const delegation = (
      contract.split('## Delegate only to parallelize')[1]?.split('## ')[0] ?? ''
    ).replace(/\s+/g, ' ')
    expect(delegation).toContain('One agent default')
    expect(delegation).toContain('Multi-file/multi-step tasks')
    expect(delegation).toContain('lanes/owners/scopes')
    expect(delegation).toContain('before edit')
    expect(delegation).toContain('plan lanes/owners/scopes before edit')
    expect(delegation).toContain(
      'checkpoints refresh remaining plan and challenge serial assumptions',
    )
    expect(delegation).toContain('one tagged worker per other independent lane')
    expect(delegation).toContain('little shared context, compact result')
    expect(delegation).toContain('Team mode: track delegated lane owners/progress on task board.')
    expect(delegation).toContain('verify in fresh context')
  })

  it('expresses serial work as a shared resource tail, never a single owner or prose reason', () => {
    const delegation = (
      contract.split('## Delegate only to parallelize')[1]?.split('## ')[0] ?? ''
    ).replace(/\s+/g, ' ')
    expect(delegation).toContain('max one runnable lane')
    expect(delegation).toContain('`lane-tag: <change>#<n>`')
    expect(delegation).toContain('`checkpoint-lane: <checkpointId>/<laneId>`')
    expect(delegation).toContain(
      'manual name/description; managed authenticated assignment description/metadata, not DSH child name',
    )
    expect(delegation).toContain('Last heading carries `serial`/`resource:` only if serialized')
    expect(delegation).toContain('never owner')
    expect(delegation).toContain('`mode: write` lane')
    expect(delegation).toContain('default, even new file')
    expect(delegation).toContain('sibling Git worktree root')
    expect(delegation).toContain('`mode: read` shares lead root')
  })

  it('explains managed execution, reassessment, restrictions, and unmanaged fallback', () => {
    const delegation = (
      contract.split('## Delegate only to parallelize')[1]?.split('## ')[0] ?? ''
    ).replace(/\s+/g, ' ')
    expect(delegation).toContain(
      'Managed: Host auto-intake, whole-scope reassessment (milestones, Session Execution Review per 30 active minutes)',
    )
    expect(delegation).toContain('early/late lanes, worker reuse, review requests')
    expect(delegation).toContain('Host-confirmed assignments/verified waits')
    expect(delegation).toContain(
      'check coverage, split independent work, resolve gaps, decide semantics',
    )
    expect(delegation).toContain('never repeat starts or ask owner to schedule')
    expect(delegation).toContain('Lead-only: permitted assessment, required independent review')
    expect(delegation).toContain(
      'full child ban blocks mandatory child review without self-approval',
    )
    expect(delegation).toContain(
      'Disabled/unsupported: note, keep tagged delegation, explicit review',
    )
    expect(delegation).not.toContain('quiet deadline')
    expect(contract).not.toContain('## Managed execution')
    expect(contract).not.toContain('## Review dispatch')
  })

  it('exempts a one-line fix from the plan and worker rule', () => {
    expect(contract).toContain('one-line fix needs none')
    expect(contract).toContain('Do not edit in plan mode')
    expect(contract).toContain('{{goal_creation_policy}}')
  })

  it('forbids heuristic authority and requires harness worktree switching for code changes', () => {
    expect(contract).toContain(
      'No heuristics, keyword/substring matching, or guessed intent as authority',
    )
    expect(contract).toContain('scope, permission, routing, or state')
    expect(contract).toContain('require explicit structured input or verified evidence')
    expect(contract).toContain('Code changes: fresh sibling Git worktree from main')
    expect(contract).toContain('create/enter via `enter_worktree` before first edit')
    expect(contract).toContain('cwd/Environment follow')
    expect(contract).toContain('`workdir`/`git -C` does not switch')
    expect(contract).toContain('never edit main')
  })

  it('checks in at the configured step interval with a bottleneck and its remedy', () => {
    const section = (contract.split('## Recover instead of repeating')[1] ?? '').replace(
      /\s+/g,
      ' ',
    )
    expect(section).toContain('At pause/step interval, `work_checkpoint`')
    expect(section).toContain('`bottleneck`')
    expect(section).toContain('owner, blocking lanes')
    expect(section).toContain('remedy')
  })
  it('bounds the cost of a verification round', () => {
    const claims = (contract.split('## Claims are evidence or they are nothing')[1] ?? '').replace(
      /\s+/gu,
      ' ',
    )
    expect(claims).toContain('Check cost: narrow check per commit/handoff')
    expect(claims).toContain('one full gate per integration batch on pinned revision')
    expect(claims).toContain('configured command outranks')
  })

  it('directs one batched review start per workspace and a lane-worktree review', () => {
    const claims = (contract.split('## Claims are evidence or they are nothing')[1] ?? '').replace(
      /\s+/gu,
      ' ',
    )
    // The dispatch rule joins the existing section; it adds no separate always-on section.
    expect(claims).toContain('once per due wave')
    expect(claims).toContain('one selector-free `workflows(action: "start", all: true)` call')
    expect(claims).toContain('in calling session/workspace')
    expect(claims).toContain(
      'owning session starts each lane task/section review in its worktree before merge',
    )
    expect(contract).not.toContain('## Review dispatch')
  })

  it('makes only the lead tick verified tasks after exclusive handoff', () => {
    const claims = (contract.split('## Claims are evidence or they are nothing')[1] ?? '').replace(
      /\s+/gu,
      ' ',
    )
    expect(claims).toContain(
      'Only lead ticks verified tasks after exclusive working-copy handoff in handed-off sibling',
    )
    expect(claims).toContain('never batch ticks')
  })

  it('separates manual tag placement from managed authenticated assignment metadata', () => {
    const delegation = (
      contract.split('## Delegate only to parallelize')[1]?.split('## ')[0] ?? ''
    ).replace(/\s+/g, ' ')
    expect(delegation).toContain(
      'manual name/description; managed authenticated assignment description/metadata, not DSH child name',
    )
  })
})
