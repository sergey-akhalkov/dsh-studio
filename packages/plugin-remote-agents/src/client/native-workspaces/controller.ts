import { checkNativeWorkspacesCompat, installedDshVersion } from './compat.js'

export type NativeWorkspacesState = 'inactive' | 'active' | 'incompatible' | 'error'

export interface NativeWorkspacesStatus {
  readonly state: NativeWorkspacesState
  readonly reasons: readonly string[]
  readonly version?: string
}

export class NativeWorkspacesStatusStore {
  private value: NativeWorkspacesStatus = { state: 'inactive', reasons: [] }
  private readonly listeners = new Set<() => void>()

  readonly getSnapshot = (): NativeWorkspacesStatus => this.value

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  set(next: NativeWorkspacesStatus): void {
    const same =
      this.value.state === next.state &&
      this.value.version === next.version &&
      this.value.reasons.length === next.reasons.length &&
      this.value.reasons.every((reason, index) => reason === next.reasons[index])
    if (same) return
    this.value = { ...next, reasons: [...next.reasons] }
    for (const listener of [...this.listeners]) listener()
  }
}

/** Shared explicit adapter state shown in settings when the runtime contract does not match. */
export const nativeWorkspacesStatus = new NativeWorkspacesStatusStore()

export interface NativeWorkspacesControllerOptions {
  readonly slots: {
    inject(name: string, callback: () => unknown): unknown
    register(options: Readonly<Record<string, unknown>>, component: unknown): unknown
    entries?(name: string): readonly Record<string, unknown>[]
  }
  readonly childrenSource?: () => Readonly<Record<string, unknown>> | undefined
  readonly component: unknown
  readonly registerOptions:
    | Readonly<Record<string, unknown>>
    | (() => Readonly<Record<string, unknown>> | undefined)
  readonly host: {
    readonly state: {
      getSnapshot(): { readonly configured: boolean }
    }
  }
  readonly probe: () => Record<string, unknown>
  readonly version?: () => string | undefined
  readonly status?: NativeWorkspacesStatusStore
}

export interface NativeWorkspacesController {
  sync(): void
  dispose(): void
  readonly status: NativeWorkspacesStatusStore
}

export function createNativeWorkspacesController(
  options: NativeWorkspacesControllerOptions,
): NativeWorkspacesController {
  const status = options.status ?? new NativeWorkspacesStatusStore()
  let release: (() => void) | undefined
  let stopped = false
  const releaseRegistration = (): void => {
    const dispose = release
    release = undefined
    if (dispose !== undefined) {
      try {
        dispose()
      } catch {
        // The slot registry already removed the entry; releasing is idempotent.
      }
    }
  }
  return {
    status,
    sync() {
      if (stopped) return
      const configured = options.host.state.getSnapshot().configured === true
      const version = options.version !== undefined ? options.version() : installedDshVersion()
      const compat = checkNativeWorkspacesCompat(options.probe(), { version })
      if (!compat.compatible) {
        releaseRegistration()
        status.set({
          state: configured ? 'incompatible' : 'inactive',
          reasons: compat.reasons,
          ...(compat.version === undefined ? {} : { version: compat.version }),
        })
        return
      }
      if (!configured) {
        releaseRegistration()
        status.set({
          state: 'inactive',
          reasons: [],
          ...(compat.version === undefined ? {} : { version: compat.version }),
        })
        return
      }
      if (release === undefined) {
        const registerOptions =
          typeof options.registerOptions === 'function'
            ? options.registerOptions()
            : options.registerOptions
        if (registerOptions === undefined) {
          status.set({
            state: 'inactive',
            reasons: [],
            ...(compat.version === undefined ? {} : { version: compat.version }),
          })
          return
        }
        try {
          release = options.slots.inject('sidebar.workspaces', () => {
            const dispose = options.slots.register(
              registerOptions as never,
              options.component as never,
            ) as () => void
            const children = options.childrenSource?.()
            let borrowed: { children?: Readonly<Record<string, unknown>> } | undefined
            if (children !== undefined && typeof options.slots.entries === 'function') {
              const own = options.slots
                .entries('sidebar.workspaces')
                .find(
                  (entry) =>
                    (entry as { options?: { priority?: number } }).options?.priority === -100,
                ) as { children?: Readonly<Record<string, unknown>> } | undefined
              if (own !== undefined && own.children === undefined) {
                own.children = children
                borrowed = own
              }
            }
            return () => {
              // SlotCore collapses the children table attached to a released
              // entry; this table belongs to the stock registration, so detach
              // it before releasing or the stock child slots (row actions) vanish.
              if (borrowed !== undefined) {
                delete borrowed.children
                borrowed = undefined
              }
              dispose()
            }
          }) as (() => void) | undefined
        } catch (error) {
          release = undefined
          status.set({
            state: 'error',
            reasons: [error instanceof Error ? error.message : String(error)],
            ...(compat.version === undefined ? {} : { version: compat.version }),
          })
          return
        }
      }
      status.set({
        state: release === undefined ? 'inactive' : 'active',
        reasons: [],
        ...(compat.version === undefined ? {} : { version: compat.version }),
      })
    },
    dispose() {
      stopped = true
      releaseRegistration()
      status.set({ state: 'inactive', reasons: [] })
    },
  }
}
