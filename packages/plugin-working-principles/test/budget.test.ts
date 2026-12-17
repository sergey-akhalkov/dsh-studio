import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import type { PromptSection } from '@deepseek-ai/dsh-system-prompt'
import { renderPrompt } from '@deepseek-ai/dsh-system-prompt'
import { describe, expect, it } from 'vitest'
import { apply, DEFAULT_ON_PENDING_VARIABLE } from '../lib/index.js'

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
      name === 'goalContinuityStatus'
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
): string {
  const { ctx, prompt } = fakeContext(defaultOnPending, assumptionPolicy)
  apply(ctx)
  const section = prompt.sections[0] as PromptSection
  const provider = prompt.variables.get(DEFAULT_ON_PENDING_VARIABLE)
  return renderPrompt({
    sections: [
      {
        name: section.name,
        text: section.text as string,
        ...(section.interpolate === undefined ? {} : { interpolate: section.interpolate }),
      },
    ],
    contexts: [],
    variables: { [DEFAULT_ON_PENDING_VARIABLE]: provider?.(undefined) ?? 'disabled' },
    tools: [],
  } as never)
}

const POLICY_CONFIGS = [
  { name: 'operational', defaultOnPending: true, assumptionPolicy: 'operational' as const },
  { name: 'reversible', defaultOnPending: true, assumptionPolicy: 'reversible' as const },
  { name: 'disabled', defaultOnPending: false, assumptionPolicy: undefined },
] as const
const registered = POLICY_CONFIGS.map((config) => ({
  ...config,
  // The registered section text already includes the always-on footer.
  bytes: Buffer.byteLength(
    registeredSection(config.defaultOnPending, config.assumptionPolicy),
    'utf8',
  ),
}))
const sectionBytes = Math.max(...registered.map((entry) => entry.bytes))
const estimatedTokens = sectionBytes / 4

const BUDGET_TOKENS = 1725
const MINIMUM_BYTES = 3200
// The documented ceiling is the registered section, footer included.
const MAX_SECTION_BYTES = 6900

describe('always-on contract budget', () => {
  it('stays inside the 6,900-byte section budget for each actual policy rendering', () => {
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

  it('states the quiz rule for a user decision', () => {
    expect(contract).toContain('`ask_user_question`')
    expect(contract).toContain('(Recommended)')
    expect(contract).toContain('plus/minus per option')
    expect(contract).toContain('no marginal')
    expect(contract).toContain('state/take a sole viable operational option')
  })

  it('states laser focus in the existing delegation section', () => {
    const delegation = (
      contract.split('## Delegate only to parallelize')[1]?.split('## ')[0] ?? ''
    ).replace(/\s+/g, ' ')
    expect(delegation).toContain(
      'Laser focus. Pick what capacity allows. Finish the same set. Release if authorized.',
    )
    expect(delegation).toContain(
      'Use all spare capacity on other ready, authorized work until the set needs it.',
    )
    expect(delegation).toContain('One agent is the default.')
  })

  it('names no invocation the Harness does not provide', () => {
    expect(contract).not.toMatch(/`\/[a-z-]+/)
  })

  it('states the goal-round continuation policy in the existing section', () => {
    const section = contract.split('## Recover instead of repeating')[1] ?? ''
    expect(section).toContain('`job_output(wait: true)`')
    expect(section).toContain('three consecutive rounds')
    expect(section).toContain('user-only')
    expect(section).toContain('not a menu')
    expect(section).toContain('Runtime permission is no blocker')
    expect(section).toContain('evidence for every requirement')
    expect(section).toContain('max_goal_rounds')
    expect(section).toContain('independently reviewed')
    expect(section).toContain('continuation')
    expect(section).toContain('grants.json')
  })

  it('states the pending-question policy and forbids a continue question', () => {
    const section = (contract.split('## Recover instead of repeating')[1] ?? '').replace(
      /\s+/gu,
      ' ',
    )
    expect(section).toContain('`pending`')
    expect(section).toContain('Reversible defaults: `(Recommended)`')
    expect(section).toContain('restore granted resources after use')
    expect(section).toContain('host confirmation')
    expect(section).toContain('late answer supersedes')
    expect(section).toContain('multi-question ask: no confirmation')
    expect(section).toContain('independent work continues, dependent work waits')
    expect(section).toContain('`workspace` under either policy')
    expect(section).toContain('`granted` fixture only under `reversible`')
    expect(section).toContain(
      'scope, product, publication, credential, destructive, physical choice never defaults: `timeout: -1`',
    )
    expect(section).toContain(
      'Effective `defaultOnPending`/`assumptionPolicy`: {{goal_default_on_pending}}',
    )
    expect(section).toContain('Never ask whether to continue')
    expect(section).toContain(
      'decision questions never end the turn while independent work continues',
    )
  })

  it('states the configuration-over-constants rule', () => {
    const section = (contract.split('## Recover instead of repeating')[1] ?? '').replace(
      /\s+/g,
      ' ',
    )
    expect(section).toContain('Give an operational knob')
    expect(section).toContain('a documented configured default, not a constant')
    expect(section).toContain('leave unrelated behavior fixed')
  })

  it('states the user-only blocker, means, and scope rules', () => {
    const scope = contract.split('## Scope belongs to the user')[1]?.split('## Delegate')[0] ?? ''
    expect(scope).toContain('is a means')
    expect(scope).toContain('test-only activation')
    expect(scope).toContain('production behavior change')
    expect(scope).toContain('Scope decisions')
    expect(scope).toContain('lifecycle behavior, or acceptance scenario')
    expect(scope).toContain('Pick tests for agreed result')
    expect(contract).toContain('A named, scoped grant needs no new approval')
    expect(contract).toContain('a pending question cannot authorize publication')
    expect(contract).toContain("execute the reviewer's next action")
    expect(contract).toContain('Verify tools, commands, inputs first')
    expect(contract).toContain('tracked files or output')
    expect(contract).toContain('with an authorized route')
    expect(contract).toContain('escalate with cause and remedy')
    expect(contract).toContain('not a permission request')
    expect(contract).toContain('foreign or stale grant')
  })

  it('makes a multi-step task a goal and exempts single-turn requests', () => {
    const normalized = contract.replace(/\s+/gu, ' ')
    expect(normalized).toContain(
      'A multi-step task runs under a goal created before the first step',
    )
    expect(normalized).toContain('A `continue` checkpoint adopts one')
    expect(normalized).toContain('A `continue` checkpoint adopts one on an eligible root turn')
    expect(normalized).toContain(
      'A substantial turn adopts one only with configured tool-call minimum, two written path groups, and open todo',
    )
    expect(normalized).toContain('two written path groups')
    expect(normalized).toContain('a worker start alone is not enough')
    expect(normalized).toContain('Stopped, done, one-line, single-turn requests adopt nothing')
  })

  it('names the workflow as the review owner while the tools and records remain', () => {
    const claims = (contract.split('## Claims are evidence or they are nothing')[1] ?? '').replace(
      /\s+/g,
      ' ',
    )
    expect(claims).toContain('the workflow owns the review close')
    expect(claims).toContain('tools and records remain')
  })

  it('requires the run the user runs and a machine left as it was found', () => {
    const claims = (contract.split('## Claims are evidence or they are nothing')[1] ?? '').replace(
      /\s+/g,
      ' ',
    )
    // The reported failure: a fix announced from a log line, with the host it
    // started still holding the port the user's next run needs.
    expect(claims).toContain('Run what the user runs, observe it')
    expect(claims).toContain('leave nothing of yours running')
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
    expect(section).toContain('Execute the remedy before close; the workflow checks it')
    expect(section).toContain(
      'Every independent runnable non-lead lane starts its tagged worker before close',
    )
    expect(section).toContain('integrate in the main agent')
    expect(section).toContain('only a verified managed capacity deferral leaves a start pending')
    expect(contract).not.toContain('serialReason')
    expect(contract).not.toContain('speedup')
  })

  it('requires a route change for a bottleneck surviving a second checkpoint', () => {
    const section = (contract.split('## Recover instead of repeating')[1] ?? '').replace(
      /\s+/g,
      ' ',
    )
    expect(section).toContain('bottleneck surviving a second checkpoint needs a route change')
    expect(section).toContain('new owner, blocking lane, or user decision')
    expect(section).toContain('not a wait')
  })

  it('names independent lanes with owners and scopes and refreshes the plan', () => {
    const delegation = (
      contract.split('## Delegate only to parallelize')[1]?.split('## ')[0] ?? ''
    ).replace(/\s+/g, ' ')
    expect(delegation).toContain('One agent is the default')
    expect(delegation).toContain('Multi-file/multi-step tasks')
    expect(delegation).toContain('lanes, owners, scopes')
    expect(delegation).toContain('before first edit')
    expect(delegation).toContain('in the plan')
    expect(delegation).toContain(
      'each checkpoint refreshes the whole remaining plan and challenges earlier serial assumptions',
    )
    expect(delegation).toContain('one tagged worker per other independent lane')
    expect(delegation).toContain('little shared context, compact result')
    expect(delegation).toContain(
      'In Team mode, track delegated lane owners/progress on the task board.',
    )
    expect(delegation).toContain('verify in fresh context')
  })

  it('expresses serial work as a shared resource tail, never a single owner or prose reason', () => {
    const delegation = (
      contract.split('## Delegate only to parallelize')[1]?.split('## ')[0] ?? ''
    ).replace(/\s+/g, ' ')
    expect(delegation).toContain('at most one runnable lane')
    expect(delegation).toContain('`lane-tag: <change>#<n>`')
    expect(delegation).toContain('`checkpoint-lane: <checkpointId>/<laneId>`')
    expect(delegation).toContain(
      'manual in name/description; managed in authenticated assignment description/metadata, not DSH child name',
    )
    expect(delegation).toContain(
      'Final heading carries `serial` and `resource:` only if serialized',
    )
    expect(delegation).toContain('never an owner')
    expect(delegation).toContain('A `mode: write` lane')
    expect(delegation).toContain('default including a new file')
    expect(delegation).toContain('sibling Git worktree root')
    expect(delegation).toContain('`mode: read` may share lead root')
  })

  it('explains managed execution, reassessment, restrictions, and unmanaged fallback', () => {
    const delegation = (
      contract.split('## Delegate only to parallelize')[1]?.split('## ')[0] ?? ''
    ).replace(/\s+/g, ' ')
    expect(delegation).toContain(
      'Managed: Host auto-intake, whole-scope reassessment (milestones, quiet deadline)',
    )
    expect(delegation).toContain('early/late standalone lanes, worker reuse, review requests')
    expect(delegation).toContain('Use Host-confirmed assignments and verified waits')
    expect(delegation).toContain(
      'check coverage, split new independent work, resolve gaps, decide semantics',
    )
    expect(delegation).toContain('never repeat starts or ask owner to schedule')
    expect(delegation).toContain(
      'Lead-only mode keeps permitted assessment and required independent review',
    )
    expect(delegation).toContain(
      'full child ban blocks mandatory child review without self-approval',
    )
    expect(delegation).toContain(
      'Disabled/unsupported: note it, keep tagged delegation, explicit review',
    )
    expect(contract).not.toContain('## Managed execution')
    expect(contract).not.toContain('## Review dispatch')
  })

  it('exempts a one-line fix from the plan and worker rule', () => {
    expect(contract).toContain('one-line fix needs none')
    expect(contract).toContain('Do not edit in plan mode')
    expect(contract).toContain('Stopped, done, one-line, single-turn requests adopt nothing')
  })

  it('forbids heuristic authority and requires a fresh sibling worktree for code changes', () => {
    expect(contract).toContain(
      'Never use heuristics, keyword lists, substring matching, or guessed intent as authority',
    )
    expect(contract).toContain('under any condition')
    expect(contract).toContain('require explicit structured input or verified evidence')
    expect(contract).toContain(
      'Any code-changing task runs only in its own fresh sibling Git worktree',
    )
    expect(contract).toContain('switch into it before the first edit')
    expect(contract).toContain('never edit code in the main checkout')
  })

  it('checks in at the configured step interval with a bottleneck and its remedy', () => {
    const section = (contract.split('## Recover instead of repeating')[1] ?? '').replace(
      /\s+/g,
      ' ',
    )
    expect(section).toContain('At substantial pause/step interval, `work_checkpoint`')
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
    expect(claims).toContain('one selector-free `workflows(action: "start", all: true)` call')
    expect(claims).toContain('per calling session/workspace')
    expect(claims).toContain('not per unit')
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
      'Only the lead ticks verified tasks after exclusive working-copy handoff, in the handed-off sibling',
    )
    expect(claims).toContain('never batch ticks')
  })

  it('separates manual tag placement from managed authenticated assignment metadata', () => {
    const delegation = (
      contract.split('## Delegate only to parallelize')[1]?.split('## ')[0] ?? ''
    ).replace(/\s+/g, ' ')
    expect(delegation).toContain(
      'manual in name/description; managed in authenticated assignment description/metadata, not DSH child name',
    )
  })
})
