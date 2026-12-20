import type { ReactNode } from 'react'
import {
  projectMutationStatus,
  type WorkflowsMutationReceiptView,
} from '../host/mutation-status.ts'
import { MutationStatusView } from './mutation-status-view.tsx'
import type { Translate } from './panel.tsx'

/**
 * The session's compact mutation receipts. Empty renders nothing; pending rows
 * show live elapsed time counted from the client's first observation.
 */
export function MutationReceiptsSection(props: {
  readonly receipts: readonly WorkflowsMutationReceiptView[]
  readonly startedAt?: Readonly<Record<string, number>>
  readonly now?: number
  readonly t: Translate
}): ReactNode {
  const { receipts, t } = props
  if (receipts.length === 0) return null
  const now = props.now ?? Date.now()
  return (
    <section
      className="dsh-wf-section dsh-wf-mutations"
      data-section="mutations"
      aria-label={t('mutation.heading')}
    >
      <h3 className="dsh-wf-heading">{t('mutation.heading')}</h3>
      {receipts.map((receipt) => {
        const startedAt = props.startedAt?.[receipt.requestId]
        return (
          <MutationStatusView
            key={receipt.requestId}
            projection={projectMutationStatus(
              receipt,
              typeof startedAt === 'number' ? { startedAt, now } : undefined,
            )}
            t={t}
          />
        )
      })}
    </section>
  )
}
