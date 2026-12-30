import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const packageDir = fileURLToPath(new URL('..', import.meta.url))
const skill = readFileSync(join(packageDir, 'assets', 'refactoring', 'SKILL.md'), 'utf8')
const templates = readFileSync(join(packageDir, 'assets', 'refactoring', 'templates.md'), 'utf8')
/** Prose is wrapped for readability; phrases are matched with whitespace collapsed. */
const prose = skill.split(/\s+/).filter(Boolean).join(' ')

describe('refactoring skill content', () => {
  it('names the nine ROI factors, their anchors, and the formula', () => {
    for (const factor of ['H', 'C', 'D', 'A', 'M', 'B', 'E', 'R', 'F']) {
      expect(skill, factor).toMatch(new RegExp(`^\\| ${factor} \\| `, 'mu'))
    }
    expect(skill).toContain('value = (H + 1) * (C + D + A + M) * (B + 1)')
    expect(skill).toContain('cost  = (E + 1) * (R + F + 1)')
    expect(skill).toContain('ROI   = value / cost')
    expect(skill).toContain('hotspot')
    expect(skill).toContain('change coupling')
  })

  it('names both user gates and the no-edit-before-approval rule', () => {
    expect(skill).toContain('## User gate 1: path approval')
    expect(skill).toContain('## User gate 2: safety-net approval')
    expect(prose).toContain(
      'Do not edit production code and do not create the refactor change until',
    )
    expect(prose).toContain('do not edit production code until the user approves the net')
  })

  it('names the four safety-net proofs and the weak-net refusal', () => {
    expect(skill).toContain('1. Green baseline')
    expect(skill).toContain('2. Behavior oracles')
    expect(skill).toContain('3. Mutation proof')
    expect(skill).toContain('4. Performance or data baseline')
    expect(skill).toContain('A weak net is refused')
  })

  it('states the behavior-change stop rule and the test-removal rule', () => {
    expect(skill).toContain('## Behavior-change stop rule')
    expect(prose).toContain('separate red-test-first change')
    expect(prose).toContain('never improvises a behavior change')
    expect(prose).toContain('Never delete a test that encodes live behavior')
    expect(prose).toContain('proven-dead code')
  })

  it('treats a red baseline as a stop rather than a blocker', () => {
    expect(prose).toContain('Red CI or a red suite stops the refactor')
    expect(prose).not.toContain('Red CI or a red suite is a blocker')
  })

  it('requires the highest-ROI path and excludes the previous area without a hard override', () => {
    expect(prose).toContain('Select the highest-ROI eligible candidate')
    expect(prose).toContain("exclude the previous cycle's area unless a hard override applies")
    expect(prose).toContain('rotate the path class and the area')
    // The spec scenario has no second exception: no anti-repetition bypass for a failed refactor.
    expect(prose).not.toContain('failed verification')
  })

  it('uses review history as D and A evidence and records the evidence gap', () => {
    expect(prose).toContain(
      'A fresh reproduction that reopens a P0 class in one area is evidence for D',
    )
    expect(prose).toContain('the structural decision it exposes is evidence for A')
    expect(prose).toContain('Fresh reproductions across rounds support D')
    expect(prose).toContain('A count of findings or rounds does not by itself set a factor value')
    expect(prose).toContain('record the evidence gap in `audit.md`')
    expect(prose).toContain('exclude the unsupported rounds from the count')
    expect(prose).toContain('continue with the other sources')
  })

  it('makes a third qualifying review round a hard override ahead of score and repeat exclusion', () => {
    expect(prose).toContain(
      'fresh reproductions reopening the same P0 class in the same area in three or more distinct review rounds',
    )
    expect(prose).toContain("even when it repeats the previous cycle's area")
    expect(prose).toContain('presented ahead of higher-scoring candidates')
    expect(prose).toContain(
      'Count a round once, only when its finding carries a fresh reproduction that traces the failure to the same structural decision',
    )
  })

  it('defers to a host non-convergence threshold of four rounds', () => {
    expect(prose).toContain(
      "the host project's non-convergence policy sets the threshold when it defines one",
    )
    expect(prose).toContain('otherwise the threshold is three distinct rounds')
    expect(prose).toContain(
      'when the host policy requires four qualifying rounds, three leave ordinary selection in effect and a fourth distinct qualifying round triggers the override',
    )
  })

  it('counts duplicate reports, multiple findings, and independent causes once per round', () => {
    expect(prose).toContain('A repeated report adds no round')
    expect(prose).toContain('several findings in one round count once')
    expect(prose).toContain(
      'Two qualifying rounds under the default threshold leave ordinary selection in effect',
    )
    expect(prose).toContain(
      'Rounds whose reproductions trace to independent causes do not accumulate even under one label',
    )
    expect(prose).toContain('Incomplete review records do not qualify either')
  })

  it('evaluates review evidence per area and per P0 class', () => {
    expect(prose).toContain('Evaluate each area and each P0 class separately')
    expect(prose).toContain(
      'findings that reach the threshold only by combining classes or areas do not qualify',
    )
  })

  it('links the review-round evidence into audit A and its design record', () => {
    expect(prose).toContain('`audit.md` cites the source findings')
    expect(prose).toContain(
      'records the area, the P0 class, each qualifying round identifier, its finding reference, and what its fresh reproduction demonstrates',
    )
    expect(prose).toContain(
      'records the effective threshold, its source (the default or the cited host policy), and the reason for selection before the path is presented for approval',
    )
  })

  it('removes the recurring class decision in refactor B', () => {
    expect(prose).toContain(
      'links the recurring P0 class and the decision the current structure permits to the approved structural target',
    )
    expect(prose).toContain(
      'remove that decision through one invariant, a state model, or a structured input',
    )
    expect(prose).toContain(
      'A guard that handles the latest reproduction while leaving the same invalid decision possible is rejected and revised',
    )
    expect(prose).toContain('The verification contract names the class reproduction')
  })

  it('requires the class-removal ratchet on both structures and records a missing proof', () => {
    expect(prose).toContain(
      'the same automated ratchet and class reproduction fail on the old structure for the original P0 class and pass on the target',
    )
    expect(prose).toContain('the behavior oracles pass on both structures')
    expect(prose).toContain(
      'When either ratchet result is missing, the ratchet passes on the old structure, fails there for an unrelated reason, or fails on the target, the refactor records the missing proof and stays open',
    )
  })

  it('requires a ratchet and its baseline', () => {
    expect(prose).toContain('At least one automated ratchet guards the target architecture')
    expect(skill).toContain('## Ratchet baseline')
    expect(prose).toContain('fail only on new violations')
    expect(prose).toContain('Never widen the baseline')
  })

  it('makes the refactor change spec-less when nothing enforceable changes', () => {
    expect(skill).toContain('## Spec-less refactor change')
    expect(skill).toContain('`skip_specs: true`')
    expect(skill).toContain('Never invent a requirement, or a delta, to satisfy validation')
  })

  it('keeps the audit artifacts review-safe', () => {
    expect(skill).toContain('## Audit change A')
    expect(skill).toContain('`findings/P-*.md`')
    expect(skill).toContain('The whole-spec review reads these')
    expect(skill).toContain('`audit.md` and `brief.md` hold the raw')
    expect(skill).toContain('evidence and are linked, not required for the verdict')
  })

  it('stops instead of inventing prerequisites or a toolchain', () => {
    expect(skill).toContain('## Prerequisites')
    expect(skill).toContain('report the')
    expect(skill).toContain('do not fabricate a change')
    expect(skill).toContain('do not add a fake delta')
    expect(skill).toContain('Do not require CodeGraph')
    expect(skill).toContain("do not install a new tool without the user's approval")
    expect(skill).toContain('Never assume dsh-studio paths')
    expect(skill).toContain('production data or a live Harness profile')
  })

  it('keeps optional refactoring tools non-mandatory', () => {
    expect(skill).toContain('## Optional tool adapters')
    expect(skill).toContain('Do not require CodeGraph')
    expect(skill).toContain('record the gap')
  })

  it('has a named section for every requirement of the delta spec', () => {
    for (const section of [
      'When to use it',
      'Prerequisites',
      'Cycle at a glance',
      'Audit sources and baseline',
      'ROI register and the nine factors',
      'Selection rules',
      'User gate 1: path approval',
      'Audit change A',
      'Refactor change B',
      'Spec-less refactor change',
      'Safety net: four proofs',
      'User gate 2: safety-net approval',
      'Green steps',
      'Behavior-change stop rule',
      'Deduplication rule',
      'Migration patterns',
      'Verification and the ratchet',
      'Ratchet baseline',
      'Close and continuity',
      'Portability and safety',
      'Optional tool adapters',
    ]) {
      expect(skill, section).toContain(`## ${section}`)
    }
  })
})

describe('refactoring templates', () => {
  /** One template's fenced body, so a field is asserted where it belongs, not anywhere in the file. */
  function templateBlock(heading: string): string {
    const start = templates.indexOf(heading)
    expect(start, heading).toBeGreaterThan(-1)
    const fence = templates.indexOf('```markdown', start)
    expect(fence, heading).toBeGreaterThan(-1)
    const end = templates.indexOf('\n```', fence + '```markdown'.length)
    expect(end, heading).toBeGreaterThan(-1)
    return templates.slice(fence + '```markdown'.length, end)
  }

  it('ships the audit A, path record, refactor B, record, and close templates', () => {
    for (const heading of [
      '## A: proposal.md',
      '## A: design.md',
      '## A: tasks.md',
      '## A: path finding record (`findings/P-<n>.md`)',
      '## A: audit.md',
      '## A: brief.md',
      '## B: proposal.md',
      '## B: design.md',
      '## B: tasks.md',
      '## B: safety-net record',
      '## B: step record',
      '## B: verification and ratchet record',
      '## Close record',
    ]) {
      expect(templates, heading).toContain(heading)
    }
  })

  it('carries the register, the formula, and the selection fields', () => {
    for (const field of [
      'ROI register',
      'Formula:',
      'Hard overrides',
      'Rejected candidates',
      'Previous cycle area',
      'WIP state',
      'path class',
      'Approval decision',
    ]) {
      expect(templates, field).toContain(field)
    }
  })

  it('records raw review history in the audit template', () => {
    const block = templateBlock('## A: audit.md')
    for (const field of [
      'Review history',
      'Round identifier',
      'P0 class',
      'Finding reference',
      'Fresh reproduction',
      'Structural decision',
      'Effective threshold',
      'Threshold source',
      'Evidence gaps',
    ]) {
      expect(block, field).toContain(field)
    }
  })

  it('carries the review signal and class removal in the path record template', () => {
    const block = templateBlock('## A: path finding record')
    for (const field of [
      'Review signal',
      'P0 class',
      'Qualifying rounds',
      'round identifier — finding reference',
      'what its fresh reproduction demonstrates',
      'Class removal',
      'Decision the current structure permits',
      'Proposed structural target',
    ]) {
      expect(block, field).toContain(field)
    }
    expect(block).toContain('- Area:')
  })

  it('records the effective review-round threshold before path approval in A design', () => {
    const block = templateBlock('## A: design.md')
    for (const field of [
      'Review-round override',
      'Effective threshold',
      'Threshold source',
      'Round evidence',
      'Selection decision',
    ]) {
      expect(block, field).toContain(field)
    }
    expect(block.indexOf('Review-round override')).toBeLessThan(block.indexOf('Approval decision'))
  })

  it('carries the class removal and class reproduction into B design', () => {
    const block = templateBlock('## B: design.md')
    for (const field of [
      'Class removal',
      'Recurring P0 class',
      'Decision the current structure permits',
      'Removed by',
      'single invariant, state model, or structured input',
      'Guard refused',
      'Class reproduction',
    ]) {
      expect(block, field).toContain(field)
    }
  })

  it('records the class-removal proof on both structures and a missing proof', () => {
    const block = templateBlock('## B: verification and ratchet record')
    for (const field of [
      'Class-removal proof',
      'Old structure',
      'Target',
      'Behavior oracles on both structures',
      'Missing proof',
    ]) {
      expect(block, field).toContain(field)
    }
    // Each row names the outcome for the original class, so a swapped row is caught.
    const lines = block.split('\n')
    const old = lines.find((line) => line.startsWith('| Old structure'))
    const target = lines.find((line) => line.startsWith('| Target'))
    expect(old).toContain('fails')
    expect(old).not.toContain('passes')
    expect(target).toContain('passes')
    expect(target).not.toContain('fails')
  })

  it('ships the refactor B task plan with every phase', () => {
    const start = templates.indexOf('## B: tasks.md')
    expect(start).toBeGreaterThan(-1)
    const block = templates.slice(start)
    for (const phase of [
      '## 1. Safety net',
      '## 2. Gate 2 and the steps',
      '## 3. Deduplication and deletion',
      '## 4. Ratchet and verification',
      '## 5. Close',
    ]) {
      expect(block, phase).toContain(phase)
    }
    for (const rule of ['user gate 2 approval', 'narrow suite, full suite, commit', 'ratchet']) {
      expect(block, rule).toContain(rule)
    }
  })

  it('carries every safety-net field', () => {
    for (const field of [
      'Green baseline',
      'Behavior oracles',
      'Mutation proof',
      'Performance or data baseline',
      'Known flakes',
      'Budget',
      'Gate 2 decision',
      'Missing proof when refused',
    ]) {
      expect(templates, field).toContain(field)
    }
  })

  it('carries the verification, ratchet, knowledge, and close fields', () => {
    for (const field of [
      'Public contract diff empty',
      'Performance within budget',
      'Full suite green',
      'Target metric improved',
      'Ratchet landed',
      'Baseline frozen',
      'Hindsight digest',
      'State snapshot updated',
      'Next input',
    ]) {
      expect(templates, field).toContain(field)
    }
  })

  it('ships proposals with the OpenSpec Why and What Changes headings', () => {
    for (const heading of ['## A: proposal.md', '## B: proposal.md']) {
      const start = templates.indexOf(heading)
      const fence = templates.indexOf('```markdown', start)
      const end = templates.indexOf('\n```', fence + '```markdown'.length)
      const block = templates.slice(fence + '```markdown'.length, end)
      expect(block, heading).toMatch(/^## Why$/mu)
      expect(block, heading).toMatch(/^## What Changes$/mu)
    }
  })
})
