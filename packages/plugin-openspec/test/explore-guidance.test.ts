import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { loadExploreContextGuidance } from '../src/host/explore-guidance.ts'

describe('managed Explore guidance asset', () => {
  const guidance = loadExploreContextGuidance()

  it('uses independent lead and Codex drafts from the user task without lead research', () => {
    expect(guidance).toContain('Two independent drafts')
    expect(guidance).toContain('same task the user gave')
    expect(guidance).toContain('Do not send your gathered facts')
    expect(guidance).toContain(
      'research conclusions, preferred options, rankings, analysis, or draft',
    )
    expect(guidance).toContain(
      'First do your own repository investigation and form your own draft with no Codex answer in the conversation',
    )
    expect(guidance).toContain('do not start the Codex call until that draft exists')
    expect(guidance).toContain('While Codex works, keep checking your own evidence independently')
    expect(guidance).toContain('Merge the drafts')
    expect(guidance).toContain('After both independent drafts exist')
    expect(guidance).toContain('Pure fact lookups and minor clarifications')
    expect(guidance).toContain(
      'For a substantive follow-up, first revisit your own draft independently with no new Codex answer in the conversation',
    )
    expect(guidance).toContain('Compare only after both revised drafts exist')
    expect(guidance).toContain('Never continue through `send_message`')
    expect(guidance).toContain(
      'Do not reference, quote, or summarize your earlier proposal, adopted ideas, or draft',
    )
    expect(guidance).not.toContain('facts-only pack')
    expect(guidance).not.toContain('Facts`, `Constraints`, and `Open questions')
  })

  it('keeps attribution, read-only boundaries, suspension, and reporting controls', () => {
    expect(guidance).toContain('complete usable Codex draft verbatim')
    expect(guidance).toContain('never attribute your merged synthesis or report to Codex')
    expect(guidance).toContain('read-only boundary forbidding implementation')
    expect(guidance).toContain('grants no implementation or review approval')
    expect(guidance).toContain('`stop explore collaboration`')
    expect(guidance).toContain('`stop change delegation`')
    expect(guidance).toContain('`normal mode`')
    expect(guidance).toContain('answer-me-with-html')
    expect(guidance).toContain('stop answer pages')
    expect(guidance).toContain('A later substantive reply is not itself a page request')
    expect(guidance).toContain(
      'do not rewrite the report, present a report card, or link a report on that reply',
    )
    expect(guidance).toContain(
      'Re-check the conversation for an earlier `stop answer pages` before planning any report write',
    )
    expect(guidance).toContain(
      'create a session-scoped marker at `<workspace>/.tmp/answers/.controls/<DSH_SESSION_ID>.pages-suspended`',
    )
    expect(guidance).toContain('require the session id to contain no path separators or `..`')
    expect(guidance).toContain('read `DSH_SESSION_ID` and check that marker')
    expect(guidance).toContain(
      'automatic pages stay suspended even when earlier chat turns are no longer in your context',
    )
    expect(guidance).toContain('leaves the marker in place')
    expect(guidance).toContain(
      'Do not remove the marker after that reply; a new session has a different id',
    )
    expect(guidance).toContain('Do not start implementation during Explore')
    expect(guidance).toContain(
      'If Codex is unavailable, fails, times out, or returns no usable answer',
    )
    expect(guidance).toContain(
      'In your visible reply, explicitly identify which categories were redacted before the call',
    )
    expect(guidance).toContain(
      'saying only that a value is unchanged or not discussed is not enough',
    )
  })

  it('contains the optional report, prototype, confinement, verification, and reuse rules', () => {
    expect(guidance).toContain('compatible `answer-me-with-html` policy')
    expect(guidance).toContain('offline, workspace-confined, bounded-prototype policy')
    expect(guidance).toContain("After inspecting the project's existing components and tokens")
    expect(guidance).toContain('at most one clearly labelled illustrative prototype')
    expect(guidance).toContain('scoped animated transitions')
    expect(guidance).toContain('checking paths against escaping symlinks')
    expect(guidance).toContain('`<workspace>/.tmp/answers/<slug>.md`')
    expect(guidance).toContain('`<workspace>/.tmp/answers/.am`')
    expect(guidance).toContain('update checks disabled')
    expect(guidance).toContain('AM_NO_UPDATE_CHECK=1')
    expect(guidance).toContain('Node.js 20 or newer')
    expect(guidance).toContain('draft passed by path')
    expect(guidance).toContain('hidden `#am-source` element')
    expect(guidance).toContain('prototype scratch file, screenshot, verification script')
    expect(guidance).toContain('never write them to OS temp directories')
    expect(guidance).toContain('point their temp and profile directories under')
    expect(guidance).toContain('`--no-open`')
    expect(guidance).toContain(
      'Prototype-authored scripts, event handlers, external resources, network requests, persistence, and real actions are forbidden',
    )
    expect(guidance).toContain('Do not start implementation during Explore')
    expect(guidance).toContain(
      'check opening, readability, visual fidelity, clipping, overlap, every demonstrated state, and the return path',
    )
    expect(guidance).toContain('prefer a verified static storyboard')
    expect(guidance).toContain('Rendering success alone is not visual acceptance')
    expect(guidance).toContain('Update the same draft and report paths')
    expect(guidance).toContain('distinct slugs for separate investigations')
    expect(guidance).toContain(
      'Stage replacement output so a failed render preserves the earlier report',
    )
    expect(guidance).toContain('Never present an old report as the current result')
    expect(guidance).toContain(
      'An unrequested refinement never authorizes a report rewrite while automatic pages are suspended',
    )
  })

  it('requires huashu-design prototyping from computer-use captures of the current interface', () => {
    expect(guidance).toContain('Fresh main first')
    expect(guidance).toContain('fetch the latest `main` from `origin`')
    expect(guidance).toContain('prototyping is required, not optional')
    expect(guidance).toContain(
      'Load and follow the `huashu-design` skill and its DSH interface contract',
    )
    expect(guidance).toContain('use the `computer-use` skill to capture the current interface')
    expect(guidance).toContain(
      'take screenshots of the real application or screen the change touches',
    )
    expect(guidance).toContain(
      'First describe one user journey with entry, actors, handoffs, waits and recovery',
    )
    expect(guidance).toContain('at least three complete clickable journey variants')
    expect(guidance).toContain('from the same user story and demonstration data')
    expect(guidance).toContain('differ in journey structure, not only colour or decoration')
    expect(guidance).toContain('never below three')
    expect(guidance).not.toContain('typically three visual directions')
    expect(guidance).not.toContain('Make several distinct prototype versions')
    expect(guidance).toContain("Don't Make Me Think")
    expect(guidance).toContain('product-consistent pixel-perfect UI')
    expect(guidance).toContain('Capture hands off to Propose')
    expect(guidance).toContain('load `openspec-propose`')
    expect(guidance).toContain('references/create-change.md')
    expect(guidance).toContain('not terminal')
    expect(guidance).toContain('before independent spec-review PASS and user handoff')
    expect(guidance).toContain('Cached upstream skill files stay untouched')
    expect(guidance).toContain(
      'Pixel perfect means product consistency, not a fixed matrix of window sizes and themes',
    )
    expect(guidance).toContain(
      'Repair a visible UI defect or avoidable friction before offering that variant for approval',
    )
    expect(guidance).toContain(
      'Let the user choose one complete variant before handoff or implementation',
    )
    expect(guidance).toContain('reproduce the captured original closely')
    expect(guidance).toContain(
      'looks like the real application with the proposed change already applied',
    )
    expect(guidance).toContain('separate scratch files under `<workspace>/.tmp/answers/`')
    expect(guidance).toContain(
      'For internal architecture or refactoring with no meaningful visible behaviour',
    )
    expect(guidance).toContain('at most one clearly labelled illustrative prototype')
    expect(guidance).toContain(
      'Keep scratch prototypes and screenshots under `<workspace>/.tmp/answers/`',
    )
  })

  it('requires feasibility verification before options and prototypes', () => {
    expect(guidance).toContain(
      'verify each candidate option and prototype mechanism against the actual source and contracts of the pinned/installed target version and the allowed repositories',
    )
    expect(guidance).toContain(
      'missing capability, assumed or future API, unavailable source, unresolved critical assumption or unapproved change to another repository or project',
    )
    expect(guidance).toContain('is not a selectable variant; record the unsatisfied prerequisite')
    expect(guidance).not.toContain('is a blocker, not a variant')
    expect(guidance).toContain('Only options implementable within those boundaries are selectable')
    expect(guidance).toContain(
      'When collaboration is suspended or Codex is unavailable, the lead-only draft keeps the same evidence threshold and discloses the limitation',
    )
    expect(guidance).toContain(
      'When collaboration is active and Codex is available, its assignment includes independent verification of essential mechanisms against the target source/contracts and allowed repositories.',
    )
    expect(guidance).toContain(
      'Resolve material feasibility disagreements before offering options.',
    )
    expect(guidance).toContain('Prototypes show only verified mechanisms')
    expect(guidance).toContain(
      'an illustrative label never excuses an impossible or out-of-scope flow',
    )
    expect(guidance).toContain(
      'still vary the journey/interaction structure within that mechanism rather than inventing infeasible mechanisms',
    )
    expect(guidance).toContain(
      'Approval of a prototype does not authorize another repository or product',
    )
    expect(guidance).toContain('Explore never implements')
  })

  it('hands an approved prototype to Propose/Update without writing OpenSpec artifacts', () => {
    expect(guidance).toContain('Approved design handoff')
    expect(guidance).toContain(
      'report the selected prototype path, approved states/flows and user decision for Propose/Update',
    )
    expect(guidance).toContain('selected journey path')
    expect(guidance).toContain('variants shown')
    expect(guidance).toContain('at least three complete variants')
    expect(guidance).toContain('tracked change reference')
    expect(guidance).toContain('keep scratch files under `<workspace>/.tmp/answers/`')
    expect(guidance).toContain('write no OpenSpec artifacts or project files')
    expect(guidance).toContain(
      'The one-embedded-prototype report limit does not reduce the three required standalone interactive prototypes',
    )
  })

  it('prescribes native answer-me-with-html design documents and honest change semantics', () => {
    expect(guidance).toContain('**Native HTML design document.**')
    expect(guidance).toContain('template: explorer')
    expect(guidance).toContain('nested C4-like levels')
    expect(guidance).toContain('Use `flow` with `group` boundaries and a matching `steps` block')
    expect(guidance).toContain('C4 here is a convention')
    expect(guidance).toContain('does not type Person, Container or Component')
    expect(guidance).toContain('does not validate cross-level consistency')
    expect(guidance).toContain('Do not invent a UI prototype for an internal architecture change')
    expect(guidance).toContain('**Native change semantics.**')
    expect(guidance).toContain('green `+` for new, blue `~` for changed and red `-` for removed')
    expect(guidance).toContain('unchanged or reused elements neutral')
    expect(guidance).toContain('A relationship change is the old `-` red plus the new `+` green')
    expect(guidance).toContain('`~` on a relationship is rejected')
    expect(guidance).toContain('`class` and `sequence` have no change markers')
    expect(guidance).toContain('`*` is static emphasis, not a change marker')
    expect(guidance).toContain('shared `--warn` token also makes warnings blue')
    expect(guidance).toContain('do not treat a blue warning as a change marker')
    expect(guidance).toContain('do not rely on color alone for severity')
    expect(guidance).toContain('**Design diff theme.**')
    expect(guidance).toContain('`theme: design-diff`')
    expect(guidance).toContain('`<workspace>/.tmp/answers/.am/themes/design-diff.json`')
    expect(guidance).toContain('do not claim the approved palette')
    expect(guidance).toContain('state the palette limitation in the reply')
    expect(guidance).toContain('preserving the chat answer and the report if it is otherwise valid')
  })

  it('appends the shipped Design diff theme asset path to delivered guidance', () => {
    const themePath = fileURLToPath(new URL('../assets/themes/design-diff.json', import.meta.url))
    expect(existsSync(themePath)).toBe(true)
    expect(guidance).toContain(`Design diff theme asset: \`${themePath}\``)
  })
})
