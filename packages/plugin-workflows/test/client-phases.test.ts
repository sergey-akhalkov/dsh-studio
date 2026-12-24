import { describe, expect, it } from 'vitest'
import { EN } from '../src/client/locale.ts'
import { call, elements, loadClientModules, text } from './client-harness.ts'

/**
 * The Step preparation surface renders only host-journaled pairs: a measured
 * duration, a measured zero, an unpaired mark as "Not measured", an interrupted
 * step, and a legacy step without marks. Reading it performs no request here and
 * starts nothing.
 */

const ui = loadClientModules(['overview.tsx'])

/** The shipped copy, not the test's key-echoing translator. */
const english = (key: string): string => EN[key] ?? key

function phaseRows(node: unknown): Array<Record<string, unknown>> {
  return elements(node)
    .filter((element) => element.type === 'tr' && element.props['data-phase'] !== undefined)
    .map((element) => element.props)
}

describe('step preparation surface', () => {
  it('distinguishes a measured duration, a measured zero, and an unpaired mark', () => {
    const rendered = call(ui, 'StepPreparation', {
      t: english,
      steps: [
        {
          turn: 4,
          step: 2,
          at: 1_700_000_000_000,
          interrupted: false,
          phases: [
            { phase: 'queue-wait', start: 100, end: 100 },
            { phase: 'recorder', start: 100, end: 420 },
            { phase: 'intent', start: 421 },
            { phase: 'prompt-assembly', start: 422, end: 450 },
            { phase: 'tool-permission', start: 451 },
          ],
        },
      ],
    })
    const rows = phaseRows(rendered)
    expect(rows.map((row) => row['data-phase'])).toEqual(
      expect.arrayContaining([
        'queue-wait',
        'recorder',
        'intent',
        'prompt-assembly',
        'tool-permission',
      ]),
    )
    const byPhase = new Map(rows.map((row) => [String(row['data-phase']), row['data-unmeasured']]))
    expect(
      ['queue-wait', 'recorder', 'intent', 'prompt-assembly', 'tool-permission'].map((phase) =>
        byPhase.get(phase),
      ),
    ).toEqual(['false', 'false', 'true', 'false', 'true'])
    // Absent mandatory phases are rendered as unmeasured as well.
    expect(
      rows.find((row) => row['data-phase'] === 'history-verification')?.['data-unmeasured'],
    ).toBe('true')
    const body = text(rendered)
    expect(body).toContain('0 ms')
    expect(body).toContain('320 ms')
    expect(body).toContain('28 ms')
    expect(body).toContain('Not measured')
    expect(body).toContain(EN['phases.heading'] ?? '')
    const tags = elements(rendered)
      .filter((element) => element.type === 'tag')
      .map((element) => text(element))
    expect(tags).toContain(EN['phases.measured'] ?? '')
    // Each row documents its own boundary, including the delegation sides.
    expect(body).toContain(EN['phases.boundary.queue-wait'] ?? '')
    const boundary = ui.phaseBoundary as (phase: string, t: (key: string) => string) => string
    expect(boundary('listener:agent/pre-step:before', english)).toContain('agent/pre-step')
    expect(boundary('listener:agent/pre-step:workflows:before', english)).toContain('workflows')
    expect(boundary('tools-resolve', english)).toContain('tools.resolve()')
    expect(boundary('unrecorded-phase', english)).toBe(EN['phases.boundary.unknown'])
  })

  it('marks an interrupted step and a legacy step instead of inventing durations', () => {
    const interrupted = call(ui, 'StepPreparation', {
      t: english,
      steps: [
        { turn: 1, step: 1, at: 10, interrupted: true, phases: [{ phase: 'recorder', start: 1 }] },
      ],
    })
    const body = text(interrupted)
    expect(body).toContain(EN['phases.interrupted'] ?? '')
    expect(body).toContain('Not measured')
    expect(
      elements(interrupted)
        .filter((element) => element.type === 'tag')
        .map((element) => text(element)),
    ).toContain(EN['phases.interrupted'] ?? '')
    const legacy = call(ui, 'StepPreparation', {
      t: english,
      steps: [{ turn: 1, step: 2, at: 20, interrupted: false, phases: [] }],
    })
    expect(text(legacy)).toContain(EN['phases.legacy'] ?? '')
    expect(text(legacy)).toContain('Not measured')
    const legacyTags = elements(legacy)
      .filter((element) => element.type === 'tag')
      .map((element) => text(element))
    expect(legacyTags).toContain(EN['phases.notMeasured'] ?? '')
    expect(legacyTags).not.toContain(EN['phases.measured'] ?? '')
    expect(phaseRows(legacy).length).toBeGreaterThan(0)
    // A journal with no phase record is the legacy sample of the whole surface.
    const empty = call(ui, 'StepPreparation', { t: english, steps: [] })
    expect(text(empty)).toContain(EN['phases.empty'] ?? '')
  })

  it('reads pairs without mutating them and keeps the section read-only', () => {
    const phases = Object.freeze([Object.freeze({ phase: 'queue-wait', start: 5, end: 9 })])
    const steps = Object.freeze([
      Object.freeze({ turn: 2, step: 1, at: 40, interrupted: false, phases }),
    ])
    const rendered = call(ui, 'StepPreparation', { t: english, steps })
    expect(text(rendered)).toContain('4 ms')
    expect(phaseRows(rendered).some((row) => row['data-phase'] === 'queue-wait')).toBe(true)
    // The surface offers no control: a read-only section of the existing view.
    const interactive = elements(rendered).filter(
      (element) =>
        element.type === 'button' ||
        element.type === 'input' ||
        element.type === 'form' ||
        element.type === 'segmented',
    )
    expect(interactive).toEqual([])
  })
})
