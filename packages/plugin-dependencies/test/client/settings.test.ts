import { describe, expect, it } from 'vitest'
import {
  buildSettingsOps,
  clearSelection,
  confirmStandaloneOps,
  draftFromValues,
  effectiveSelection,
  FREQUENCIES,
  formatLocalDateTime,
  initialSelection,
  readSettings,
  repositoryCountForm,
  sameSettings,
  toggleRepository,
} from '../../src/client/settings.ts'
import type { DependenciesRepository } from '../../src/client/status.ts'

const winPath = (drive: string, tail: string): string => drive + ':' + tail

const repositories: readonly DependenciesRepository[] = [
  {
    id: 'r1',
    workspaceId: 'ws1',
    title: 'dsh-setup',
    path: winPath('D', '\\sa-gh\\dsh-setup'),
    isGit: true,
    selected: true,
  },
  {
    id: 'r2',
    workspaceId: 'ws1',
    title: 'dsh-setup',
    path: winPath('D', '\\sa-gh\\dsh-setup-tools'),
    isGit: true,
    selected: true,
  },
  {
    id: 'r3',
    workspaceId: 'ws2',
    title: 'OneDev',
    path: winPath('D', '\\sa-gh\\saas-platform'),
    isGit: true,
    selected: true,
  },
  {
    id: 'r4',
    workspaceId: 'ws3',
    title: 'Notes',
    path: winPath('D', '\\notes'),
    isGit: false,
    selected: false,
  },
]

describe('Dependencies settings draft and operations', () => {
  it('selects every local Git repository by default and ignores non-Git entries', () => {
    expect(readSettings(undefined)).toEqual({
      frequency: 'weekly',
      repositories: undefined,
      standaloneConfirmedFor: undefined,
      invalidFrequency: false,
    })
    expect(draftFromValues({})).toEqual({ frequency: 'weekly', selected: null })
    expect(initialSelection(repositories, undefined)).toEqual(['r1', 'r2', 'r3'])
    expect(initialSelection(repositories, ['r3', 'r4', 'unknown'])).toEqual(['r3'])
    expect(effectiveSelection(draftFromValues({}), repositories, undefined)).toEqual([
      'r1',
      'r2',
      'r3',
    ])
    expect(FREQUENCIES).toEqual(['weekly', 'biweekly', 'monthly'])
  })

  it('keeps an explicit subset, does not enable a new Workspace silently, and disables non-Git', () => {
    const withNewWorkspace: readonly DependenciesRepository[] = [
      ...repositories,
      {
        id: 'r5',
        workspaceId: 'ws4',
        title: 'New',
        path: winPath('D', '\\new'),
        isGit: true,
        selected: false,
      },
    ]
    const value = { frequency: 'biweekly', repositories: ['r1'] }
    const draft = draftFromValues(value)
    expect(draft).toEqual({ frequency: 'biweekly', selected: null })
    expect(effectiveSelection(draft, withNewWorkspace, ['r1'])).toEqual(['r1'])
    expect(buildSettingsOps(draft, value, withNewWorkspace)).toEqual([])
    expect(sameSettings(draft, value, withNewWorkspace)).toBe(true)

    const toggledNonGit = toggleRepository(draft, value, withNewWorkspace, 'r4', true)
    expect(toggledNonGit).toBe(draft)
    const toggledNew = toggleRepository(draft, value, withNewWorkspace, 'r5', true)
    expect(toggledNew.selected).toEqual(['r1', 'r5'])
    expect(sameSettings(toggledNew, value, withNewWorkspace)).toBe(false)
    expect(buildSettingsOps(toggledNew, value, withNewWorkspace)).toEqual([
      { op: 'set', path: ['repositories'], value: ['r1', 'r5'] },
    ])
  })

  it('writes an explicit repository list on the first save and handles empty selection', () => {
    const draft = draftFromValues({})
    expect(buildSettingsOps(draft, {}, repositories)).toEqual([
      { op: 'set', path: ['repositories'], value: ['r1', 'r2', 'r3'] },
    ])
    const withoutOne = toggleRepository(draft, {}, repositories, 'r1', false)
    expect(withoutOne.selected).toEqual(['r2', 'r3'])
    expect(buildSettingsOps(withoutOne, {}, repositories)).toEqual([
      { op: 'set', path: ['repositories'], value: ['r2', 'r3'] },
    ])
    const cleared = clearSelection(withoutOne)
    expect(cleared.selected).toEqual([])
    expect(sameSettings(cleared, {}, repositories)).toBe(false)
    expect(buildSettingsOps(cleared, {}, repositories)).toEqual([
      { op: 'set', path: ['repositories'], value: [] },
    ])
  })

  it('builds frequency changes alone or together with repository selection', () => {
    const draft = draftFromValues({ frequency: 'weekly', repositories: ['r1', 'r2'] })
    expect(
      buildSettingsOps(
        { ...draft, frequency: 'monthly' },
        { frequency: 'weekly', repositories: ['r1', 'r2'] },
        repositories,
      ),
    ).toEqual([{ op: 'set', path: ['frequency'], value: 'monthly' }])
    const toggled = toggleRepository(
      draft,
      { frequency: 'weekly', repositories: ['r1', 'r2'] },
      repositories,
      'r3',
      true,
    )
    expect(
      buildSettingsOps(
        { ...toggled, frequency: 'biweekly' },
        { frequency: 'weekly', repositories: ['r1', 'r2'] },
        repositories,
      ),
    ).toEqual([
      { op: 'set', path: ['repositories'], value: ['r1', 'r2', 'r3'] },
      { op: 'set', path: ['frequency'], value: 'biweekly' },
    ])
  })

  it('repairs an invalid stored frequency and targets only the standalone confirmation', () => {
    expect(readSettings({ frequency: 'hourly' })).toEqual({
      frequency: 'weekly',
      repositories: undefined,
      standaloneConfirmedFor: undefined,
      invalidFrequency: true,
    })
    expect(
      sameSettings(draftFromValues({ frequency: 'hourly' }), { frequency: 'hourly' }, repositories),
    ).toBe(false)
    expect(
      buildSettingsOps(
        draftFromValues({ frequency: 'hourly' }),
        { frequency: 'hourly' },
        repositories,
      ),
    ).toEqual([
      { op: 'set', path: ['repositories'], value: ['r1', 'r2', 'r3'] },
      { op: 'set', path: ['frequency'], value: 'weekly' },
    ])
    expect(confirmStandaloneOps('removal-7')).toEqual([
      { op: 'set', path: ['standaloneConfirmedFor'], value: 'removal-7' },
    ])
    expect(readSettings({ standaloneConfirmedFor: 'removal-7' }).standaloneConfirmedFor).toBe(
      'removal-7',
    )
    expect(readSettings({ standaloneConfirmedFor: '' }).standaloneConfirmedFor).toBeUndefined()
  })

  it('selects plural forms and formats next-run instants in local PC time', () => {
    expect([1, 2, 5, 11, 21, 22, 25].map(repositoryCountForm)).toEqual([
      'one',
      'few',
      'many',
      'many',
      'one',
      'few',
      'many',
    ])
    expect(formatLocalDateTime(null)).toBeNull()
    expect(formatLocalDateTime('not-a-date')).toBeNull()
    const iso = '2027-01-04T06:00:00.000Z'
    expect(formatLocalDateTime(iso)).toBe(
      new Intl.DateTimeFormat(undefined, {
        weekday: 'long',
        day: 'numeric',
        month: 'long',
        hour: '2-digit',
        minute: '2-digit',
      }).format(new Date(iso)),
    )
  })
})
