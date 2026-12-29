// @ts-nocheck
/** Top-level remote PC group row, using the stock Workspace row slots and tokens. */
import clsx from 'clsx'
import {
  IconTriangleRightFillRegular,
  Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { RemotePcView } from '../runtime.ts'
import rcss from '../stock/rows/Rows.module.css'
import css from './PcRow.module.css'

function contactText(lastContact: number | null, t: (key: string, params?: Record<string, unknown>) => string): string {
  if (lastContact === null) return t('no contact yet')
  try {
    return new Date(lastContact).toLocaleString()
  } catch {
    return new Date(lastContact).toISOString()
  }
}

function PcIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="1.8" y="2.8" width="12.4" height="8.2" rx="1.4" stroke="currentColor" strokeWidth="1.2" />
      <path d="M5.4 13.2h5.2M8 11v2.2" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
    </svg>
  )
}

export function PcGroupRow({
  pc,
  expanded,
  t,
  dragging = false,
  onToggle,
  onDragStart,
  onDragEnd,
  onReorderKey,
}: {
  readonly pc: RemotePcView
  readonly expanded: boolean
  readonly t: (key: string, params?: Record<string, unknown>) => string
  readonly dragging?: boolean
  readonly onToggle: () => void
  readonly onDragStart: (event: any) => void
  readonly onDragEnd: () => void
  readonly onReorderKey: (delta: -1 | 1) => void
}) {
  const status = pc.reachable ? t('Online') : t('Offline')
  const statusTooltip = t('{label}: {status} · last contact {time}', {
    label: pc.label,
    status,
    time: contactText(pc.lastContact, t),
  })
  const reorderHint = t('Reorder {label} with Alt+Arrow Up or Down', { label: pc.label })
  return (
    <div
      className={clsx(rcss.projectRow, css.pcRow, dragging && rcss.dragPreview)}
      data-row-key={`pc:${pc.nodeId}`}
      data-ra-pc-group={pc.nodeId}
      role="treeitem"
      aria-expanded={expanded}
      aria-label={`${statusTooltip}. ${reorderHint}`}
      title={statusTooltip}
      tabIndex={0}
      draggable
      onClick={onToggle}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          onToggle()
          return
        }
        if (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
          event.preventDefault()
          event.stopPropagation()
          onReorderKey(event.key === 'ArrowUp' ? -1 : 1)
        }
      }}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
    >
      <span className={clsx(rcss.slot, css.pcChevron)}>
        <IconTriangleRightFillRegular className={clsx(rcss.arrow, expanded && rcss.arrowOpen)} />
      </span>
      <span className={clsx(rcss.slot, css.pcIcon)}>
        <PcIcon />
      </span>
      <span className={rcss.projectText}>
        <span className={rcss.title}>{pc.label}</span>
      </span>
      {pc.role === undefined || pc.role === '' ? null : <span className={css.role}>{t(pc.role)}</span>}
      <Tooltip label={statusTooltip} side="bottom" align="end" delayMs={500} portal>
        <span className={css.status}>
          <span
            className={clsx(css.dot, !pc.reachable && css.dotOffline)}
            aria-hidden="true"
          />
          {status.toLowerCase()}
        </span>
      </Tooltip>
    </div>
  )
}
