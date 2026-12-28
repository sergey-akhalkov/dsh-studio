interface FocusTarget {
  focus?(): void
  isConnected?: boolean
}

/** Return focus to the control that started an owner ceremony after its UI settles. */
export function captureFocusRestorer(): () => void {
  const active =
    typeof document === 'undefined'
      ? null
      : (document.activeElement as unknown as FocusTarget | null)
  return () => {
    const restore = (): void => {
      if (active === null || active.isConnected === false) return
      if (typeof active.focus === 'function') active.focus()
    }
    if (typeof setTimeout === 'function') setTimeout(restore, 0)
    else restore()
  }
}
