// @ts-nocheck
/** Minimal assertNever shim. */
export function assertNever(value: never, context?: string): never {
  const rendered = JSON.stringify(value) ?? String(value)
  throw new Error(`unreachable variant${context ? ` in ${context}` : ''}: ${rendered}`)
}
