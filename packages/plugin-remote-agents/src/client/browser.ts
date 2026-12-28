import type { Translate } from './locale.js'

export function openOwnerPage(url: string, t: Translate): void {
  if (typeof window === 'undefined' || typeof window.open !== 'function') {
    throw new Error(t('system browser is not available'))
  }
  const opened = window.open(url, '_blank')
  if (opened === null) {
    throw new Error(t('the system browser could not open the owner verification page'))
  }
  try {
    opened.opener = null
  } catch {
    // Cross-origin browsers may refuse to detach the opener; the page is local loopback.
  }
}
