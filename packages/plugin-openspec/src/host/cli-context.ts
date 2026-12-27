import { AsyncLocalStorage } from 'node:async_hooks'
import type { RuntimeSelection } from './runtime.js'

/** A Host operation attempted to continue after its runtime selection changed. */
export class OpenSpecRuntimeStaleError extends Error {
  constructor() {
    super('The OpenSpec runtime changed while this operation was running. Retry the request.')
    this.name = 'OpenSpecRuntimeStaleError'
  }
}

interface OperationContext {
  readonly selection: RuntimeSelection
  valid: boolean
}

const storage = new AsyncLocalStorage<OperationContext>()
const active = new Set<OperationContext>()

/** The immutable runtime selection bound to the current Host operation. */
export function currentOpenSpecCli(): RuntimeSelection | undefined {
  const context = storage.getStore()
  if (context === undefined) return undefined
  if (!context.valid) throw new OpenSpecRuntimeStaleError()
  return context.selection
}

/** Bind one Host operation to one immutable runtime selection. */
export async function withOpenSpecCli<T>(
  selection: RuntimeSelection,
  run: () => Promise<T> | T,
): Promise<T> {
  const context: OperationContext = { selection, valid: true }
  active.add(context)
  try {
    return await storage.run(context, run)
  } finally {
    active.delete(context)
  }
}

/** Invalidate every in-flight operation after a successful runtime selection change. */
export function invalidateOpenSpecCli(): void {
  for (const context of active) context.valid = false
}
