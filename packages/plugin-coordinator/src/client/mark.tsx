import { IconUsersOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { type ReactNode, useCallback, useSyncExternalStore } from 'react'
import type { CoordinatorLookup } from './store.ts'

/**
 * The `sidebar.session.row.leading` occupant: one quiet users icon for a
 * current coordinator Session, and nothing for every other row. The shell owns
 * the running spinner (it replaces the whole leading seat while the Session
 * works) and the ordinary state dot, so this mark never duplicates them.
 */

export type Translate = (key: string) => string

/** 14 px glyph inside the shell's existing 16 px leading cell. */
const MARK_CSS = `
.dsh-coordinator-mark { display: inline-flex; align-items: center; justify-content: center; width: 14px; height: 14px; flex: none; color: var(--dsw-alias-label-tertiary); }
`

export interface CoordinatorMarkProps {
  /** The Session this row shows; absent on a row without an identity. */
  readonly sessionId?: string
  readonly lookup: CoordinatorLookup
  readonly t: Translate
}

/** The coordinator row mark, present only for a current coordinator Session. */
export function CoordinatorMark({ sessionId, lookup, t }: CoordinatorMarkProps): ReactNode {
  const subscribe = useCallback(
    (listener: () => void) =>
      sessionId === undefined ? () => undefined : lookup.subscribe(sessionId, listener),
    [lookup, sessionId],
  )
  const getSnapshot = useCallback(() => lookup.isCoordinator(sessionId), [lookup, sessionId])
  const coordinator = useSyncExternalStore(subscribe, getSnapshot)
  if (!coordinator) return null
  const label = t('mark.label')
  return (
    <span
      className="dsh-coordinator-mark"
      data-coordinator-mark=""
      role="img"
      aria-label={label}
      title={label}
    >
      <style>{MARK_CSS}</style>
      <IconUsersOutlineRegular size={14} />
    </span>
  )
}
