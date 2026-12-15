import { describe, expect, it } from 'vitest'
import {
  announcedCount,
  decisionDraft,
  decisionGroup,
  defaultSelection,
  environmentRows,
  exploreLabel,
  explorePrompt,
  groupedRows,
  isSelectable,
  refreshCommand,
  refreshStep,
  selectAll,
  shortCommit,
  tableRows,
  toggleSelection,
} from '../../src/client/plan.ts'
import type { WireRow } from '../../src/client/wire.ts'

const COMMIT_A = 'a'.repeat(40)
const COMMIT_B = 'b'.repeat(40)

function wire(overrides: Partial<WireRow> & Pick<WireRow, 'id' | 'shape' | 'state'>): WireRow {
  return {
    name: overrides.id,
    usedBy: overrides.id,
    sourceLabel: `scope/${overrides.id}`,
    group: 'bundled',
    current: '1.0.0',
    target: '1.1.0',
    latest: '1.1.0',
    latestPrerelease: false,
    detail: 'detail',
    releaseAvailable: true,
    releaseUrl: null,
    presence: null,
    range: null,
    owner: { document: 'docs/example.md' },
    update: { class: 'edit', command: 'Edit docs/example.md to {target}', followUp: [] },
    risk: 'risk',
    ...overrides,
  } as WireRow
}

const RELEASE = wire({
  id: 'release',
  name: 'Library',
  usedBy: 'Hindsight',
  shape: 'release',
  state: 'update',
  current: '1.0.0',
  target: '1.1.0',
})
const COMMIT = wire({
  id: 'commit',
  name: 'Design bundle',
  usedBy: 'Design',
  shape: 'commit',
  state: 'update',
  current: COMMIT_A,
  target: COMMIT_B,
  latest: 'v2.0.0',
  update: { class: 'edit', command: 'Edit dsh.json to {target}', followUp: [] },
})
const MACHINE = wire({
  id: 'pnpm',
  name: 'pnpm',
  usedBy: 'Workspace',
  shape: 'release',
  state: 'update',
  current: '11.28.5',
  target: '11.29.0',
  latest: '11.29.0',
  update: { class: 'machine', command: 'npm install --global pnpm@{target}', followUp: [] },
})
const RANGE = wire({
  id: 'node',
  name: 'Node.js',
  usedBy: 'App',
  shape: 'range',
  state: 'current',
  group: 'engine',
  current: '24.18.0',
  target: null,
  latest: '25.0.0',
  range: '>=24.18.0 <25',
})
const PRESENCE = wire({
  id: 'uv',
  name: 'uv',
  usedBy: 'Hindsight',
  shape: 'presence',
  state: 'installed',
  group: 'runtime',
  current: null,
  target: null,
  latest: null,
})

describe('selection eligibility', () => {
  const rows = [
    RELEASE,
    COMMIT,
    MACHINE,
    wire({ id: 'current', shape: 'release', state: 'current', target: null }),
    wire({ id: 'decision', shape: 'release', state: 'decision', target: null, latest: '2.0.0' }),
    wire({ id: 'unknown', shape: 'release', state: 'could-not-check', target: null }),
    wire({ id: 'unpinned', shape: 'release', state: 'unpinned', current: null, target: null }),
    RANGE,
    wire({ id: 'missing', shape: 'presence', state: 'not-installed', current: null, target: null }),
  ]

  it('selects only release, commit, and fork updates by default', () => {
    expect([...defaultSelection(rows)].sort()).toEqual(['commit', 'pnpm', 'release'])
  })

  it('makes select-all identical to the default', () => {
    expect([...selectAll(rows)].sort()).toEqual([...defaultSelection(rows)].sort())
  })

  it('refuses a hand selection of a current, decision, unknown, unpinned, range, or presence row', () => {
    for (const row of rows.filter((candidate) => !isSelectable(candidate))) {
      const selection = toggleSelection(rows, new Set(), row.id, true)
      expect(selection.size, row.id).toBe(0)
    }
  })

  it('announces exactly the selection size and labels the primary action', () => {
    const selection = defaultSelection(rows)
    expect(announcedCount(selection)).toBe(3)
    expect(exploreLabel(announcedCount(selection))).toBe('Explore 3 updates')
    expect(exploreLabel(1)).toBe('Explore 1 update')
    expect(exploreLabel(0)).toBe('Explore updates')
  })
})

describe('table and Environment split', () => {
  it('keeps only versioned rows in the table and the rest in the Environment', () => {
    expect(tableRows([RELEASE, RANGE, COMMIT, PRESENCE]).map((row) => row.id)).toEqual([
      'release',
      'commit',
    ])
    expect(environmentRows([RELEASE, RANGE, COMMIT, PRESENCE]).map((row) => row.id)).toEqual([
      'node',
      'uv',
    ])
  })

  it('groups table rows by decision in the fixed order and skips an empty group', () => {
    const grouped = groupedRows([
      RELEASE,
      wire({ id: 'current', shape: 'release', state: 'current', target: null }),
      wire({ id: 'decision', shape: 'release', state: 'decision', target: null, latest: '2.0.0' }),
      wire({ id: 'unknown', shape: 'release', state: 'could-not-check', target: null }),
    ])
    expect(grouped.map((entry) => entry.group)).toEqual([
      'updates',
      'current',
      'attention',
      'unchecked',
    ])
    expect(grouped.map((entry) => entry.rows.length)).toEqual([1, 1, 1, 1])
    expect(groupedRows([RELEASE]).map((entry) => entry.group)).toEqual(['updates'])
  })

  it('maps every state to exactly one decision group', () => {
    expect(decisionGroup(RELEASE)).toBe('updates')
    expect(decisionGroup(PRESENCE)).toBe('current')
    expect(decisionGroup(wire({ id: 'd', shape: 'release', state: 'decision' }))).toBe('attention')
    expect(decisionGroup(wire({ id: 'u', shape: 'release', state: 'could-not-check' }))).toBe(
      'unchecked',
    )
  })
})

describe('explore prompt', () => {
  it('lists the selected rows in snapshot order with current, target, latest, and used by', () => {
    const rows = [
      wire({
        id: 'fflate',
        name: 'fflate',
        usedBy: 'Hindsight',
        shape: 'release',
        state: 'update',
        current: '0.8.3',
        target: '0.8.4',
        latest: '0.8.4',
      }),
      wire({
        id: 'yaml',
        name: 'yaml',
        usedBy: 'Workflows',
        shape: 'release',
        state: 'update',
        current: '2.9.1',
        target: '2.9.2',
        latest: '2.10.0',
      }),
    ]
    const prompt = explorePrompt(rows, new Set(['yaml', 'fflate']))
    expect(prompt.count).toBe(2)
    const lines = prompt.text.split('\n')
    expect(lines[0]).toBe(
      '/openspec-explore Review these dependency updates for dsh-studio before any change:',
    )
    expect(lines[1]).toBe('- fflate 0.8.3 -> 0.8.4 — used by Hindsight')
    expect(lines[2]).toBe('- yaml 2.9.1 -> 2.9.2 (latest 2.10.0) — used by Workflows')
    expect(lines.at(-1)).toBe(
      'For each: what changed, compatibility and risk, the files to touch, and the checks to run. Discuss the plan with me first; do not edit files or create a change yet.',
    )
  })

  it('uses the short commit form and refuses a row without a valid pair', () => {
    const prompt = explorePrompt([COMMIT], new Set(['commit']))
    expect(prompt.text).toContain(
      `- Design bundle commit ${shortCommit(COMMIT_A)} -> commit ${shortCommit(COMMIT_B)} (latest v2.0.0) — used by Design`,
    )
    const bad = wire({
      id: 'bad',
      shape: 'release',
      state: 'update',
      current: 'latest',
      target: '1.1.0',
    })
    expect(explorePrompt([bad], new Set(['bad'])).count).toBe(0)
    expect(explorePrompt([MACHINE], new Set(['pnpm'])).text).toContain(
      '- pnpm 11.28.5 -> 11.29.0 — used by Workspace',
    )
  })

  it('is byte-identical across calls', () => {
    const rows = [RELEASE, COMMIT, MACHINE]
    const selection = defaultSelection(rows)
    expect(explorePrompt(rows, selection).text).toBe(explorePrompt(rows, selection).text)
  })
})

describe('refresh helpers', () => {
  it('substitutes the exact refresh command for the row detail', () => {
    expect(refreshCommand(MACHINE)).toBe('npm install --global pnpm@11.29.0')
    expect(refreshCommand(RANGE)).toBeUndefined()
    expect(
      refreshCommand(
        wire({
          id: 'ranged',
          shape: 'range',
          state: 'current',
          group: 'engine',
          range: '>=24.18 <25',
          update: { class: 'machine', command: 'Install Node inside {range}', followUp: [] },
        }),
      ),
    ).toBe('Install Node inside >=24.18 <25')
  })

  it('withholds a command that needs a target the check did not produce', () => {
    const current = wire({
      id: 'pnpm',
      shape: 'release',
      state: 'current',
      target: null,
      update: { class: 'machine', command: 'npm install --global pnpm@{target}', followUp: [] },
    })
    expect(refreshCommand(current)).toBeUndefined()
  })

  it('substitutes checked values in a follow-up step', () => {
    expect(refreshStep(MACHINE, 'Set the pin to {target}')).toBe('Set the pin to 11.29.0')
    expect(refreshStep(RANGE, 'Support {range}')).toBe('Support >=24.18.0 <25')
  })
})

describe('decision draft', () => {
  it('builds one assessment draft naming the row and release', () => {
    const decision = wire({
      id: 'library',
      name: 'Library',
      shape: 'release',
      state: 'decision',
      target: null,
      latest: '2.0.0',
    })
    expect(decisionDraft(decision)).toContain('Assess the newer release 2.0.0 of Library')
    expect(decisionDraft({ ...decision, latest: 'latest' })).toBeUndefined()
    expect(decisionDraft({ ...decision, latest: null })).toBeUndefined()
  })
})
