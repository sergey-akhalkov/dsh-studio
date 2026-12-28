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
