import type { SlotsService } from './types.js'

export interface WorkspacesOverrideController {
  sync(): void
  fail(): void
  dispose(): void
}

export function createWorkspacesOverride(options: {
  readonly slots: SlotsService
  readonly component: (props: never) => unknown
  readonly wanted: () => boolean
}): WorkspacesOverrideController {
  let release: (() => void) | undefined
  let failed = false
  let stopped = false
  const releaseRegistration = (): void => {
    const dispose = release
    release = undefined
    dispose?.()
  }
  return {
    sync() {
      if (stopped) return
      if (!options.wanted()) {
        failed = false
        releaseRegistration()
        return
      }
      if (failed || release !== undefined) return
      release = options.slots.inject('sidebar.workspaces', () =>
        options.slots.register({ name: 'sidebar.workspaces', priority: -100 }, options.component),
      )
    },
    fail() {
      failed = true
      releaseRegistration()
    },
    dispose() {
      stopped = true
      releaseRegistration()
    },
  }
}
