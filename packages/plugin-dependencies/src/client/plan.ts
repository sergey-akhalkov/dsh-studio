/**
 * Table, Environment, selection, and prompt helpers. Everything here is pure so
 * the page and the acceptance test see one deterministic decision about what is
 * selectable and what text the handoff carries.
 */

import { validHttpsUrl, validVersionText } from '../host/version.ts'
import type { WireRow, WireSnapshot } from './wire.ts'

/** The table's four decision groups, in render order. */
export const GROUPS = ['updates', 'current', 'attention', 'unchecked'] as const

/** Locale keys for each group heading. */
export const GROUP_LABEL = {
  updates: 'group.updatesReady',
  current: 'group.upToDate',
  attention: 'group.needsAttention',
  unchecked: 'group.couldNotCheck',
} as const

/** The one decision group a row is rendered under. */
export function decisionGroup(row: WireRow): (typeof GROUPS)[number] {
  switch (row.state) {
    case 'update':
      return 'updates'
    case 'current':
    case 'installed':
      return 'current'
    case 'decision':
    case 'needs-attention':
    case 'unpinned':
    case 'not-installed':
      return 'attention'
    case 'could-not-check':
      return 'unchecked'
  }
}

/** Locale keys for each row state. */
export const STATE_LABEL = {
  current: 'state.current',
  update: 'state.update',
  decision: 'state.decision',
  unpinned: 'state.unpinned',
  installed: 'state.installed',
  'not-installed': 'state.notInstalled',
  'needs-attention': 'state.needsAttention',
  'could-not-check': 'state.couldNotCheck',
} as const

/** True for the rows that carry a versioned current/target pair in the table. */
export function isTableRow(row: WireRow): boolean {
  return row.shape !== 'range' && row.shape !== 'presence'
}

/** The table rows in snapshot order; range and presence rows belong to the Environment. */
export function tableRows(rows: readonly WireRow[]): readonly WireRow[] {
  return rows.filter(isTableRow)
}

/** The Environment rows in snapshot order, reported and never selected. */
export function environmentRows(rows: readonly WireRow[]): readonly WireRow[] {
  return rows.filter((row) => row.shape === 'range' || row.shape === 'presence')
}

/** Rows grouped by decision for rendering, in the fixed group order, without empty groups. */
export function groupedRows(
  rows: readonly WireRow[],
): ReadonlyArray<{ readonly group: (typeof GROUPS)[number]; readonly rows: readonly WireRow[] }> {
  return GROUPS.map((group) => ({
    group,
    rows: rows.filter((row) => decisionGroup(row) === group),
  })).filter((entry) => entry.rows.length > 0)
}

/** True when the row's shape allows selection at all. */
export function shapeEligible(row: WireRow): boolean {
  return row.shape === 'release' || row.shape === 'commit' || row.shape === 'fork'
}

/** True when a row reports a valid target/current pair for its shape. */
export function valuesValid(row: WireRow): boolean {
  if (row.current === null || row.target === null) return false
  if (row.shape === 'commit') {
    return /^[0-9a-f]{40}$/u.test(row.current) && /^[0-9a-f]{40}$/u.test(row.target)
  }
  return validVersionText(row.current) && validVersionText(row.target)
}

/** True when the row can be selected for the update prompt. */
export function isSelectable(row: WireRow): boolean {
  return isTableRow(row) && row.state === 'update' && valuesValid(row)
}

/** The default selection: every selectable row. */
export function defaultSelection(rows: readonly WireRow[]): ReadonlySet<string> {
  return new Set(rows.filter(isSelectable).map((row) => row.id))
}

/** Select-all: identical to the default, so no current/decision row can enter. */
export function selectAll(rows: readonly WireRow[]): ReadonlySet<string> {
  return defaultSelection(rows)
}

/** Apply one checkbox change, refusing a row the shape or state does not allow. */
export function toggleSelection(
  rows: readonly WireRow[],
  selection: ReadonlySet<string>,
  id: string,
  checked: boolean,
): ReadonlySet<string> {
  const row = rows.find((candidate) => candidate.id === id)
  if (row === undefined || !isSelectable(row)) return selection
  const next = new Set(selection)
  if (checked) next.add(id)
  else next.delete(id)
  return next
}

/** The footer's announced count. */
export function announcedCount(selection: ReadonlySet<string>): number {
  return selection.size
}

/** The primary action's label. */
export function primaryLabel(count: number): string {
  return `Review and hand off ${String(count)} ${count === 1 ? 'update' : 'updates'}`
}

/** The new table's primary action label. */
export function exploreLabel(count: number): string {
  if (count === 0) return 'Explore updates'
  return `Explore ${String(count)} ${count === 1 ? 'update' : 'updates'}`
}

/** The short commit form: the first seven hex characters. */
export function shortCommit(value: string): string {
  return value.slice(0, 7)
}

/**
 * The exact refresh command for a row, after placeholder substitution.
 * Undefined when the command requires a target the check did not produce.
 */
export function refreshCommand(row: WireRow): string | undefined {
  if (row.update.command.includes('{target}') && row.target === null) return undefined
  if (row.update.command.includes('{range}') && row.range === null) return undefined
  return row.update.command
    .replaceAll('{target}', row.target ?? '')
    .replaceAll('{range}', row.range ?? '')
}

/** One follow-up step with the row's checked values substituted. */
export function refreshStep(row: WireRow, step: string): string {
  return step.replaceAll('{target}', row.target ?? '').replaceAll('{range}', row.range ?? '')
}

/**
 * The follow-ups that can be printed: a step needing a target or range the check
 * did not produce is withheld, so no incomplete command reaches the row
 * disclosure.
 */
export function followUpsFor(row: WireRow): readonly string[] {
  return row.update.followUp.filter(
    (step) =>
      !(
        (step.includes('{target}') && row.target === null) ||
        (step.includes('{range}') && row.range === null)
      ),
  )
}

/** The prompt and its selected-row count. */
export interface ExplorePrompt {
  readonly text: string
  readonly count: number
}

function promptValue(row: WireRow, value: string): string {
  return row.shape === 'commit' ? `commit ${shortCommit(value)}` : value
}

/**
 * Build the one `/openspec-explore` prompt for the selected update rows in
 * snapshot order. Values were validated by the selection predicates before they
 * can enter the text.
 */
export function explorePrompt(
  rows: readonly WireRow[],
  selection: ReadonlySet<string>,
): ExplorePrompt {
  const selected = rows.filter((row) => selection.has(row.id) && isSelectable(row))
  const lines = selected.map((row) => {
    const latest = row.latest !== null && row.latest !== row.target ? ` (latest ${row.latest})` : ''
    const current = promptValue(row, row.current ?? '')
    const target = promptValue(row, row.target ?? '')
    return `- ${row.name} ${current} -> ${target}${latest} — used by ${row.usedBy}`
  })
  const text = [
    '/openspec-explore Review these dependency updates for dsh-studio before any change:',
    ...lines,
    '',
    'For each: what changed, compatibility and risk, the files to touch, and the checks to run. Discuss the plan with me first; do not edit files or create a change yet.',
  ].join('\n')
  return { text, count: selected.length }
}

/** The navigation label's text: the last completed check's count or its absence. */
export function navLabel(snapshot: WireSnapshot | null): string {
  if (snapshot === null || snapshot.checkedAt === null) return 'Dependencies · no check has run'
  const count = snapshot.rows.filter(isSelectable).length
  return `Dependencies · ${String(count)} ${count === 1 ? 'update' : 'updates'}`
}

/** One selected row's deterministic plan entry. */
export interface PlanLine {
  readonly id: string
  readonly group: 'repository' | 'machine'
  readonly text: string
}

/** The rendered handoff. */
export interface UpdatePlan {
  readonly text: string
  readonly lines: readonly PlanLine[]
  readonly count: number
}

function lineFor(row: WireRow): PlanLine {
  const action = row.update.class === 'edit' ? 'Edit' : 'Run'
  const link =
    row.releaseUrl !== null && validHttpsUrl(row.releaseUrl) ? `\n  Release: ${row.releaseUrl}` : ''
  const command = refreshCommand(row) ?? 'No concrete command: the check produced no target.'
  // The inventory pin is part of every refresh: the owning document and the row
  // must agree before the regenerated output can pass `validate:repo`.
  const followUps = followUpsFor(row)
  const steps =
    followUps.length === 0
      ? ''
      : `\n  Follow-up:\n${followUps.map((step) => `  - ${refreshStep(row, step)}`).join('\n')}`
  return {
    id: row.id,
    group: row.update.class === 'machine' ? 'machine' : 'repository',
    text: `- ${row.name}: ${row.current ?? ''} -> ${row.target ?? ''}\n  ${action}: ${command}\n  Owner: ${row.owner.document}${steps}${link}`,
  }
}

/**
 * Build the one ordered plan. Selected rows are sorted by id, repository work
 * before machine work, and every value is validated before it can enter the
 * text; an invalid row is dropped rather than printed. Kept until the page and
 * acceptance tests migrate to `explorePrompt` in the same change.
 */
export function updatePlan(rows: readonly WireRow[], selection: ReadonlySet<string>): UpdatePlan {
  const selected = rows
    .filter((row) => selection.has(row.id) && isSelectable(row))
    .sort((left, right) => left.id.localeCompare(right.id))
  const lines = selected.map(lineFor)
  const repository = lines.filter((line) => line.group === 'repository')
  const machine = lines.filter((line) => line.group === 'machine')
  const sections = [
    'Repository work',
    repository.length === 0
      ? '- No repository work selected.'
      : repository.map((line) => line.text).join('\n'),
    'Machine work',
    machine.length === 0
      ? '- No machine work selected.'
      : machine.map((line) => line.text).join('\n'),
  ]
  const text = [
    `Update plan: ${String(selected.length)} selected ${selected.length === 1 ? 'update' : 'updates'}.`,
    '',
    ...sections,
    '',
    'This handoff installs nothing and writes no pin.',
    'A global install needs an application restart after the update is installed.',
    'Every bundled pin becomes current only after the release carrying it is installed.',
    '',
  ].join('\n')
  return { text, lines, count: selected.length }
}

/** The decision-row assessment draft; undefined when the checked latest value is not display-safe. */
export function decisionDraft(row: WireRow): string | undefined {
  if (row.state !== 'decision' || row.latest === null || !validVersionText(row.latest))
    return undefined
  const range = row.range === null ? 'the same major series' : row.range
  return [
    `Assess the newer release ${row.latest} of ${row.name}.`,
    `It is outside the declared range (${range}); decide whether to widen the range or stay pinned.`,
    'If it is safe, update the owning document and the dependency inventory, then re-run the check. Do not install or change anything yet.',
  ].join(' ')
}
