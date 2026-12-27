/**
 * The Dependencies tab body: one purpose line, a versioned table grouped by
 * decision, a separately reported Environment, a prompt preview, and a sticky
 * footer with one secondary preview and one filled primary action. The page
 * appends one `/openspec-explore` prompt to the composer and changes no row
 * state; no colour is the only carrier of a condition.
 */

import { Button, Checkbox, Pill } from '@deepseek-ai/dsh-client-ui-primitives'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import type { PresenceFact } from '../host/check.ts'
import { validHttpsUrl } from '../host/version.ts'
import type { ComposerHandoff, HandoffAvailability } from './handoff.ts'
import {
  decisionDraft,
  defaultSelection,
  environmentRows,
  exploreLabel,
  explorePrompt,
  followUpsFor,
  GROUP_LABEL,
  groupedRows,
  isSelectable,
  isTableRow,
  refreshCommand,
  refreshStep,
  STATE_LABEL,
  shortCommit,
  tableRows,
  toggleSelection,
} from './plan.ts'
import type { StoreState } from './store.ts'
import { timestampText, type WireRow } from './wire.ts'

/** Translation function shape shared with the table and Environment views. */
export type Translate = (key: string, params?: Readonly<Record<string, unknown>>) => string

/** Props of the pure page body; the render tests drive this directly. */
export interface DependenciesViewProps {
  readonly t: Translate
  readonly snapshot: StoreState
  readonly availability: HandoffAvailability
  readonly handoff: ComposerHandoff
  readonly onCheck: () => void
}

function presenceText(presence: PresenceFact, t: Translate): string {
  if (presence.detail !== undefined) return presence.detail
  if (presence.state === 'installed' && presence.version !== undefined) {
    const source =
      presence.source === 'external' ? t('env.runtimeExternal') : t('env.runtimeManaged')
    return t('env.runtime', { version: presence.version, source })
  }
  if (presence.state === 'installed') {
    return presence.path === undefined
      ? t('presence.installed')
      : t('presence.installedAt', { path: presence.path })
  }
  if (presence.state === 'not-installed') return t('presence.notInstalled')
  return t('presence.unknown')
}

function nonSelectableReason(row: WireRow, t: Translate): string {
  switch (row.state) {
    case 'current':
      return t('reason.current')
    case 'decision':
      return t('reason.decision')
    case 'could-not-check':
      return t('reason.unknown')
    case 'unpinned':
      return t('reason.unpinned')
    case 'not-installed':
      return t('reason.notInstalled')
    case 'needs-attention':
      return t('reason.needsAttention')
    default:
      return t('reason.notSelectable')
  }
}

function displayCurrent(row: WireRow): string {
  if (row.current === null) return ''
  return row.shape === 'commit' ? shortCommit(row.current) : row.current
}

function envSubline(row: WireRow, t: Translate): string {
  if (row.shape === 'range') {
    return `${t('env.running', { version: row.current ?? '' })} · ${t('env.window', {
      range: row.range ?? '',
    })}`
  }
  const presence = row.presence
  if (presence?.detail !== undefined) {
    if (presence.state === 'installed' && presence.version !== undefined) {
      const source =
        presence.source === 'external' ? t('env.runtimeExternal') : t('env.runtimeManaged')
      const warning = presence.detail.includes('Update warning:')
        ? ` · ${t('env.runtimeWarning')}`
        : ''
      return `${t('env.runtime', { version: presence.version, source })}${warning}`
    }
    return presence.detail
  }
  if (presence?.state === 'installed' && presence.version !== undefined) {
    const source =
      presence.source === 'external' ? t('env.runtimeExternal') : t('env.runtimeManaged')
    return t('env.runtime', { version: presence.version, source })
  }
  if (presence?.state === 'installed') {
    return presence.path === undefined
      ? t('env.presenceFound')
      : t('env.presencePath', { path: presence.path })
  }
  const state = presence?.state ?? row.state
  if (state === 'not-installed') return t('env.presenceAbsent')
  if (state === 'could-not-check') return t('env.presenceUnknown')
  return t('env.presenceFound')
}

function StateWord(props: { readonly row: WireRow; readonly t: Translate }): ReactNode {
  return (
    <span className={`dsh-deps-stateword dsh-deps-stateword-${props.row.state}`}>
      <i className="dsh-deps-dot" aria-hidden="true" />
      {props.t(STATE_LABEL[props.row.state])}
    </span>
  )
}

interface RowDetailProps {
  readonly row: WireRow
  readonly t: Translate
  readonly availability: HandoffAvailability
  readonly onAssess: (button: HTMLButtonElement) => void
}

/** The detail fields shared by a table row and an Environment item. */
function RowDetail(props: RowDetailProps): ReactNode {
  const { row, t } = props
  const command = refreshCommand(row)
  const followUps = followUpsFor(row)
  return (
    <div className="dsh-deps-detail">
      <dl>
        <dt>{t('detail.result')}</dt>
        <dd>{row.detail}</dd>
        <dt>{t('detail.usedBy')}</dt>
        <dd>{row.usedBy}</dd>
        <dt>{t('detail.owner')}</dt>
        <dd>
          <code>{row.owner.document}</code>
          {row.owner.field === undefined ? null : ` — ${row.owner.field}`}
        </dd>
        <dt>{t('detail.package')}</dt>
        <dd>
          <code>{row.sourceLabel}</code>
        </dd>
        {row.presence === null ? null : (
          <>
            <dt>{t('detail.presence')}</dt>
            <dd>{presenceText(row.presence, t)}</dd>
          </>
        )}
        <dt>{t('detail.refresh')}</dt>
        <dd>
          {command === undefined ? (
            <span>{t('detail.refreshUnavailable')}</span>
          ) : (
            <code>{command}</code>
          )}
          <span className="dsh-deps-updateclass"> ({t(`class.${row.update.class}`)})</span>
        </dd>
        {followUps.length === 0 ? null : (
          <>
            <dt>{t('detail.followUp')}</dt>
            <dd>
              <ul>
                {followUps.map((step) => (
                  <li key={step}>{refreshStep(row, step)}</li>
                ))}
              </ul>
            </dd>
          </>
        )}
        {row.releaseUrl !== null && validHttpsUrl(row.releaseUrl) ? (
          <>
            <dt>{t('detail.release')}</dt>
            <dd>
              <a href={row.releaseUrl} target="_blank" rel="noreferrer noopener">
                {row.releaseUrl}
              </a>
            </dd>
          </>
        ) : null}
        <dt>{t('detail.risk')}</dt>
        <dd>{row.risk}</dd>
      </dl>
      {row.latestPrerelease ? <p className="dsh-deps-detailnote">{t('row.preTitle')}</p> : null}
      {isTableRow(row) && !isSelectable(row) ? (
        <p className="dsh-deps-detailreason">{nonSelectableReason(row, t)}</p>
      ) : null}
      {row.state === 'decision' && row.shape === 'release' ? (
        <div className="dsh-deps-assess">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!props.availability.available}
            onClick={(event) => {
              props.onAssess(event.currentTarget)
            }}
          >
            {t('row.assess')}
          </Button>
          {props.availability.available ? null : <p role="status">{props.availability.reason}</p>}
        </div>
      ) : null}
    </div>
  )
}

interface TableRowProps {
  readonly row: WireRow
  readonly selected: boolean
  readonly expanded: boolean
  readonly availability: HandoffAvailability
  readonly t: Translate
  readonly onSelect: (checked: boolean) => void
  readonly onExpand: () => void
  readonly onAssess: (button: HTMLButtonElement) => void
}

function TableRow(props: TableRowProps): ReactNode {
  const { row, t } = props
  const selectable = isSelectable(row)
  const detailsId = `dsh-deps-expand-${row.id}`
  return (
    <>
      <tr
        className="dsh-deps-row"
        data-state={row.state}
        data-selected={props.selected}
        data-id={row.id}
      >
        <td className="dsh-deps-cell dsh-deps-cell-check">
          {selectable ? (
            <Checkbox
              checked={props.selected}
              className="dsh-deps-check"
              label={t('row.select', { name: row.name })}
              onChange={props.onSelect}
            />
          ) : (
            <span className="dsh-deps-na" aria-hidden="true">
              —
            </span>
          )}
        </td>
        <td className="dsh-deps-cell dsh-deps-cell-name">
          <button
            type="button"
            className="dsh-deps-rowtoggle"
            title={row.sourceLabel}
            aria-expanded={props.expanded}
            aria-controls={detailsId}
            onClick={props.onExpand}
          >
            <span className="dsh-deps-chev" aria-hidden="true">
              ›
            </span>
            <span className="dsh-deps-nametext">
              <span className="dsh-deps-name" title={row.name}>
                {row.name}
              </span>
              <code className="dsh-deps-pkg" title={row.sourceLabel}>
                {row.sourceLabel}
              </code>
              <span className="dsh-deps-sr">
                <StateWord row={row} t={t} />
              </span>
            </span>
            <span className="dsh-deps-rowmeta">
              <Pill
                className="dsh-deps-usedby"
                title={`${t('detail.owner')}: ${row.owner.document}`}
              >
                {row.usedBy}
              </Pill>
            </span>
          </button>
        </td>
        <td className="dsh-deps-cell dsh-deps-cell-used">
          <Pill className="dsh-deps-usedby" title={`${t('detail.owner')}: ${row.owner.document}`}>
            {row.usedBy}
          </Pill>
        </td>
        <td className="dsh-deps-cell dsh-deps-cell-version">
          <code className="dsh-deps-current" title={row.current ?? ''}>
            {displayCurrent(row)}
          </code>
        </td>
        <td className="dsh-deps-cell dsh-deps-cell-version">
          {row.latest === null ? (
            <span className="dsh-deps-muted">{t('row.latestUnavailable')}</span>
          ) : (
            <span className="dsh-deps-latest">
              <code title={row.latest}>{row.latest}</code>
              {row.latestPrerelease ? (
                <span className="dsh-deps-pre" title={t('row.preTitle')}>
                  {t('row.pre')}
                </span>
              ) : null}
            </span>
          )}
        </td>
      </tr>
      {props.expanded ? (
        <tr className="dsh-deps-detailrow" id={detailsId}>
          <td colSpan={5}>
            <RowDetail
              row={row}
              t={t}
              availability={props.availability}
              onAssess={props.onAssess}
            />
          </td>
        </tr>
      ) : null}
    </>
  )
}

interface EnvironmentItemProps {
  readonly row: WireRow
  readonly expanded: boolean
  readonly availability: HandoffAvailability
  readonly t: Translate
  readonly onExpand: () => void
  readonly onAssess: (button: HTMLButtonElement) => void
}

function EnvironmentItem(props: EnvironmentItemProps): ReactNode {
  const { row, t } = props
  const detailsId = `dsh-deps-env-detail-${row.id}`
  return (
    <div className="dsh-deps-envitem" data-state={row.state}>
      <button
        type="button"
        className="dsh-deps-envtoggle"
        aria-expanded={props.expanded}
        aria-controls={detailsId}
        onClick={props.onExpand}
      >
        <span className="dsh-deps-envmain">
          <span className="dsh-deps-name" title={row.name}>
            {row.name}
          </span>
          <Pill className="dsh-deps-usedby">{row.usedBy}</Pill>
        </span>
        <StateWord row={row} t={t} />
        <span className="dsh-deps-envsub">{envSubline(row, t)}</span>
      </button>
      {props.expanded ? (
        <div className="dsh-deps-envdetail" id={detailsId}>
          <RowDetail row={row} t={t} availability={props.availability} onAssess={props.onAssess} />
        </div>
      ) : null}
    </div>
  )
}

/**
 * Pure page body. All state-changing controls are native buttons or inputs, so
 * Enter/Space works everywhere a mouse does; every state also appears as text.
 */
export function DependenciesView(props: DependenciesViewProps): ReactNode {
  const { t, snapshot } = props
  const rows = snapshot.data?.rows ?? []
  const [selectionState, setSelectionState] = useState<ReadonlySet<string> | null>(null)
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())
  const [previewOpen, setPreviewOpen] = useState(false)
  const [handedOff, setHandedOff] = useState<number | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const promptRef = useRef<HTMLPreElement | null>(null)
  const copyRef = useRef<HTMLButtonElement | null>(null)

  // Opening the preview moves focus to Copy; the disclosure sits after the
  // preview in DOM order, so plain Tab would skip the newly shown action.
  useEffect(() => {
    if (previewOpen) copyRef.current?.focus()
  }, [previewOpen])

  const chosen = selectionState ?? defaultSelection(rows)
  const selected = new Set(
    [...chosen].filter((id) => rows.some((row) => row.id === id && isSelectable(row))),
  )
  const count = selected.size
  const selectableRows = rows.filter(isSelectable)
  const allSelected = selectableRows.length > 0 && count === selectableRows.length
  const mixed = count > 0 && !allSelected
  const updates = defaultSelection(rows).size
  const unchecked = rows.filter((row) => row.state === 'could-not-check').length
  const prompt = count === 0 ? null : explorePrompt(rows, selected)
  const versioned = tableRows(rows)
  const environment = environmentRows(rows)
  const missing = environment.filter((row) => row.state === 'not-installed').length

  const toggleRow = (id: string, checked: boolean): void => {
    setSelectionState((previous) =>
      toggleSelection(rows, previous ?? defaultSelection(rows), id, checked),
    )
  }

  const toggleExpanded = (id: string): void => {
    setExpanded((previous) => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const deliver = (): void => {
    if (prompt === null) {
      setNotice(t('reason.noSelection'))
      return
    }
    if (!props.availability.available) {
      setNotice(props.availability.reason)
      return
    }
    const begun = props.handoff.begin()
    if (!begun.ok) {
      setNotice(begun.reason)
      return
    }
    const result = props.handoff.write(prompt.text, begun.token)
    if (!result.ok) {
      // A failed attempt must not keep its token: reopening the same session
      // would otherwise be refused as "changed" on the next prompt.
      props.handoff.cancel(begun.token)
      setNotice(result.reason)
      return
    }
    setHandedOff(prompt.count)
    setNotice(null)
  }

  const assess = (row: WireRow): void => {
    const text = decisionDraft(row)
    if (text === undefined) {
      setNotice(t('notice.assessUnavailable'))
      return
    }
    if (!props.availability.available) {
      setNotice(props.availability.reason)
      return
    }
    const begun = props.handoff.begin()
    if (!begun.ok) {
      setNotice(begun.reason)
      return
    }
    const result = props.handoff.write(text, begun.token)
    if (!result.ok) {
      props.handoff.cancel(begun.token)
      setNotice(result.reason)
      return
    }
    setNotice(t('notice.assessWritten'))
  }

  const copyPrompt = (): void => {
    if (prompt === null) return
    const clipboard = globalThis.navigator?.clipboard
    const fallback = (): void => {
      const node = promptRef.current
      // The Clipboard API is unavailable: select the preview text so the
      // stated Ctrl+C next action can copy it.
      if (node !== null && typeof document !== 'undefined' && typeof getSelection === 'function') {
        const range = document.createRange()
        range.selectNodeContents(node)
        const selection = getSelection()
        if (selection !== null) {
          selection.removeAllRanges()
          selection.addRange(range)
        }
      }
      node?.focus?.()
      setNotice(t('notice.copyUnavailable'))
    }
    if (clipboard === undefined) {
      fallback()
      return
    }
    void clipboard.writeText(prompt.text).then(
      () => {
        setNotice(t('notice.copied'))
      },
      () => {
        fallback()
      },
    )
  }

  const checkedAt = snapshot.data?.checkedAt ?? null
  const meta =
    snapshot.data === null || checkedAt === null
      ? t('meta.noCheck')
      : [
          t('meta.checked', { time: timestampText(checkedAt) }),
          t(updates === 1 ? 'meta.updateOne' : 'meta.updates', { count: updates }),
          t(unchecked === 1 ? 'meta.uncheckedOne' : 'meta.unchecked', { count: unchecked }),
        ].join(' · ')

  let body: ReactNode
  if (snapshot.phase === 'loading' && snapshot.data === null) {
    body = (
      <div className="dsh-deps-state" role="status">
        <p className="dsh-deps-state-title">{t('state.loading')}</p>
        <p className="dsh-deps-state-hint">{t('state.loadingNext')}</p>
      </div>
    )
  } else if (snapshot.data === null) {
    body = (
      <div className="dsh-deps-state" role="alert">
        <p className="dsh-deps-state-title">{t('state.error')}</p>
        {snapshot.error === null ? null : <p className="dsh-deps-state-hint">{snapshot.error}</p>}
        <Button type="button" variant="outline" size="sm" onClick={props.onCheck}>
          {t('action.retry')}
        </Button>
      </div>
    )
  } else if (rows.length === 0) {
    body = (
      <div className="dsh-deps-state" role="status">
        <p className="dsh-deps-state-title">{t('state.empty')}</p>
        <p className="dsh-deps-state-hint">{t('state.emptyNext')}</p>
      </div>
    )
  } else {
    body = (
      <>
        {versioned.length === 0 ? null : (
          <div className="dsh-deps-tablewrap">
            <table className="dsh-deps-table">
              <thead>
                <tr>
                  <th className="dsh-deps-cell dsh-deps-cell-check" scope="col">
                    <span
                      className="dsh-deps-selectall"
                      data-mixed={mixed}
                      ref={(node) => {
                        if (node === null) return
                        const input = (
                          node as { querySelector?: (selector: string) => unknown }
                        ).querySelector?.('input[type="checkbox"]')
                        if (input !== undefined && input !== null) {
                          ;(input as { indeterminate: boolean }).indeterminate = mixed
                        }
                      }}
                    >
                      <Checkbox
                        checked={allSelected}
                        disabled={selectableRows.length === 0}
                        label={t('table.selectAll')}
                        onChange={(checked) => {
                          setSelectionState(checked ? defaultSelection(rows) : new Set())
                        }}
                      />
                    </span>
                  </th>
                  <th className="dsh-deps-cell dsh-deps-cell-name" scope="col">
                    {t('table.name')}
                  </th>
                  <th className="dsh-deps-cell dsh-deps-cell-used" scope="col">
                    {t('table.usedBy')}
                  </th>
                  <th className="dsh-deps-cell dsh-deps-cell-version" scope="col">
                    {t('table.current')}
                  </th>
                  <th className="dsh-deps-cell dsh-deps-cell-version" scope="col">
                    {t('table.latest')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {groupedRows(versioned).map((group) => (
                  <GroupRows
                    key={group.group}
                    group={group}
                    selected={selected}
                    expanded={expanded}
                    availability={props.availability}
                    t={t}
                    onSelect={toggleRow}
                    onExpand={toggleExpanded}
                    onAssess={assess}
                  />
                ))}
              </tbody>
            </table>
          </div>
        )}
        {environment.length === 0 ? null : (
          <section className="dsh-deps-env" aria-label={t('env.title')}>
            <div className="dsh-deps-envhead">
              <h3>{t('env.title')}</h3>
              <span>{t('env.note', { count: missing })}</span>
            </div>
            <div className="dsh-deps-envgrid">
              {environment.map((row) => (
                <EnvironmentItem
                  key={row.id}
                  row={row}
                  expanded={expanded.has(row.id)}
                  availability={props.availability}
                  t={t}
                  onExpand={() => {
                    toggleExpanded(row.id)
                  }}
                  onAssess={() => {
                    assess(row)
                  }}
                />
              ))}
            </div>
          </section>
        )}
      </>
    )
  }

  const reason = !props.availability.available
    ? props.availability.reason
    : snapshot.data === null
      ? t(snapshot.checking ? 'reason.checking' : 'reason.noCheck')
      : count === 0
        ? t('reason.noSelection')
        : ''
  const note =
    reason !== ''
      ? null
      : handedOff === null
        ? t('footer.note')
        : t('handoff.added', { count: handedOff })

  return (
    <div className="dsh-deps">
      <style>{PAGE_CSS}</style>
      <header className="dsh-deps-head">
        <div className="dsh-deps-heading">
          <p className="dsh-deps-purpose">{t('purpose')}</p>
          <p className="dsh-deps-meta" role="status">
            {meta}
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={props.onCheck}
          disabled={snapshot.checking}
        >
          {snapshot.checking ? t('action.checking') : t('action.check')}
        </Button>
      </header>
      {snapshot.data?.lastAttemptFailed === true ? (
        <p className="dsh-deps-banner" role="status">
          {t('state.attemptFailed')}
        </p>
      ) : null}
      {snapshot.data?.previous === null || snapshot.data?.previous === undefined ? null : (
        <p className="dsh-deps-meta" role="status">
          {t('meta.previous', { time: timestampText(snapshot.data.previous.checkedAt) })}
        </p>
      )}
      {snapshot.checking && snapshot.data !== null ? (
        <p className="dsh-deps-banner dsh-deps-banner-quiet" role="status">
          {t('state.rechecking')}
        </p>
      ) : null}
      {snapshot.data?.degraded === true ? (
        <div className="dsh-deps-banner dsh-deps-banner-alert" role="status">
          <p>{t('state.degraded')}</p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={props.onCheck}
            disabled={snapshot.checking}
          >
            {t('action.retry')}
          </Button>
        </div>
      ) : null}
      {unchecked > 0 && snapshot.data !== null && snapshot.data.degraded === false ? (
        <p className="dsh-deps-banner dsh-deps-banner-quiet" role="status">
          {t(unchecked === 1 ? 'state.partialOne' : 'state.partial', { count: unchecked })}
        </p>
      ) : null}
      {snapshot.error !== null && snapshot.data !== null ? (
        <p className="dsh-deps-banner dsh-deps-banner-alert" role="alert">
          {snapshot.error}
        </p>
      ) : null}
      <div className="dsh-deps-scroll">{body}</div>
      {previewOpen ? (
        <section className="dsh-deps-prompt" id="dsh-deps-prompt" aria-label={t('prompt.title')}>
          <div className="dsh-deps-prompthead">
            <h3>{t('prompt.title')}</h3>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              ref={copyRef}
              disabled={prompt === null}
              onClick={copyPrompt}
            >
              {t('prompt.copy')}
            </Button>
          </div>
          <pre className="dsh-deps-prompttext" tabIndex={-1} ref={promptRef}>
            {prompt?.text ?? t('prompt.empty')}
          </pre>
        </section>
      ) : null}
      <footer className="dsh-deps-footer">
        <div className="dsh-deps-footermeta">
          <p className="dsh-deps-footercount" role="status">
            {t('footer.selected', { selected: count, total: selectableRows.length })}
          </p>
          {reason === '' ? null : (
            <p role="status" className="dsh-deps-footerreason">
              {reason}
            </p>
          )}
          {note === null ? null : (
            <p role="status" className="dsh-deps-footernote">
              {note}
            </p>
          )}
          {notice === null ? null : (
            <p role="status" className="dsh-deps-notice">
              {notice}
            </p>
          )}
        </div>
        <div className="dsh-deps-footeractions">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-expanded={previewOpen}
            aria-controls="dsh-deps-prompt"
            onClick={() => {
              setPreviewOpen((open) => !open)
            }}
          >
            {previewOpen ? t('prompt.hide') : t('prompt.preview')}
          </Button>
          <Button
            type="button"
            variant="primary"
            className="dsh-deps-primary"
            disabled={count === 0 || !props.availability.available || snapshot.data === null}
            onClick={deliver}
          >
            {exploreLabel(count)}
          </Button>
        </div>
      </footer>
    </div>
  )
}

interface GroupRowsProps {
  readonly group: ReturnType<typeof groupedRows>[number]
  readonly selected: ReadonlySet<string>
  readonly expanded: ReadonlySet<string>
  readonly availability: HandoffAvailability
  readonly t: Translate
  readonly onSelect: (id: string, checked: boolean) => void
  readonly onExpand: (id: string) => void
  readonly onAssess: (row: WireRow) => void
}

function GroupRows(props: GroupRowsProps): ReactNode {
  const { group, t } = props
  return (
    <>
      <tr className="dsh-deps-grouprow" data-group={group.group}>
        <th className="dsh-deps-cell" colSpan={5} scope="colgroup">
          <span>{t(GROUP_LABEL[group.group])}</span>
          <span className="dsh-deps-count">{group.rows.length}</span>
        </th>
      </tr>
      {group.rows.map((row) => (
        <TableRow
          key={row.id}
          row={row}
          selected={props.selected.has(row.id)}
          expanded={props.expanded.has(row.id)}
          availability={props.availability}
          t={t}
          onSelect={(checked) => {
            props.onSelect(row.id, checked)
          }}
          onExpand={() => {
            props.onExpand(row.id)
          }}
          onAssess={() => {
            props.onAssess(row)
          }}
        />
      ))}
    </>
  )
}

/** Styles are page-owned so the right-sidebar shell keeps its own layout. */
export const PAGE_CSS = `
.dsh-deps {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-height: 0;
  width: 100%;
  container-type: inline-size;
  color: var(--dsw-alias-label-primary);
}
.dsh-deps :is(button, a, input, pre):focus-visible {
  outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 2px;
}
.dsh-deps-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; padding: 10px 12px 8px; }
.dsh-deps-heading { min-width: 0; }
.dsh-deps-purpose { margin: 0; max-width: 72ch; color: var(--dsw-alias-label-secondary); font-size: 13px; line-height: 19px; }
.dsh-deps-meta { margin: 4px 0 0; color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 18px; }
.dsh-deps-scroll { flex: 1 1 auto; overflow: auto; min-height: 0; padding: 0 12px; }
.dsh-deps-tablewrap { border: 1px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-lg); overflow: auto; max-height: 100%; }
.dsh-deps-table { width: 100%; border-collapse: separate; border-spacing: 0; font-size: 12px; }
.dsh-deps-table thead th { position: sticky; top: 0; z-index: 1; padding: 7px 8px; border-bottom: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-tertiary); font-size: 11px; font-weight: 600; letter-spacing: 0.03em; text-align: left; text-transform: uppercase; }
.dsh-deps-cell { padding: 7px 8px; vertical-align: middle; }
.dsh-deps-cell-check { width: 32px; padding: 0; text-align: center; }
.dsh-deps-table thead th.dsh-deps-cell-check { padding: 7px 0; text-align: center; }
.dsh-deps-cell-check label { position: relative; }
/* Checkbox renders its label as visible text; the column shows the box only, so hide the name from layout but keep it for screen readers. */
.dsh-deps-cell-check label > span, .dsh-deps-sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.dsh-deps-cell-name { min-width: 0; }
.dsh-deps-cell-used { width: 112px; }
.dsh-deps-cell-version { width: 104px; }
.dsh-deps-grouprow th { padding: 9px 8px 5px; border-bottom: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-secondary); font-size: 11px; font-weight: 600; letter-spacing: 0.04em; text-align: left; text-transform: uppercase; }
.dsh-deps-grouprow .dsh-deps-count { margin-left: 8px; color: var(--dsw-alias-label-tertiary); letter-spacing: 0; }
.dsh-deps-row > td { border-bottom: 1px solid var(--dsw-alias-border-l2); }
.dsh-deps-row[data-selected="true"] > td { background: var(--dsw-alias-bg-layer-2); }
.dsh-deps-rowtoggle { display: grid; grid-template-columns: 14px minmax(0, 1fr); grid-template-rows: auto auto; align-items: center; column-gap: 6px; width: 100%; padding: 0; border: 0; background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; }
.dsh-deps-chev { grid-column: 1; grid-row: 1; color: var(--dsw-alias-label-tertiary); font-size: 14px; line-height: 1; transition: transform 120ms ease; }
.dsh-deps-rowtoggle[aria-expanded="true"] .dsh-deps-chev { transform: rotate(90deg); }
.dsh-deps-nametext { grid-column: 2; grid-row: 1; display: flex; align-items: baseline; gap: 8px; min-width: 0; }
.dsh-deps-name { flex: 0 1 auto; min-width: 0; overflow: hidden; font-size: 13px; font-weight: 600; line-height: 18px; text-overflow: ellipsis; white-space: nowrap; }
/* The package collapses before the name does, so the dependency name is what a narrow row keeps. */
.dsh-deps-pkg { flex: 0 1000 auto; min-width: 0; overflow: hidden; color: var(--dsw-alias-label-tertiary); font-family: var(--dsw-font-markdown-code-font-family, ui-monospace, SFMono-Regular, Consolas, monospace); font-size: 11px; line-height: 16px; text-overflow: ellipsis; white-space: nowrap; }
.dsh-deps-rowmeta { display: none; }
.dsh-deps-usedby { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11px; }
.dsh-deps-cell-version code, .dsh-deps-latest code { font-family: var(--dsw-font-markdown-code-font-family, ui-monospace, SFMono-Regular, Consolas, monospace); font-size: 11px; }
.dsh-deps-latest { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 4px; min-width: 0; }
/* The installed version is the state cue: red when a newer release exists, green when current, orange when a decision is needed. */
.dsh-deps-row[data-state="update"] .dsh-deps-current { color: var(--dsw-alias-state-error-primary); }
.dsh-deps-row[data-state="current"] .dsh-deps-current, .dsh-deps-row[data-state="installed"] .dsh-deps-current { color: var(--dsw-alias-state-success-primary); }
.dsh-deps-row[data-state="decision"] .dsh-deps-current, .dsh-deps-row[data-state="needs-attention"] .dsh-deps-current, .dsh-deps-row[data-state="unpinned"] .dsh-deps-current, .dsh-deps-row[data-state="not-installed"] .dsh-deps-current { color: var(--dsw-alias-state-warn-primary); }
.dsh-deps-latest code { white-space: nowrap; }
.dsh-deps-pre { padding: 0 4px; border: 1px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-sm); color: var(--dsw-alias-label-secondary); font-size: 10px; font-weight: 600; text-transform: uppercase; }
.dsh-deps-muted, .dsh-deps-na { color: var(--dsw-alias-label-tertiary); }
.dsh-deps-stateword { display: inline-flex; align-items: center; gap: 5px; font-size: 11px; line-height: 16px; }
.dsh-deps-dot { display: block; flex: none; width: 5px; height: 5px; border-radius: 50%; background: currentColor; }
.dsh-deps-stateword-update { color: var(--dsw-alias-state-error-primary); }
.dsh-deps-stateword-current, .dsh-deps-stateword-installed { color: var(--dsw-alias-state-success-primary); }
.dsh-deps-stateword-decision, .dsh-deps-stateword-needs-attention, .dsh-deps-stateword-unpinned, .dsh-deps-stateword-not-installed { color: var(--dsw-alias-state-warn-primary); }
.dsh-deps-stateword-could-not-check { color: var(--dsw-alias-label-tertiary); }
.dsh-deps-detailrow > td { padding: 0; border-bottom: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-base); }
.dsh-deps-detail { padding: 10px 12px; font-size: 12px; line-height: 18px; }
.dsh-deps-detail dl { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 4px 14px; margin: 0; }
.dsh-deps-detail dt { color: var(--dsw-alias-label-tertiary); }
.dsh-deps-detail dd { margin: 0; min-width: 0; }
.dsh-deps-detail code { overflow-wrap: anywhere; font-family: var(--dsw-font-markdown-code-font-family, ui-monospace, SFMono-Regular, Consolas, monospace); }
.dsh-deps-detail ul { margin: 0; padding-left: 18px; }
.dsh-deps-detail a { color: var(--dsw-alias-link); overflow-wrap: anywhere; }
.dsh-deps-updateclass { color: var(--dsw-alias-label-tertiary); }
.dsh-deps-detailnote, .dsh-deps-detailreason { margin: 6px 0 0; color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 18px; }
.dsh-deps-assess { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin-top: 10px; }
.dsh-deps-assess p { margin: 0; color: var(--dsw-alias-label-tertiary); }
.dsh-deps-env { margin: 16px 0; }
.dsh-deps-envhead { display: flex; align-items: baseline; gap: 8px; margin-bottom: 8px; }
.dsh-deps-envhead h3 { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; }
.dsh-deps-envhead span { color: var(--dsw-alias-label-tertiary); font-size: 11px; }
.dsh-deps-envgrid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 6px; }
.dsh-deps-envitem { border: 1px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-md); background: var(--dsw-alias-bg-layer-1); }
.dsh-deps-envtoggle { display: grid; grid-template-columns: minmax(0, 1fr) auto; grid-template-rows: auto auto; align-items: center; gap: 2px 8px; width: 100%; padding: 7px 9px; border: 0; background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; }
.dsh-deps-envmain { display: flex; align-items: center; gap: 6px; min-width: 0; }
.dsh-deps-envsub { grid-column: 1 / -1; color: var(--dsw-alias-label-tertiary); font-size: 11px; line-height: 16px; overflow-wrap: anywhere; }
.dsh-deps-envsub code { font-family: var(--dsw-font-markdown-code-font-family, ui-monospace, SFMono-Regular, Consolas, monospace); }
.dsh-deps-envdetail { border-top: 1px solid var(--dsw-alias-border-l2); }
.dsh-deps-state { display: flex; flex-direction: column; align-items: flex-start; gap: 8px; padding: 32px 0; }
.dsh-deps-state p { margin: 0; }
.dsh-deps-state-title { font-size: 14px; font-weight: 600; }
.dsh-deps-state-hint { color: var(--dsw-alias-label-secondary); font-size: 13px; }
.dsh-deps-banner { margin: 0 12px 8px; padding: 7px 9px; border: 1px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-md); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px; }
.dsh-deps-banner p { margin: 0 0 6px; }
.dsh-deps-banner-quiet { color: var(--dsw-alias-label-tertiary); }
.dsh-deps-banner-alert { border-color: var(--dsw-alias-state-warn-primary); color: var(--dsw-alias-state-warn-label); }
.dsh-deps-prompt { margin: 0 12px 8px; border: 1px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-lg); background: var(--dsw-alias-bg-layer-1); padding: 8px 10px; }
.dsh-deps-prompthead { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.dsh-deps-prompthead h3 { margin: 0; font-size: 13px; }
.dsh-deps-prompttext { margin: 8px 0 0; padding: 10px; border-radius: var(--dsw-radius-md); background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); font-family: var(--dsw-font-markdown-code-font-family, ui-monospace, SFMono-Regular, Consolas, monospace); font-size: 12px; line-height: 18px; overflow: auto; white-space: pre-wrap; }
.dsh-deps-footer { position: sticky; bottom: 0; z-index: 1; display: flex; align-items: flex-end; justify-content: space-between; gap: 12px; padding: 10px 12px; border-top: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-1); }
.dsh-deps-footermeta { min-width: 0; }
.dsh-deps-footermeta p { margin: 0; }
.dsh-deps-footercount { font-size: 13px; font-weight: 600; line-height: 20px; }
.dsh-deps-footerreason, .dsh-deps-notice, .dsh-deps-footernote { margin-top: 2px; color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 18px; }
.dsh-deps-footeractions { display: flex; align-items: center; gap: 8px; flex: none; }
@container (width <= 560px) {
  .dsh-deps-head { flex-direction: column; }
  .dsh-deps-scroll { padding: 0 8px; }
  .dsh-deps-cell-used { display: none; }
  .dsh-deps-cell-version { width: 86px; }
  .dsh-deps-rowmeta { display: flex; grid-column: 2; grid-row: 2; align-items: center; gap: 6px; min-width: 0; margin-top: 2px; }
  .dsh-deps-pkg { display: none; }
  .dsh-deps-envgrid { grid-template-columns: minmax(0, 1fr); }
  .dsh-deps-footer { flex-direction: column; align-items: stretch; }
  .dsh-deps-footeractions { justify-content: flex-end; }
  .dsh-deps-banner, .dsh-deps-prompt { margin-left: 8px; margin-right: 8px; }
}
`
