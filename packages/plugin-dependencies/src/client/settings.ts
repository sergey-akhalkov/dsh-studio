/** Pure draft, mutation, and formatting helpers for the Dependencies settings page. */
import type { DependenciesFrequency, DependenciesRepository } from './status.ts'

export const FREQUENCIES: readonly DependenciesFrequency[] = ['weekly', 'biweekly', 'monthly']

export interface SettingsDraft {
  readonly frequency: DependenciesFrequency
  readonly selected: readonly string[] | null
}

export interface SettingsOp {
  readonly op: 'set'
  readonly path: readonly string[]
  readonly value: unknown
}

export interface ParsedSettings {
  readonly frequency: DependenciesFrequency
  readonly repositories: readonly string[] | undefined
  readonly standaloneConfirmedFor: string | undefined
  readonly invalidFrequency: boolean
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isFrequency(value: unknown): value is DependenciesFrequency {
  return value === 'weekly' || value === 'biweekly' || value === 'monthly'
}

export function readSettings(value: unknown): ParsedSettings {
  const record = isRecord(value) ? value : {}
  const rawFrequency = record.frequency
  const valid = isFrequency(rawFrequency)
  const repositories = Array.isArray(record.repositories)
    ? record.repositories.filter((id): id is string => typeof id === 'string')
    : undefined
  const standaloneConfirmedFor =
    typeof record.standaloneConfirmedFor === 'string' && record.standaloneConfirmedFor !== ''
      ? record.standaloneConfirmedFor
      : undefined
  return {
    frequency: valid ? rawFrequency : 'weekly',
    repositories,
    standaloneConfirmedFor,
    invalidFrequency: rawFrequency !== undefined && !valid,
  }
}

export function gitRepositoryIds(repositories: readonly DependenciesRepository[]): string[] {
  return repositories.filter((repository) => repository.isGit).map((repository) => repository.id)
}

export function initialSelection(
  repositories: readonly DependenciesRepository[],
  configured: readonly string[] | undefined,
): string[] {
  const gitIds = gitRepositoryIds(repositories)
  if (configured === undefined) return gitIds
  const allowed = new Set(configured)
  return gitIds.filter((id) => allowed.has(id))
}

export function effectiveSelection(
  draft: SettingsDraft,
  repositories: readonly DependenciesRepository[],
  configured: readonly string[] | undefined,
): string[] {
  const gitIds = gitRepositoryIds(repositories)
  if (draft.selected === null) return initialSelection(repositories, configured)
  const allowed = new Set(draft.selected)
  return gitIds.filter((id) => allowed.has(id))
}

export function draftFromValues(value: unknown): SettingsDraft {
  return { frequency: readSettings(value).frequency, selected: null }
}

export function toggleRepository(
  draft: SettingsDraft,
  value: unknown,
  repositories: readonly DependenciesRepository[],
  id: string,
  checked: boolean,
): SettingsDraft {
  if (!repositories.some((repository) => repository.isGit && repository.id === id)) return draft
  const settings = readSettings(value)
  const current = new Set(effectiveSelection(draft, repositories, settings.repositories))
  if (checked) current.add(id)
  else current.delete(id)
  return {
    ...draft,
    selected: gitRepositoryIds(repositories).filter((repoId) => current.has(repoId)),
  }
}

export function clearSelection(draft: SettingsDraft): SettingsDraft {
  return { ...draft, selected: [] }
}

function sameIds(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index])
}

export function sameSettings(
  draft: SettingsDraft,
  value: unknown,
  repositories: readonly DependenciesRepository[],
): boolean {
  const settings = readSettings(value)
  if (settings.invalidFrequency || draft.frequency !== settings.frequency) return false
  return sameIds(
    effectiveSelection(draft, repositories, settings.repositories),
    initialSelection(repositories, settings.repositories),
  )
}

export function buildSettingsOps(
  draft: SettingsDraft,
  value: unknown,
  repositories: readonly DependenciesRepository[],
): readonly SettingsOp[] {
  const settings = readSettings(value)
  const initial = initialSelection(repositories, settings.repositories)
  const selection = effectiveSelection(draft, repositories, settings.repositories)
  const ops: SettingsOp[] = []
  if (settings.repositories === undefined || !sameIds(selection, initial)) {
    ops.push({ op: 'set', path: ['repositories'], value: selection })
  }
  if (settings.invalidFrequency || draft.frequency !== settings.frequency) {
    ops.push({ op: 'set', path: ['frequency'], value: draft.frequency })
  }
  return ops
}

export function confirmStandaloneOps(confirmationId: string): readonly SettingsOp[] {
  return [{ op: 'set', path: ['standaloneConfirmedFor'], value: confirmationId }]
}

export type RepositoryCountForm = 'one' | 'few' | 'many'

export function repositoryCountForm(count: number): RepositoryCountForm {
  const mod10 = count % 10
  const mod100 = count % 100
  if (mod10 === 1 && mod100 !== 11) return 'one'
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return 'few'
  return 'many'
}

export function formatLocalDateTime(value: string | null | undefined): string | null {
  if (typeof value !== 'string' || value.trim() === '') return null
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return null
  return new Intl.DateTimeFormat(undefined, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date)
}
