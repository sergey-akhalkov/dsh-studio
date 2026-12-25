/**
 * Single source for the close-preparation deadline rendered by the host timer,
 * warning text, health file, read API and Workflows view.
 */
export const CLOSE_PREPARATION_TIMEOUT_MS = 30_000

export const CLOSE_PREPARATION_TIMEOUT_SECONDS = CLOSE_PREPARATION_TIMEOUT_MS / 1000

export const closePreparationTimeoutText = (): string =>
  `${String(CLOSE_PREPARATION_TIMEOUT_SECONDS)} seconds`

export const closePreparationTimeoutShortText = (): string =>
  `${String(CLOSE_PREPARATION_TIMEOUT_SECONDS)}s`
