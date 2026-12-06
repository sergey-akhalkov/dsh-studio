import type { ReactNode } from 'react'
import { useState } from 'react'
import type { FailureGroup, PluginRow, Report } from '../host/report.js'
import {
  counted,
  formatAge,
  GroupActionBar,
  type GroupActionProps,
  groupTitle,
  OccurrenceBlock,
  READINESS_KEYS,
  severityLabel,
  type Translate,
} from './detail.js'

type StatusFilter = 'all' | 'error' | 'silent' | 'not loaded'

const STATUS_KEYS: Record<PluginRow['status'], string> = {
  error: 'status.error',
  active: 'status.active',
  silent: 'status.silent',
  'not loaded': 'status.not loaded',
  guidance: 'status.guidance',
  'not instrumented': 'status.notInstrumented',
  'not installed': 'status.notInstalled',
}

/** The status word, always present; colour is only a second signal. */
export function PluginStatusPill({ row, t }: { row: PluginRow; t: Translate }): ReactNode {
  if (row.group === 'guidance') {
    return (
      <span className="dsh-obs-pill" data-status="guidance" data-readiness={row.readiness}>
        {row.readiness === undefined
          ? t('status.guidance')
          : t(READINESS_KEYS[row.readiness] ?? 'status.guidance')}
      </span>
    )
  }
  return (
    <span className="dsh-obs-pill" data-status={row.status}>
      {t(STATUS_KEYS[row.status])}
    </span>
  )
}

/**
 * The Plugins tab's verdict. It reads whole-window totals, unrecovered counts,
 * and guidance readiness; a recovered failure or a turn cut never makes the tab
 * look unhealthy.
 */
export function PluginsVerdict({
  report,
  t,
  onOpenErrors,
}: {
  report: Report
  t: Translate
  onOpenErrors: (pluginId?: string) => void
}): ReactNode {
  const plugins = report.plugins.filter((row) => row.group === 'plugin')
  const failing = plugins.filter((row) => row.unrecoveredErrors > 0)
  const notLoaded = plugins.filter((row) => row.status === 'not loaded')
  const notMounted = report.plugins.filter(
    (row) => row.group === 'guidance' && row.readiness === 'not mounted',
  )
  const totals = report.failureGroupTotals
  const unownedUnrecovered = totals.unownedUnrecoveredEvents
  const attention =
    failing.length > 0 || notLoaded.length > 0 || notMounted.length > 0 || unownedUnrecovered > 0
  return (
    <section className="dsh-obs-verdict" role="status" data-tone={attention ? 'attention' : 'ok'}>
      <span className="dsh-obs-dot" aria-hidden="true" />
      {attention ? (
        <>
          <strong>
            {failing.length > 0
              ? counted(
                  failing.length,
                  t('plugins.verdict.pluginHasErrors'),
                  t('plugins.verdict.pluginsHaveErrors'),
                )
              : t('plugins.verdict.attention')}
          </strong>
          {totals.ownedEvents === 0 ? null : (
            <>
              <span className="dsh-obs-sep">·</span>
              <span>{`${counted(totals.ownedEvents, t('plugins.verdict.error'), t('plugins.verdict.errors'))} ${t('plugins.verdict.in')} ${counted(totals.ownedSessions, t('plugins.verdict.session'), t('plugins.verdict.sessions'))}`}</span>
            </>
          )}
          {notLoaded.length === 0 ? null : (
            <>
              <span className="dsh-obs-sep">·</span>
              <span>
                {counted(
                  notLoaded.length,
                  t('plugins.verdict.missingTool'),
                  t('plugins.verdict.missingTools'),
                )}
              </span>
            </>
          )}
          {notMounted.length === 0 ? null : (
            <>
              <span className="dsh-obs-sep">·</span>
              <span>
                {counted(
                  notMounted.length,
                  t('plugins.verdict.notMounted'),
                  t('plugins.verdict.notMountedPlural'),
                )}
              </span>
            </>
          )}
        </>
      ) : (
        <strong>{t('plugins.verdict.calm')}</strong>
      )}
      {unownedUnrecovered > 0 ? (
        <button type="button" className="dsh-obs-link" onClick={() => onOpenErrors()}>
          {`${String(unownedUnrecovered)} ${t('plugins.verdict.unowned')} →`}
        </button>
      ) : null}
    </section>
  )
}

function statusRank(row: PluginRow): number {
  if (row.status === 'error') return 0
  if (row.status === 'active') return 1
  if (row.status === 'not loaded') return 2
  return 3
}

/** The owned exception groups of one plugin, in the newest-first report order. */
function groupsOf(report: Report, row: PluginRow): FailureGroup[] {
  return report.failureGroups.filter((group) => group.ownerId === row.id)
}

/** One exception group row: header and, when expanded, its newest occurrence. */
export function GroupRow({
  group,
  t,
  now,
  expanded,
  onToggle,
  actions,
}: {
  group: FailureGroup
  t: Translate
  now: number
  expanded: boolean
  onToggle: () => void
  actions: GroupActionProps
}): ReactNode {
  const panelId = `dsh-obs-group-${group.id.replaceAll(/[^a-zA-Z0-9_-]/gu, '-')}`
  return (
    <div className="dsh-obs-group">
      <button
        type="button"
        className="dsh-obs-group-btn"
        aria-expanded={expanded}
        aria-controls={panelId}
        onClick={onToggle}
      >
        <span className="dsh-obs-ex">
          <strong>{groupTitle(group, t)}</strong>
          <span>{group.latest.message ?? severityLabel(group.severity, t)}</span>
        </span>
        <span className="dsh-obs-c">
          {group.events}
          <small>{t('plugins.group.events')}</small>
        </span>
        <span className="dsh-obs-c dsh-obs-hidable">
          {group.sessions}
          <small>{t('plugins.group.sessions')}</small>
        </span>
        <span className="dsh-obs-c dsh-obs-hidable">
          {`${String(group.recovered)} / ${String(group.events)}`}
          <small>{t('plugins.group.recovered')}</small>
        </span>
        <span className="dsh-obs-c dsh-obs-hidable">
          {formatAge(group.lastSeen, now, t)}
          <small>{t('plugins.group.lastSeen')}</small>
        </span>
      </button>
      {expanded ? (
        <div className="dsh-obs-group-in" id={panelId}>
          <GroupActionBar group={group} t={t} actions={actions} />
          <OccurrenceBlock group={group} t={t} />
        </div>
      ) : null}
    </div>
  )
}

/** One plugin row's expansion: goal, observation path, and its exception groups. */
export function PluginDetail({
  row,
  report,
  t,
  now,
  actions,
  onOpenErrors,
}: {
  row: PluginRow
  report: Report
  t: Translate
  now: number
  actions: GroupActionProps
  onOpenErrors: (pluginId?: string) => void
}): ReactNode {
  const groups = groupsOf(report, row)
  const [selected, setSelected] = useState<string | undefined>(groups[0]?.id)
  const totalGroups = row.groups
  const capped = totalGroups > groups.length
  return (
    <div className="dsh-obs-detail-in">
      <div className="dsh-obs-detail-head">
        <h3>{row.label}</h3>
        <PluginStatusPill row={row} t={t} />
        <span className="dsh-obs-muted">
          {`${counted(row.errors, t('plugins.group.event'), t('plugins.group.events'))} ${t('plugins.detail.in')} ${counted(row.sessions, t('plugins.group.session'), t('plugins.group.sessions'))} · ${String(row.unrecoveredErrors)} ${t('plugins.detail.unrecovered')}`}
        </span>
        {row.errors === 0 ? null : (
          <button type="button" className="dsh-obs-link" onClick={() => onOpenErrors(row.id)}>
            {t('plugins.detail.viewInErrors')}
          </button>
        )}
      </div>
      {row.goal === undefined ? null : <p className="dsh-obs-detail-goal">{row.goal}</p>}
      <p className="dsh-obs-muted">
        {`${t('plugins.detail.observedThrough')} ${row.tools.length === 0 ? t('plugins.detail.noTools') : row.tools.join(', ')}`}
        {row.trigger === undefined ? '' : ` · ${t('plugins.detail.trigger')}: ${row.trigger}`}
      </p>
      <div className="dsh-obs-section-line">
        <h4>
          {capped
            ? `${t('plugins.detail.groups')} (${String(groups.length)} ${t('plugins.detail.of')} ${String(totalGroups)})`
            : `${t('plugins.detail.groups')} (${String(groups.length)})`}
        </h4>
        <span className="dsh-obs-muted">{t('plugins.detail.groupHint')}</span>
      </div>
      {groups.length === 0 ? (
        <p className="dsh-obs-muted">
          {row.errors > 0 ? t('plugins.detail.groupsCapped') : t('plugins.detail.noGroups')}
        </p>
      ) : (
        <div className="dsh-obs-groups">
          {groups.map((group) => (
            <GroupRow
              key={group.id}
              group={group}
              t={t}
              now={now}
              expanded={selected === group.id}
              onToggle={() => setSelected(selected === group.id ? undefined : group.id)}
              actions={actions}
            />
          ))}
        </div>
      )}
    </div>
  )
}

/** The compact table of observed plugin rows. */
export function PluginTable({
  report,
  rows,
  t,
  now,
  expandedId,
  onToggleRow,
  onOpenErrors,
  actions,
}: {
  report: Report
  rows: readonly PluginRow[]
  t: Translate
  now: number
  expandedId?: string
  onToggleRow: (id: string) => void
  onOpenErrors: (pluginId?: string) => void
  actions: GroupActionProps
}): ReactNode {
  return (
    <table className="dsh-obs-table" aria-label={t('plugins.table.label')}>
      <thead>
        <tr>
          <th scope="col">{t('plugins.column.plugin')}</th>
          <th scope="col">{t('plugins.column.status')}</th>
          <th scope="col" className="dsh-obs-num">
            {t('plugins.column.observed')}
          </th>
          <th scope="col" className="dsh-obs-num">
            {t('plugins.column.errors')}
          </th>
          <th scope="col" className="dsh-obs-num">
            {t('plugins.column.errorRate')}
          </th>
          <th scope="col" className="dsh-obs-num">
            {t('plugins.column.lastError')}
          </th>
          <th scope="col" className="dsh-obs-num">
            {t('plugins.column.lastActivity')}
          </th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => {
          const expanded = expandedId === row.id
          const detailId = `dsh-obs-plugin-${row.id.replaceAll(/[^a-zA-Z0-9_-]/gu, '-')}`
          return (
            <RowFragment
              key={row.id}
              row={row}
              report={report}
              t={t}
              now={now}
              expanded={expanded}
              detailId={detailId}
              onToggleRow={onToggleRow}
              onOpenErrors={onOpenErrors}
              actions={actions}
            />
          )
        })}
      </tbody>
    </table>
  )
}

function RowFragment({
  row,
  report,
  t,
  now,
  expanded,
  detailId,
  onToggleRow,
  onOpenErrors,
  actions,
}: {
  row: PluginRow
  report: Report
  t: Translate
  now: number
  expanded: boolean
  detailId: string
  onToggleRow: (id: string) => void
  onOpenErrors: (pluginId?: string) => void
  actions: GroupActionProps
}): ReactNode {
  const rate = row.errorRate
  return (
    <>
      <tr
        className="dsh-obs-row"
        data-status={row.status}
        data-open={expanded ? 'true' : undefined}
      >
        <td>
          <button
            type="button"
            className="dsh-obs-row-btn"
            aria-expanded={expanded}
            aria-controls={detailId}
            onClick={() => onToggleRow(row.id)}
          >
            <span className="dsh-obs-chev" aria-hidden="true">
              ›
            </span>
            <span>
              <span className="dsh-obs-name">{row.label}</span>
              <span className="dsh-obs-sub">
                {row.tools.length === 0 ? row.note : row.tools.join(' · ')}
                {row.installed === false ? ` · ${t('status.notInstalled')}` : ''}
              </span>
            </span>
          </button>
        </td>
        <td>
          <PluginStatusPill row={row} t={t} />
        </td>
        <td className="dsh-obs-num">
          {row.observedCalls === 0 ? '0' : counted(row.observedCalls, t('plugins.calls'))}
        </td>
        <td className="dsh-obs-num">
          {row.errors === 0 ? (
            <span className="dsh-obs-muted">0</span>
          ) : (
            <button
              type="button"
              className="dsh-obs-link dsh-obs-err"
              onClick={() => onOpenErrors(row.id)}
            >
              {row.errors}
            </button>
          )}
        </td>
        <td className="dsh-obs-num">
          {rate === undefined ? (
            <span className="dsh-obs-muted">{t('plugins.rate.none')}</span>
          ) : (
            <span className="dsh-obs-rate">
              {`${String(Math.round(rate * 100))}%`}
              <span className="dsh-obs-bar" aria-hidden="true">
                <i style={{ width: `${String(Math.round(rate * 100))}%` }} />
              </span>
            </span>
          )}
        </td>
        <td className="dsh-obs-num">
          {row.lastError === undefined ? (
            <span className="dsh-obs-muted">—</span>
          ) : (
            formatAge(row.lastError, now, t)
          )}
        </td>
        <td className="dsh-obs-num dsh-obs-muted">
          {row.lastActivity === undefined ? '—' : formatAge(row.lastActivity, now, t)}
        </td>
      </tr>
      {expanded ? (
        <tr className="dsh-obs-detail-row">
          <td colSpan={7} id={detailId}>
            <PluginDetail
              row={row}
              report={report}
              t={t}
              now={now}
              actions={actions}
              onOpenErrors={onOpenErrors}
            />
          </td>
        </tr>
      ) : null}
    </>
  )
}

/** Silent rows stay after the observed table, collapsed, with their triggers. */
function SilentRows({
  rows,
  t,
  now,
}: {
  rows: readonly PluginRow[]
  t: Translate
  now: number
}): ReactNode {
  if (rows.length === 0) return null
  return (
    <details className="dsh-obs-silent-group">
      <summary>{`${t('plugins.silent.title')} · ${String(rows.length)}`}</summary>
      <ul>
        {rows.map((row) => (
          <li key={row.id}>
            <span className="dsh-obs-name">{row.label}</span>
            <PluginStatusPill row={row} t={t} />
            <span className="dsh-obs-muted">{row.trigger ?? row.note}</span>
            <span className="dsh-obs-muted">
              {row.lastActivity === undefined ? '—' : formatAge(row.lastActivity, now, t)}
            </span>
          </li>
        ))}
      </ul>
    </details>
  )
}

/** The Plugins tab: verdict, toolbar, table, and the folded honest groups. */
export function PluginsView({
  report,
  t,
  now,
  onOpenErrors,
  actions,
  focusPlugin,
}: {
  report: Report
  t: Translate
  now: number
  onOpenErrors: (pluginId?: string) => void
  actions: GroupActionProps
  focusPlugin?: string
}): ReactNode {
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<StatusFilter>('all')
  const [expanded, setExpanded] = useState<string | undefined>(focusPlugin)
  const configured = report.plugins.filter((row) => row.group === 'plugin')
  const guidance = report.plugins.filter((row) => row.group === 'guidance')
  const notInstrumented = report.plugins.filter((row) => row.group === 'not instrumented')
  const sorted = [...configured].sort(
    (left, right) =>
      statusRank(left) - statusRank(right) ||
      right.errors - left.errors ||
      left.label.localeCompare(right.label),
  )
  const text = search.trim().toLowerCase()
  const matchesText = (row: PluginRow): boolean =>
    text === '' || `${row.label} ${row.tools.join(' ')} ${row.note}`.toLowerCase().includes(text)
  const matchesFilter = (row: PluginRow): boolean => filter === 'all' || row.status === filter
  const visible = sorted.filter((row) => matchesFilter(row) && matchesText(row))
  const silentRows = sorted.filter(
    (row) => row.status === 'silent' && matchesText(row) && filter === 'all',
  )
  const tableRows = filter === 'all' ? visible.filter((row) => row.status !== 'silent') : visible
  const count = (value: StatusFilter): number =>
    sorted.filter((row) => value === 'all' || row.status === value).length
  const unownedGroups = report.failureGroups.filter((group) => group.ownerId === undefined)
  return (
    <>
      <PluginsVerdict report={report} t={t} onOpenErrors={onOpenErrors} />
      <div className="dsh-obs-toolbar">
        <label className="dsh-obs-search">
          <span aria-hidden="true">⌕</span>
          <input
            type="search"
            value={search}
            placeholder={t('plugins.search')}
            aria-label={t('plugins.searchLabel')}
            onChange={(event) => setSearch(event.currentTarget.value)}
          />
        </label>
        {(
          [
            ['all', 'plugins.filter.all'],
            ['error', 'plugins.filter.errors'],
            ['silent', 'plugins.filter.silent'],
            ['not loaded', 'plugins.filter.notLoaded'],
          ] as const
        ).map(([value, key]) => (
          <button
            key={value}
            type="button"
            className="dsh-obs-fchip"
            aria-pressed={filter === value}
            onClick={() => setFilter(value)}
          >
            {t(key)}
            <span className="dsh-obs-n">{count(value)}</span>
          </button>
        ))}
        <span className="dsh-obs-sort">{t('plugins.sorted')}</span>
      </div>
      {sorted.length === 0 ? (
        <p className="dsh-obs-empty">{t('plugins.empty')}</p>
      ) : tableRows.length === 0 && silentRows.length === 0 ? (
        <p className="dsh-obs-empty">{t('plugins.filteredEmpty')}</p>
      ) : (
        tableRows.length > 0 && (
          <PluginTable
            report={report}
            rows={tableRows}
            t={t}
            now={now}
            {...(expanded === undefined ? {} : { expandedId: expanded })}
            onToggleRow={(id) => setExpanded(expanded === id ? undefined : id)}
            onOpenErrors={onOpenErrors}
            actions={actions}
          />
        )
      )}
      <SilentRows rows={silentRows} t={t} now={now} />
      {guidance.length > 0 ? (
        <section className="dsh-obs-foot-card" aria-label={t('plugins.guidance.title')}>
          <div className="dsh-obs-foot-head">
            <h3>{`${t('plugins.guidance.title')} · ${String(guidance.length)}`}</h3>
            <span>{t('plugins.guidance.sub')}</span>
          </div>
          <div className="dsh-obs-tags">
            {guidance.map((row) => (
              <span key={row.id} className="dsh-obs-tag" data-readiness={row.readiness}>
                {`${row.label} · ${row.readiness === undefined ? t('status.guidance') : t(READINESS_KEYS[row.readiness] ?? 'status.guidance')}${row.installed === false ? ` · ${t('status.notInstalled')}` : ''}`}
              </span>
            ))}
          </div>
          <p>{t('plugins.guidance.note')}</p>
        </section>
      ) : null}
      {report.pluginListStatus === 'unavailable' ? (
        <p className="dsh-obs-foot-card dsh-obs-muted">{t('plugins.unavailable')}</p>
      ) : (
        <section className="dsh-obs-foot-card" aria-label={t('plugins.notInstrumented.title')}>
          <div className="dsh-obs-foot-head">
            <h3>{`${t('plugins.notInstrumented.title')} · ${String(notInstrumented.length)}`}</h3>
            <span>{t('plugins.notInstrumented.sub')}</span>
          </div>
          <div className="dsh-obs-tags">
            {notInstrumented.map((row) => (
              <span key={row.id} className="dsh-obs-tag">
                {`${row.label} · ${t('status.notInstrumented')}`}
              </span>
            ))}
          </div>
          <p>{t('plugins.notInstrumented.note')}</p>
        </section>
      )}
      {report.failureGroupTotals.unownedEvents === 0 ? null : (
        <section className="dsh-obs-foot-card" aria-label={t('plugins.unowned.title')}>
          <div className="dsh-obs-foot-head">
            <h3>{`${t('plugins.unowned.title')} · ${String(report.failureGroupTotals.unownedEvents)}`}</h3>
            <button type="button" className="dsh-obs-link" onClick={() => onOpenErrors()}>
              {t('plugins.viewInErrors')}
            </button>
          </div>
          <p>
            {unownedGroups.length === 0
              ? t('plugins.unowned.beyondCap')
              : unownedGroups
                  .slice(0, 3)
                  .map((group) => `${groupTitle(group, t)} ${String(group.events)}`)
                  .join(' · ')}
          </p>
        </section>
      )}
    </>
  )
}
