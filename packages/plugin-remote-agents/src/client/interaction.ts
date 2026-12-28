import { localSelection } from './state.js'
import type { UiWorkspaceLike } from './types.js'

export function decisionValueKey(value: unknown): string {
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

export function decisionRequestId(interactionId: string, value: unknown): string {
  return `decision:${interactionId}:${decisionValueKey(value)}`
}

export function isComposerReadOnly(offline: boolean, canPrompt: boolean | undefined): boolean {
  return offline || canPrompt !== true
}

export interface RefreshGate {
  tryBegin(offline: boolean, force: boolean): boolean
  finish(): void
}

export function createRefreshGate(): RefreshGate {
  let inFlight = false
  return {
    tryBegin(offline, force) {
      if (offline && !force) return false
      if (inFlight) return false
      inFlight = true
      return true
    },
    finish() {
      inFlight = false
    },
  }
}

export function shouldClearDraftAfterSend(
  currentDraft: string | undefined,
  sentText: string,
): boolean {
  return currentDraft === sentText
}

export function stopControlVisible(input: {
  readonly initialized: boolean
  readonly running: boolean
  readonly offline: boolean
  readonly canStop: boolean | undefined
}): boolean {
  return input.initialized && input.running && !input.offline && input.canStop === true
}

export function openLocalSession(
  services: { readonly uiWorkspace?: Pick<UiWorkspaceLike, 'openSession'> },
  sessionId: string,
): void {
  localSelection.set(sessionId)
  services.uiWorkspace?.openSession(sessionId)
}

export function memberConfigurePayload(role: string): Record<string, unknown> {
  return { action: 'configure', role }
}
