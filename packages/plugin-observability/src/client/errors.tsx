import type { ReactNode } from 'react'
import { useState } from 'react'
import type { FailureGroup, Report } from '../host/report.js'
import {
  counted,
  formatAge,
  GroupActionBar,
  type GroupActionProps,
  groupOwner,
  groupTitle,
  OccurrenceBlock,
  severityLabel,
  type Translate,
} from './detail.js'

type Scope = 'all' | 'plugin' | 'none'

/** Buckets the occurrence strip draws. */
export const OCCURRENCE_BUCKETS = 12

/** The Errors tab's verdict: group count, errors, sessions, recovery. */
export function ErrorsVerdict({
  report,
  t,
  onOpenPlugins,
}: {
  report: Report
  t: Translate
  onOpenPlugins: () => void
}): ReactNode {
  const groupCount = report.failureGroupTotals.groups
  const errors = report.failureTotals.total - report.failureTotals.turnCuts
  return (
    <section className="dsh-obs-verdict" role="status">
      <strong>{counted(groupCount, t('errors.verdict.group'), t('errors.verdict.groups'))}</strong>
      <span className="dsh-obs-sep">·</span>
      <span>
        {`${counted(errors, t('errors.verdict.error'), t('errors.verdict.errors'))} ${t('errors.verdict.in')} ${counted(report.failureGroupTotals.sessions, t('errors.verdict.session'))}`}
      </span>
      <span className="dsh-obs-sep">·</span>
      <span>
        {`${String(report.failureGroupTotals.fullyRecovered)} ${t('errors.verdict.of')} ${String(groupCount)} ${t('errors.verdict.recovered')}`}
      </span>
      <button type="button" className="dsh-obs-link" onClick={onOpenPlugins}>
        {t('errors.verdict.back')}
      </button>
    </section>
  )
}

/** A bounded bucket series over the group's own occurrence times. */
export function OccurrenceStrip({
  group,
  t,
  now,
}: {
  group: FailureGroup
  t: Translate
  now: number
}): ReactNode {
  if (group.recent.length === 0) return null
  const from = group.firstSeen
  const to = Math.max(group.lastSeen, from + 1)
  const width = Math.max(1, to - from)
  const counts = new Array<number>(OCCURRENCE_BUCKETS).fill(0)
  for (const time of group.recent) {
    const index = Math.min(
      OCCURRENCE_BUCKETS - 1,
      Math.max(0, Math.floor(((time - from) / width) * OCCURRENCE_BUCKETS)),
    )
    counts[index] = (counts[index] ?? 0) + 1
  }
  const max = Math.max(1, ...counts)
  return (
    <div className="dsh-obs-strip" role="img" aria-label={t('errors.detail.strip')}>
      <span className="dsh-obs-strip-bars" aria-hidden="true">
        {counts.map((count, index) => (
          <i
            key={`${String(index)}:${String(count)}`}
            data-count={count}
            style={{ height: `${String(Math.max(2, Math.round((count / max) * 30)))}px` }}
          />
        ))}
      </span>
      <span className="dsh-obs-axis">
        <span>{formatAge(from, now, t)}</span>
        <span>{t('time.now')}</span>
      </span>
    </div>
  )
}

/** One exception row: identity and message excerpt, owner, counts. */
function ExceptionRow({
  group,
  t,
  now,
  selected,
  onSelect,
}: {
  group: FailureGroup
  t: Translate
  now: number
  selected: boolean
  onSelect: (id: string) => void
}): ReactNode {
  return (
    <tr
      className="dsh-obs-issue-row"
      id={`dsh-obs-issue-${group.id}`}
      data-selected={selected ? 'true' : undefined}
    >
      <td>
        <button
          type="button"
          className="dsh-obs-issue-btn"
          aria-pressed={selected}
          onClick={() => {
            onSelect(group.id)
            if (typeof document !== 'undefined') {
              document.getElementById(`dsh-obs-issue-${group.id}`)?.focus()
            }
          }}
        >
          <span className="dsh-obs-ex-name">{groupTitle(group, t)}</span>
          <span className="dsh-obs-ex-msg">
            {group.latest.message ?? severityLabel(group.severity, t)}
          </span>
        </button>
      </td>
      <td>
        {group.ownerLabel === undefined ? (
          <span className="dsh-obs-muted">{t('owner.unowned')}</span>
        ) : (
          <span className="dsh-obs-plugin-cell">
            {group.ownerLabel}
            <small>{t('issue.pluginOwned')}</small>
          </span>
        )}
      </td>
      <td className="dsh-obs-num">{group.events}</td>
      <td className="dsh-obs-num">{group.sessions}</td>
      <td className="dsh-obs-num">{`${String(group.recovered)} / ${String(group.events)}`}</td>
      <td className="dsh-obs-num dsh-obs-last">{formatAge(group.lastSeen, now, t)}</td>
    </tr>
  )
}

/** The selected group's full detail. */
export function ErrorsDetail({
  group,
  t,
  now,
  actions,
}: {
  group: FailureGroup
  t: Translate
  now: number
  actions: GroupActionProps
}): ReactNode {
  const cut = group.severity === 'turn cut'
  return (
    <div className="dsh-obs-issue-card">
      <div className="dsh-obs-issue-head">
        <div className="dsh-obs-crumb">
          <span className="dsh-obs-pill" data-tone="plugin">
            {groupOwner(group, t)}
          </span>
          <span>{t('errors.detail.group')}</span>
          <span className="dsh-obs-pill" data-tone={cut ? 'muted' : 'error'}>
            {severityLabel(group.severity, t)}
          </span>
        </div>
        <h3>{groupTitle(group, t)}</h3>
        {group.latest.message === undefined ? null : (
          <p className="dsh-obs-msg">{group.latest.message}</p>
        )}
      </div>
      <GroupActionBar group={group} t={t} actions={actions} />
      <div className="dsh-obs-issue-body">
        <div className="dsh-obs-stats">
          <span>
            <strong>{group.events}</strong> {t('errors.detail.events')}
          </span>
          <span>
            <strong>{group.sessions}</strong> {t('errors.detail.sessions')}
          </span>
          <span>
            <strong>{`${String(group.recovered)} / ${String(group.events)}`}</strong>{' '}
            {t('errors.detail.recovered')}
          </span>
          <span>{`${t('errors.detail.firstSeen')} ${formatAge(group.firstSeen, now, t)}`}</span>
          <span>{`${t('errors.detail.lastSeen')} ${formatAge(group.lastSeen, now, t)}`}</span>
        </div>
        <OccurrenceStrip group={group} t={t} now={now} />
        <section className="dsh-obs-sec">
          <h4>{t('errors.detail.occurrence')}</h4>
          <OccurrenceBlock group={group} t={t} hideMessage />
        </section>
        {group.sessionList.length === 0 ? null : (
          <section className="dsh-obs-sec">
            <h4>{t('errors.detail.sessionsHeader')}</h4>
            <ul className="dsh-obs-also">
              {group.sessionList.map((session) => (
                <li key={session.sessionId}>
                  <span>{session.sessionTitle ?? session.sessionId.slice(0, 8)}</span>
                  <span className="dsh-obs-muted">
                    {`${counted(session.events, t('errors.detail.event'), t('errors.detail.events'))} · ${formatAge(session.lastSeen, now, t)}`}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </div>
  )
}

/** The Errors tab: verdict, filters, master list, and the selected group. */
export function ErrorsView({
  report,
  t,
  now,
  pluginFilter,
  onPluginFilter,
  actions,
  onOpenPlugins,
  focusGroup,
}: {
  report: Report
  t: Translate
  now: number
  pluginFilter?: string
  onPluginFilter: (pluginId?: string) => void
  actions: GroupActionProps
  onOpenPlugins: () => void
  focusGroup?: string
}): ReactNode {
  const [search, setSearch] = useState('')
  const [scope, setScope] = useState<Scope>('all')
  const [cutsOnly, setCutsOnly] = useState(false)
  const [selected, setSelected] = useState<string | undefined>(focusGroup)
  const groups = [...report.failureGroups].sort(
    (left, right) => right.lastSeen - left.lastSeen || right.events - left.events,
  )
  const owners = new Map<string, string>()
  for (const group of groups) {
    if (group.ownerId !== undefined && group.ownerLabel !== undefined) {
      owners.set(group.ownerId, group.ownerLabel)
    }
  }
  // A configured plugin with errors stays selectable even when its groups sit
  // beyond the rendered group bound.
  for (const row of report.plugins) {
    if (row.group === 'plugin' && row.errors > 0) owners.set(row.id, row.label)
  }
  const ownerOptions = [...owners.entries()].sort(([, left], [, right]) =>
    left.localeCompare(right),
  )
  const text = search.trim().toLowerCase()
  const matchesText = (group: FailureGroup): boolean =>
    text === '' ||
    `${groupTitle(group, t)} ${group.latest.message ?? ''} ${groupOwner(group, t)}`
      .toLowerCase()
      .includes(text)
  const matchesPlugin = (group: FailureGroup): boolean => {
    if (pluginFilter === undefined) return true
    if (pluginFilter === 'none') return group.ownerId === undefined
    return group.ownerId === pluginFilter
  }
  const matchesScope = (group: FailureGroup): boolean =>
    scope === 'all' ||
    (scope === 'plugin' ? group.ownerId !== undefined : group.ownerId === undefined)
  const base = groups.filter((group) => matchesPlugin(group) && matchesText(group))
  const visible = base.filter(
    (group) => matchesScope(group) && (!cutsOnly || group.severity === 'turn cut'),
  )
  const effectiveSelected = visible.find((group) => group.id === selected)?.id ?? visible[0]?.id
  const selectedGroup = visible.find((group) => group.id === effectiveSelected)
  const count = (value: Scope): number =>
    base.filter(
      (group) =>
        value === 'all' ||
        (value === 'plugin' ? group.ownerId !== undefined : group.ownerId === undefined),
    ).length
  return (
    <>
      <ErrorsVerdict report={report} t={t} onOpenPlugins={onOpenPlugins} />
      <div className="dsh-obs-toolbar">
        <label className="dsh-obs-search">
          <span aria-hidden="true">⌕</span>
          <input
            type="search"
            value={search}
            placeholder={t('errors.search')}
            aria-label={t('errors.searchLabel')}
            onChange={(event) => setSearch(event.currentTarget.value)}
          />
        </label>
        <select
          className="dsh-obs-select"
          aria-label={t('errors.filter.plugin')}
          value={pluginFilter ?? 'all'}
          onChange={(event) =>
            onPluginFilter(
              event.currentTarget.value === 'all' ? undefined : event.currentTarget.value,
            )
          }
        >
          <option value="all">{t('errors.filter.allPlugins')}</option>
          {ownerOptions.map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
          <option value="none">{t('owner.unowned')}</option>
        </select>
        {(
          [
            ['all', 'errors.scope.all'],
            ['plugin', 'errors.scope.plugin'],
            ['none', 'errors.scope.none'],
          ] as const
        ).map(([value, key]) => (
          <button
            key={value}
            type="button"
            className="dsh-obs-fchip"
            aria-pressed={scope === value}
            onClick={() => setScope(value)}
          >
            {t(key)}
            <span className="dsh-obs-n">{count(value)}</span>
          </button>
        ))}
        <button
          type="button"
          className="dsh-obs-fchip"
          aria-pressed={cutsOnly}
          onClick={() => setCutsOnly(!cutsOnly)}
        >
          {t('errors.filter.cuts')}
        </button>
        <span className="dsh-obs-sort">{t('errors.sorted')}</span>
      </div>
      {report.failureGroupTotals.groups > report.failureGroups.length ? (
        <p className="dsh-obs-muted">
          {`${t('errors.bounded')} ${String(report.failureGroups.length)} ${t('errors.verdict.of')} ${String(report.failureGroupTotals.groups)}`}
        </p>
      ) : null}
      {groups.length === 0 ? (
        <p className="dsh-obs-empty">{t('errors.empty')}</p>
      ) : visible.length === 0 ? (
        <p className="dsh-obs-empty">{t('errors.filteredEmpty')}</p>
      ) : (
        <div className="dsh-obs-split">
          <div className="dsh-obs-card">
            <table className="dsh-obs-table" aria-label={t('errors.table.label')}>
              <thead>
                <tr>
                  <th scope="col">{t('errors.column.exception')}</th>
                  <th scope="col">{t('errors.column.plugin')}</th>
                  <th scope="col" className="dsh-obs-num">
                    {t('errors.column.events')}
                  </th>
                  <th scope="col" className="dsh-obs-num">
                    {t('errors.column.sessions')}
                  </th>
                  <th scope="col" className="dsh-obs-num">
                    {t('errors.column.recovered')}
                  </th>
                  <th scope="col" className="dsh-obs-num">
                    {t('errors.column.lastSeen')}
                  </th>
                </tr>
              </thead>
              <tbody id="dsh-obs-issue-rows">
                {visible.map((group) => (
                  <ExceptionRow
                    key={group.id}
                    group={group}
                    t={t}
                    now={now}
                    selected={group.id === effectiveSelected}
                    onSelect={setSelected}
                  />
                ))}
              </tbody>
            </table>
          </div>
          <aside className="dsh-obs-side" aria-label={t('errors.detail.selected')}>
            {selectedGroup === undefined ? null : (
              <ErrorsDetail group={selectedGroup} t={t} now={now} actions={actions} />
            )}
          </aside>
        </div>
      )}
    </>
  )
}
