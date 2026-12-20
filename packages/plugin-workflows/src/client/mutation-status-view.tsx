import type { ReactNode } from 'react'
import type { MutationStatusProjection } from '../shared/mutation-status.ts'
import type { Translate } from './panel.tsx'

const CANCEL_KEYS: Readonly<Record<MutationStatusProjection['cancelAvailability'], string>> = {
  request: 'mutation.cancel.request',
  run: 'mutation.cancel.run',
  none: 'mutation.cancel.none',
}

function elapsedText(milliseconds: number): string {
  const seconds = Math.max(0, Math.round(milliseconds / 1000))
  if (seconds < 60) return `${String(seconds)}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${String(minutes)}m ${String(seconds % 60)}s`
  return `${String(Math.floor(minutes / 60))}h ${String(minutes % 60)}m`
}

/**
 * One mutation's truthful phase, waiting reason, elapsed time, and cancellation
 * path. A pending request never renders as durable; a terminal one offers no
 * cancellation.
 */
export function MutationStatusView(props: {
  readonly projection: MutationStatusProjection
  readonly t: Translate
}): ReactNode {
  const { projection, t } = props
  const waiting = projection.waitingReasonKey
  const elapsed = projection.elapsedMs === undefined ? undefined : elapsedText(projection.elapsedMs)
  return (
    <div
      className="dsh-wf-mutation"
      data-mutation={projection.requestId}
      data-operation={projection.operation}
      data-status={projection.status}
      data-phase={projection.phase}
      data-durable={projection.durable ? 'true' : 'false'}
      data-pending={projection.pending ? 'true' : 'false'}
      data-cancel={projection.cancelAvailability}
    >
      <span className="dsh-wf-mutation-phase">{t(projection.phaseKey)}</span>
      {waiting === undefined ? null : (
        <span className="dsh-wf-muted" data-waiting={waiting}>
          {t(waiting)}
        </span>
      )}
      {elapsed === undefined ? null : (
        <span className="dsh-wf-time" data-elapsed={elapsed}>
          {elapsed}
        </span>
      )}
      {projection.reason === undefined ? null : (
        <span className="dsh-wf-error" data-reason>
          {projection.reason}
        </span>
      )}
      <span className="dsh-wf-muted" data-cancel-availability={projection.cancelAvailability}>
        {t(CANCEL_KEYS[projection.cancelAvailability])}
      </span>
    </div>
  )
}
