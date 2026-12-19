import type { Context } from '@deepseek-ai/cordis'
import type { PromptSection } from '@deepseek-ai/dsh-system-prompt'
import { renderPrompt } from '@deepseek-ai/dsh-system-prompt'
import { describe, expect, it } from 'vitest'
import { apply, DEFAULT_ON_PENDING_VARIABLE } from '../lib/index.js'

interface FakePrompt {
  readonly sections: PromptSection[]
  readonly variables: Map<string, (context: unknown) => string | undefined>
}

function fakeContext(
  defaultOnPending: boolean | undefined,
  assumptionPolicy?: 'operational' | 'reversible',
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
      name === 'goalContinuityStatus' && defaultOnPending !== undefined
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
  const provider = prompt.variables.get(DEFAULT_ON_PENDING_VARIABLE)
  const rendered = {
    sections: [
      {
        name: section.name,
        text: section.text as string,
        ...(section.interpolate === undefined ? {} : { interpolate: section.interpolate }),
      },
    ],
    contexts: [],
    variables: { [DEFAULT_ON_PENDING_VARIABLE]: provider?.(undefined) ?? value },
    tools: [],
  }
  return renderPrompt(rendered as never)
}

describe('effective defaultOnPending in the working contract', () => {
  it('registers the variable instead of a literal section', () => {
    const { ctx, prompt } = fakeContext(true)
    apply(ctx)
    const section = prompt.sections[0] as PromptSection
    expect(section.text).toContain(`{{${DEFAULT_ON_PENDING_VARIABLE}}}`)
    expect(section.interpolate).not.toBe(false)
    expect(prompt.variables.has(DEFAULT_ON_PENDING_VARIABLE)).toBe(true)
  })

  it('renders the enabled policy with its assumption policy, or disabled', () => {
    const operational = fakeContext(true, 'operational')
    apply(operational.ctx)
    const operationalPrompt = assemble(operational.prompt, 'enabled').replace(/\s+/gu, ' ')
    expect(operationalPrompt).toContain('enabled (operational)')

    const reversible = fakeContext(true, 'reversible')
    apply(reversible.ctx)
    const reversiblePrompt = assemble(reversible.prompt, 'enabled').replace(/\s+/gu, ' ')
    expect(reversiblePrompt).toContain('enabled (reversible)')

    const disabled = fakeContext(false)
    apply(disabled.ctx)
    const disabledPrompt = assemble(disabled.prompt, 'disabled').replace(/\s+/gu, ' ')
    expect(disabledPrompt).toContain('assumptionPolicy`: disabled')
    expect(disabledPrompt).toContain('off `timeout: -1`')

    const absent = fakeContext(undefined)
    apply(absent.ctx)
    const absentPrompt = assemble(absent.prompt, 'disabled').replace(/\s+/gu, ' ')
    expect(absentPrompt).toContain('assumptionPolicy`: disabled')
  })

  it('keeps the policy and adoption clauses inside the assembled prompt', () => {
    const reversible = fakeContext(true, 'reversible')
    apply(reversible.ctx)
    const normalized = assemble(reversible.prompt, 'enabled (reversible)').replace(/\s+/gu, ' ')
    expect(normalized).toContain('Reversible defaults: `(Recommended)`')
    expect(normalized).toContain('reversible, restore grants after use')
    expect(normalized).toContain('Timed `pending`: host confirmation')
    expect(normalized).toContain('reuse ask/outcome')
    expect(normalized).toContain('late answer supersedes')
    expect(normalized).toContain('never repeat pending/assumed decisions')
    expect(normalized).toContain(
      'Direct turn, no goal, failed write, multi-question ask: no confirmation',
    )
    expect(normalized).toContain('independent work continues, dependent waits')
    expect(normalized).toContain('No reversible default (even enabled)')
    expect(normalized).toContain('`timeout: -1`, block')
    expect(normalized).toContain('`workspace` under either policy')
    expect(normalized).toContain('`granted` fixture only under `reversible`')
    expect(normalized).toContain('restore grants after use')
    expect(normalized).toContain('decisions never end a turn while independent work continues')
    expect(normalized).toContain('`continue` checkpoint adopts one')
    expect(normalized).toContain('`continue` checkpoint adopts one on eligible root turn')
    expect(normalized).toContain('substantial turn adopts only with configured tool-call minimum')
    expect(normalized).toContain('worker start alone insufficient')
    expect(normalized).toContain('Stopped/done/one-line/single-turn requests adopt nothing')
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
    expect(normalized).toContain('Named scoped grant: no new approval')
    expect(normalized).toContain("execute reviewer's next action")
    expect(normalized).toContain('with authorized route')
    expect(normalized).toContain('Verify tools, commands, inputs first')
    expect(normalized).toContain('tracked files/output')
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
      'Laser focus: pick what capacity allows, finish same set, release if authorized',
    )
    expect(assembled).toContain(
      'use all spare capacity on other ready authorized work until set needs it',
    )
  })

  it('carries the no-heuristics and code-change worktree rules into the prompt', () => {
    const { ctx, prompt } = fakeContext(true, 'operational')
    apply(ctx)
    const assembled = assemble(prompt, 'enabled').replace(/\s+/gu, ' ')
    expect(assembled).toContain('No heuristics, keyword/substring matching, or guessed intent')
    expect(assembled).toContain('scope, permission, routing, or state')
    expect(assembled).toContain('require explicit structured input or verified evidence')
    expect(assembled).toContain('Code changes: fresh sibling Git worktree from main')
    expect(assembled).toContain('switch before first edit')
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
    expect(assembled).toContain('one foreground retry with enough timeout')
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
      'Managed: Host auto-intake, whole-scope reassessment (milestones, always-on Session Execution Review every 30 accumulated active minutes)',
    )
    expect(assembled).toContain('early/late standalone lanes, worker reuse, review requests')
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
    ]
    for (const mode of modes) {
      const { ctx, prompt } = fakeContext(mode.defaultOnPending, mode.assumptionPolicy)
      apply(ctx)
      const assembled = assemble(prompt, mode.name)
      expect(Buffer.byteLength(assembled, 'utf8'), mode.name).toBeLessThanOrEqual(6300)
      expect(Buffer.byteLength(assembled, 'utf8') / 4, mode.name).toBeLessThanOrEqual(1575)
      expect(assembled).toContain(
        'always-on Session Execution Review every 30 accumulated active minutes',
      )
    }
  })
})
