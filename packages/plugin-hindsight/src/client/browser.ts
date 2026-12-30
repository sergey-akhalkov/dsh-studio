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
