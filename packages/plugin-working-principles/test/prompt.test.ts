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

interface FakePrompt {
  readonly sections: PromptSection[]
  readonly variables: Map<string, (context: unknown) => string | undefined>
}

function fakeContext(
  defaultOnPending: boolean | undefined,
  assumptionPolicy?: 'operational' | 'reversible',
  controller = false,
  controllerState: 'READY' | 'absent' = 'READY',
): {
  ctx: Context
  prompt: FakePrompt
} {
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
        ? {
            status: () => ({
              state: controllerState,
              phase: controllerState === 'absent' ? 'absent' : 'active',
            }),
          }
        : name === 'goalContinuityStatus' && defaultOnPending !== undefined
          ? {
              automation: true,
              defaultOnPending,
              ...(assumptionPolicy === undefined ? {} : { assumptionPolicy }),
            }
          : undefined,
  } as unknown as Context
  return { ctx, prompt }
}

function assemble(prompt: FakePrompt, value: string): string {
  const section = prompt.sections[0] as PromptSection
  const pending = prompt.variables.get(DEFAULT_ON_PENDING_VARIABLE)
  const creation = prompt.variables.get(GOAL_CREATION_VARIABLE)
  const pendingPolicy = prompt.variables.get(GOAL_PENDING_POLICY_VARIABLE)
  const completionPolicy = prompt.variables.get(GOAL_COMPLETION_POLICY_VARIABLE)
  const context = { agent: { id: 'session-1' } }
  const rendered = {
    sections: [
      {
        name: section.name,
        text: section.text as string,
        ...(section.interpolate === undefined ? {} : { interpolate: section.interpolate }),
      },
    ],
    contexts: [],
    variables: {
      [DEFAULT_ON_PENDING_VARIABLE]: pending?.(context) ?? value,
      [GOAL_CREATION_VARIABLE]: creation?.(context) ?? 'legacy',
      [GOAL_PENDING_POLICY_VARIABLE]: pendingPolicy?.(context) ?? '',
      [GOAL_COMPLETION_POLICY_VARIABLE]: completionPolicy?.(context) ?? '',
    },
    tools: [],
  }
  return renderPrompt(rendered as never)
}

describe('effective defaultOnPending in the working contract', () => {
  it('registers the policy variable for compatibility and keeps the goal-controller policy', () => {
    const { ctx, prompt } = fakeContext(false, undefined, true)
    apply(ctx)
    const section = prompt.sections[0] as PromptSection
    expect(section.interpolate).not.toBe(false)
    expect(prompt.variables.has(DEFAULT_ON_PENDING_VARIABLE)).toBe(true)
    expect(prompt.variables.has(GOAL_CREATION_VARIABLE)).toBe(true)
    expect(prompt.variables.has(GOAL_PENDING_POLICY_VARIABLE)).toBe(true)
    expect(prompt.variables.has(GOAL_COMPLETION_POLICY_VARIABLE)).toBe(true)
    expect(
      prompt.variables.get(DEFAULT_ON_PENDING_VARIABLE)?.({ agent: { id: 'session-1' } }),
    ).toContain('controller: authorized reversible defaults proceed')
    expect(prompt.variables.get(GOAL_CREATION_VARIABLE)?.({})).toContain(
      'create goal before first step',
    )
    const rendered = assemble(prompt, 'controller')
    expect(rendered).toContain('`waiting-user` only for proven owner-only')
    expect(rendered).toContain('goal_controller_propose_completion')
  })

  it('renders controller and standalone legacy policy configurations distinctly', () => {
    const controller = fakeContext(false, undefined, true)
    apply(controller.ctx)
    const controllerPrompt = assemble(controller.prompt, 'controller').replace(/\s+/gu, ' ')
    expect(controllerPrompt).toContain('controller: authorized reversible defaults proceed')
    expect(controllerPrompt).toContain('no timeout or assumed answer')
    expect(controllerPrompt).toContain('controller: forbidden')
    expect(controllerPrompt).toContain('`waiting-user` only for proven owner-only')
    expect(controllerPrompt).toContain('goal_controller_propose_completion')
    expect(controllerPrompt).not.toContain('disabled: timeout')

    const operational = fakeContext(true, 'operational')
    apply(operational.ctx)
    const operationalPrompt = assemble(operational.prompt, 'enabled').replace(/\s+/gu, ' ')
    expect(operationalPrompt).toContain('enabled/operational')
    expect(operationalPrompt).not.toContain('Goal Controller')
    expect(operationalPrompt).not.toContain('goal_controller_propose_completion')
    expect(operationalPrompt).toContain('An independent block review gates a proposed goal block')

    const reversible = fakeContext(true, 'reversible')
    apply(reversible.ctx)
    const reversiblePrompt = assemble(reversible.prompt, 'enabled').replace(/\s+/gu, ' ')
    expect(reversiblePrompt).toContain('enabled/reversible')
    expect(reversiblePrompt).not.toContain('Goal Controller')
    expect(reversiblePrompt).not.toContain('goal_controller_propose_completion')
    expect(reversiblePrompt).toContain('Report `complete` only from current evidence')

    const disabled = fakeContext(false)
    apply(disabled.ctx)
    const disabledPrompt = assemble(disabled.prompt, 'disabled').replace(/\s+/gu, ' ')
    expect(disabledPrompt).toContain('disabled: timeout: -1')
    expect(disabledPrompt).toContain('withhold dependent work')
    expect(disabledPrompt).not.toContain('Goal Controller')
    expect(disabledPrompt).not.toContain('goal_controller_propose_completion')

    const absent = fakeContext(undefined)
    apply(absent.ctx)
    const absentPrompt = assemble(absent.prompt, 'disabled').replace(/\s+/gu, ' ')
    expect(absentPrompt).toContain('disabled: timeout: -1')
    expect(absentPrompt).not.toContain('Goal Controller')
    expect(absentPrompt).not.toContain('goal_controller_propose_completion')

    const noManagedGoal = fakeContext(false, undefined, true, 'absent')
    apply(noManagedGoal.ctx)
    const noGoalPrompt = assemble(noManagedGoal.prompt, 'disabled').replace(/\s+/gu, ' ')
    expect(noGoalPrompt).toContain('disabled: timeout: -1')
    expect(noGoalPrompt).toContain('withhold dependent work')
    expect(noGoalPrompt).not.toContain('controller: authorized reversible defaults proceed')
    expect(noGoalPrompt).not.toContain('goal_controller_propose_completion')
  })

  it('keeps the policy and adoption clauses inside the assembled prompt', () => {
    const reversible = fakeContext(true, 'reversible')
    apply(reversible.ctx)
    const normalized = assemble(reversible.prompt, 'enabled (reversible)').replace(/\s+/gu, ' ')
    expect(normalized).toContain('Reversible defaults: `(Recommended)`')
    expect(normalized).toContain('silence is not consent')
    expect(normalized).toContain('difficulty, uncertainty, checks, context loss')
    expect(normalized).toContain('payment/top-up, login/MFA, physical access')
    expect(normalized).toContain('name action, why owner-only, alternatives checked')
    expect(normalized).toContain('An independent block review gates a proposed goal block')
    expect(normalized).toContain("denied block continues with the review's next action")
    expect(normalized).toContain('it is never a reason to ask permission')
    expect(normalized).toContain('Report `complete` only from current evidence')
    expect(normalized).toContain('`timeout: -1`, block')
    expect(normalized).toContain('`workspace` under either policy')
    expect(normalized).toContain('`granted` fixture only under `reversible`')
    expect(normalized).toContain('Decisions never end a turn while independent work continues')
    expect(normalized).toContain('`continue` checkpoint adopts one')
    expect(normalized).toContain('`continue` checkpoint adopts one on eligible root turn')
    expect(normalized).toContain('substantial turn only with tool-call minimum')
    expect(normalized).toContain('worker start alone insufficient')
    expect(normalized).toContain('Stopped/done/one-line/single-turn adopt nothing')
    expect(normalized).toContain('sole viable operational option: state/take it')
    expect(normalized).toContain('plan lanes/owners/scopes before edit')
    expect(normalized).toContain(
      'checkpoints refresh remaining plan and challenge serial assumptions',
    )
    // The dissent rule must survive into the always-on prompt.
    expect(normalized).toContain('reopen only for new evidence/harm')
    // A completion reply must still cite the commit and its passing check.
    expect(normalized).toContain('Name commit and check in reply')
    expect(normalized).toContain('lifecycle/acceptance scenario')
    expect(normalized).toContain('Pick tests for agreed result')
    expect(normalized).toContain('Do not edit in plan mode')
    expect(normalized).toContain('legacy `.dsh/goal-continuity`')
    expect(normalized).not.toContain('Goal Controller')
    expect(normalized).not.toContain('goal_controller_propose_completion')
    expect(normalized).toContain('with authorized route')
    expect(normalized).toContain('Verify tools, commands, inputs first')
    expect(normalized).toContain('tracked files/output')
  })

  it('renders controller goal creation responsibility and retains legacy checkpoint adoption', () => {
    const controller = fakeContext(false, undefined, true)
    apply(controller.ctx)
    const controllerPrompt = assemble(controller.prompt, 'controller').replace(/\s+/gu, ' ')
    expect(controllerPrompt).toContain(
      'Controller: create goal before first step; pause is a round.',
    )
    expect(controllerPrompt).toContain(
      'No adoption from substantial turn/`continue` checkpoint; omitted stays absent.',
    )
    expect(controllerPrompt).toContain('Single-turn/one-line/informational: none.')
    expect(controllerPrompt).not.toContain('`continue` checkpoint adopts one')
    expect(controllerPrompt).not.toContain('substantial turn only')
    expect(controllerPrompt).not.toContain('Stopped/done/one-line/single-turn adopt nothing')
    expect(controllerPrompt).toContain('goal_controller_propose_completion')
    expect(controllerPrompt).toContain('update_goal blocked')
    expect(controllerPrompt).toContain('blocked_reason')

    const legacy = fakeContext(false, undefined, false)
    apply(legacy.ctx)
    const legacyPrompt = assemble(legacy.prompt, 'disabled').replace(/\s+/gu, ' ')
    expect(legacyPrompt).toContain('goal before first step')
    expect(legacyPrompt).toContain('`continue` checkpoint adopts one on eligible root turn')
    expect(legacyPrompt).toContain(
      'substantial turn only with tool-call minimum, two written path groups, open todo',
    )
    expect(legacyPrompt).toContain('worker start alone insufficient')
    expect(legacyPrompt).toContain('Stopped/done/one-line/single-turn adopt nothing')
    expect(legacyPrompt).not.toContain('create the goal yourself')
    expect(legacyPrompt).not.toContain('Goal Controller')
    expect(legacyPrompt).not.toContain('goal_controller_propose_completion')
  })

  it('carries the verification-cost rule into the assembled prompt', () => {
    const { ctx, prompt } = fakeContext(true, 'operational')
    apply(ctx)
    const assembled = assemble(prompt, 'enabled').replace(/\s+/gu, ' ')
    expect(assembled).toContain('Check cost:')
    expect(assembled).toContain('narrow check per commit/handoff')
    expect(assembled).toContain('one full gate per integration batch on pinned revision')
    expect(assembled).toContain('reused for verdict-only rounds')
    expect(assembled).toContain('rerun after code/asset changes')
    expect(assembled).toContain('launch expected overrun in background')
    expect(assembled).toContain('configured command outranks')
    expect(assembled).toContain('report unmet gate')
  })

  it('carries laser focus into the assembled prompt without a skill load', () => {
    const { ctx, prompt } = fakeContext(true, 'operational')
    apply(ctx)
    const assembled = assemble(prompt, 'enabled').replace(/\s+/gu, ' ')
    expect(prompt.sections).toHaveLength(1)
    expect(assembled).toContain(
      'Laser focus: pick the minimal set using available capacity, finish same set, release if authorized',
    )
    expect(assembled).toContain(
      'use all spare capacity on other ready authorized work; return it at the first safe handoff, not while it is busy with an active review',
    )
    expect(assembled).not.toContain('pick what capacity allows')
    expect(assembled).not.toContain('until set needs it')
  })

  it('carries the no-heuristics and code-change worktree rules into the prompt', () => {
    const { ctx, prompt } = fakeContext(true, 'operational')
    apply(ctx)
    const assembled = assemble(prompt, 'enabled').replace(/\s+/gu, ' ')
    expect(assembled).toContain('No heuristics, keyword/substring matching, or guessed intent')
    expect(assembled).toContain('scope, permission, routing, or state')
    expect(assembled).toContain('require explicit structured input or verified evidence')
    expect(assembled).toContain('Code changes: fresh sibling Git worktree from main')
    expect(assembled).toContain('create/enter via `enter_worktree` before first edit')
    expect(assembled).toContain('cwd/Environment follow')
    expect(assembled).toContain('`workdir`/`git -C` does not switch')
    expect(assembled).toContain('never edit main')
  })

  it('treats a timed-out foreground check as still running', () => {
    const { ctx, prompt } = fakeContext(true, 'operational')
    apply(ctx)
    const assembled = assemble(prompt, 'enabled').replace(/\s+/gu, ' ')
    // A blocking check that hits the tool timeout returns a background handle; the prompt must
    // direct observing that handle, not reporting failure or relaunching the check.
    expect(assembled).toContain('observe timed-out handle, never relaunch')
    expect(assembled).toContain('background result leaves gate unmet')
    expect(assembled).toContain('one foreground retry with timeout')
    expect(assembled).toContain('else report unmet gate')
  })

  it('directs one batched review start and a lane-worktree review with no skill or run active', () => {
    const { ctx, prompt } = fakeContext(true, 'operational')
    apply(ctx)
    const assembled = assemble(prompt, 'enabled').replace(/\s+/gu, ' ')
    // The contract section alone carries both tactics: no skill is loaded and no run is active.
    expect(prompt.sections).toHaveLength(1)
    expect(assembled).toContain('once per due wave')
    expect(assembled).toContain('one selector-free `workflows(action: "start", all: true)` call')
    expect(assembled).toContain('in calling session/workspace')
    expect(assembled).toContain(
      'owning session starts each lane task/section review in its worktree before merge',
    )
  })

  it('explains managed execution, its restrictions, and its fallback in the same section', () => {
    const { ctx, prompt } = fakeContext(true, 'reversible')
    apply(ctx)
    const assembled = assemble(prompt, 'enabled (reversible)').replace(/\s+/gu, ' ')
    expect(prompt.sections).toHaveLength(1)
    expect(assembled).toContain(
      'Managed: Host auto-intake, whole-scope reassessment (milestones, Session Execution Review per 30 active minutes)',
    )
    expect(assembled).toContain('early/late lanes, worker reuse, review requests')
    expect(assembled).toContain('Host-confirmed assignments/verified waits')
    expect(assembled).toContain(
      'check coverage, split independent work, resolve gaps, decide semantics',
    )
    expect(assembled).toContain('never repeat starts or ask owner to schedule')
    expect(assembled).toContain('Lead-only: permitted assessment, required independent review')
    expect(assembled).toContain(
      'full child ban blocks mandatory child review without self-approval',
    )
    expect(assembled).toContain(
      'Disabled/unsupported: note, keep tagged delegation, explicit review',
    )
  })

  it('leaves ticks to the lead after exclusive handoff and separates manual from managed tags', () => {
    for (const policy of [
      {
        defaultOnPending: true,
        assumptionPolicy: 'operational' as const,
        label: 'enabled (operational)',
      },
      {
        defaultOnPending: true,
        assumptionPolicy: 'reversible' as const,
        label: 'enabled (reversible)',
      },
      { defaultOnPending: false, assumptionPolicy: undefined, label: 'disabled' },
    ]) {
      const { ctx, prompt } = fakeContext(policy.defaultOnPending, policy.assumptionPolicy)
      apply(ctx)
      const assembled = assemble(prompt, policy.label).replace(/\s+/gu, ' ')
      expect(assembled).toContain(
        'Only lead ticks verified tasks after exclusive working-copy handoff in handed-off sibling; never batch ticks',
      )
      expect(assembled).toContain(
        'manual name/description; managed authenticated assignment description/metadata, not DSH child name',
      )
    }
  })

  it('keeps Team, sequential, and restricted work inside the always-on prompt budget', () => {
    const modes = [
      { name: 'Team', defaultOnPending: true, assumptionPolicy: 'reversible' as const },
      { name: 'sequential', defaultOnPending: true, assumptionPolicy: 'operational' as const },
      { name: 'restricted', defaultOnPending: false, assumptionPolicy: undefined },
      {
        name: 'Controller',
        defaultOnPending: false,
        assumptionPolicy: undefined,
        controller: true,
      },
    ]
    for (const mode of modes) {
      const { ctx, prompt } = fakeContext(
        mode.defaultOnPending,
        mode.assumptionPolicy,
        'controller' in mode && mode.controller,
      )
      apply(ctx)
      const assembled = assemble(prompt, mode.name)
      expect(Buffer.byteLength(assembled, 'utf8'), mode.name).toBeLessThanOrEqual(6000)
      expect(Buffer.byteLength(assembled, 'utf8') / 4, mode.name).toBeLessThanOrEqual(1500)
      expect(assembled).toContain('Session Execution Review per 30 active minutes')
    }
  })
})
