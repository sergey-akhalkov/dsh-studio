/** System-browser handoff and focus restoration helpers for Hindsight Settings. */

export interface BrowserOpenResult {
  readonly opened: boolean
  readonly reason?: string
}

export function openHindsightOwnerPage(
  url: string,
  windowImpl: Pick<Window, 'open'> | undefined = typeof window === 'undefined' ? undefined : window,
): BrowserOpenResult {
  if (windowImpl === undefined || typeof windowImpl.open !== 'function') {
    return {
      opened: false,
      reason: 'The system browser is unavailable. Open the verification link manually or retry.',
    }
  }
  try {
    const opened = windowImpl.open(url, '_blank', 'noopener,noreferrer')
    if (opened === null) {
      const desktop = (globalThis as { dshDesktop?: unknown }).dshDesktop
      if (desktop === undefined) {
        return {
          opened: false,
          reason:
            'The system browser could not be opened. Open the verification link manually or retry.',
        }
      }
      return { opened: true }
    }
    try {
      opened.opener = null
    } catch {
      // Some browsers expose a read-only opener; noopener already isolates the page.
    }
    return { opened: true }
  } catch {
    return {
      opened: false,
      reason:
        'The system browser could not be opened. Open the verification link manually or retry.',
    }
  }
}

export interface FocusRestorer {
  restore(): void
}

export function captureFocusRestorer(
  documentImpl: Document | undefined = typeof document === 'undefined' ? undefined : document,
): FocusRestorer {
  const active = documentImpl?.activeElement as { focus?: () => void } | null | undefined
  return {
    restore() {
      try {
        active?.focus?.()
      } catch {
        // Focus restoration is best effort when the invoking control was removed.
      }
    },
  }
}

const FOCUSABLE_SELECTOR = 'a[href],button,input,select,textarea,[tabindex]'

export interface FocusTargetLike {
  focus?(options?: { preventScroll?: boolean }): void
  disabled?: boolean
  hidden?: boolean | 'until-found'
  getAttribute?(name: string): string | null
  isConnected?: boolean
}

export interface FocusContainerLike {
  querySelectorAll(selector: string): ArrayLike<FocusTargetLike>
}

export interface ModalKeyboardEventLike {
  readonly key: string
  readonly shiftKey?: boolean
  preventDefault?(): void
}

export function modalFocusables(container: FocusContainerLike): FocusTargetLike[] {
  return Array.from(container.querySelectorAll(FOCUSABLE_SELECTOR)).filter((element) => {
    if (element.disabled === true || element.hidden === true || element.hidden === 'until-found')
      return false
    const attribute = element.getAttribute?.bind(element)
    if (attribute?.('aria-hidden') === 'true' || attribute?.('hidden') !== null) return false
    const tabIndex = attribute?.('tabindex')
    if (tabIndex !== null && tabIndex !== undefined && Number(tabIndex) < 0) return false
    return typeof element.focus === 'function'
  })
}

/** Keep Tab/Shift+Tab inside the active dialog; returns whether the event was handled. */
export function trapModalKeyDown(
  event: ModalKeyboardEventLike,
  container: FocusContainerLike,
  dialog: FocusTargetLike,
  active: FocusTargetLike | null,
): boolean {
  if (event.key !== 'Tab') return false
  const focusables = modalFocusables(container)
  if (focusables.length === 0) {
    event.preventDefault?.()
    dialog.focus?.({ preventScroll: true })
    return true
  }
  const index = active === null ? -1 : focusables.indexOf(active)
  let next: FocusTargetLike | undefined
  if (event.shiftKey === true) {
    next = index <= 0 ? focusables[focusables.length - 1] : undefined
  } else {
    next = index === -1 || index === focusables.length - 1 ? focusables[0] : undefined
  }
  if (next === undefined) return false
  event.preventDefault?.()
  next.focus?.({ preventScroll: true })
  return true
}
