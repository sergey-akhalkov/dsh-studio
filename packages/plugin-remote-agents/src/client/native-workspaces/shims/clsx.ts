// @ts-nocheck
/** Minimal clsx shim for the vendored ui-workspace source. */
export default function clsx(...args: unknown[]): string {
  const out: string[] = []
  for (const value of args) {
    if (!value) continue
    if (typeof value === 'string') out.push(value)
    else if (Array.isArray(value)) {
      const nested = clsx(...value)
      if (nested !== '') out.push(nested)
    } else if (typeof value === 'object') {
      for (const [key, enabled] of Object.entries(value)) if (enabled) out.push(key)
    }
  }
  return out.join(' ')
}
