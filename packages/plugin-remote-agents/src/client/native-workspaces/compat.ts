import { contractFingerprint, PINNED_DSH_VERSION, REQUIRED_CONTRACT } from './contract.js'

export interface CompatibilityResult {
  readonly compatible: boolean
  readonly reasons: readonly string[]
  readonly version?: string
  readonly contractFingerprint: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isFunction(value: unknown): boolean {
  return typeof value === 'function'
}

function isObservable(value: unknown): boolean {
  return isRecord(value) && isFunction(value.getSnapshot) && isFunction(value.subscribe)
}

/** Read the installed DSH release version from the web boot manifest, if present. */
export function installedDshVersion(globalObject: unknown = globalThis): string | undefined {
  if (!isRecord(globalObject)) return undefined
  const boot = (globalObject as { __DSH_BOOT__?: unknown }).__DSH_BOOT__
  if (!isRecord(boot)) return undefined
  const release = (boot as { release?: unknown }).release
  if (!isRecord(release)) return undefined
  return typeof release.version === 'string' ? release.version : undefined
}

/**
 * Runtime contract guard for the vendored Workspaces browser. It fails closed:
 * any missing slot/service/hook shape or a different installed DSH version
 * reports incompatible with explicit reasons and keeps the stock occupant.
 */
export function checkNativeWorkspacesCompat(
  probe: Record<string, unknown>,
  options: { readonly version?: string | undefined } = {},
): CompatibilityResult {
  const reasons: string[] = []
  const version = options.version
  if (version !== PINNED_DSH_VERSION) {
    reasons.push(version === undefined ? 'dsh-version:unknown' : `dsh-version:${version}`)
  }
  const slots = probe.slots
  if (!isRecord(slots)) reasons.push('missing:slots')
  else {
    for (const method of REQUIRED_CONTRACT.slots) {
      if (!isFunction(slots[method])) reasons.push(`slots.${method}`)
    }
  }
  const workspaces = probe.workspaces
  if (!isRecord(workspaces)) reasons.push('missing:workspaces')
  else {
    if (!isObservable(workspaces.list)) reasons.push('workspaces.list')
    else {
      try {
        const snapshot = (workspaces.list as { getSnapshot(): unknown }).getSnapshot()
        if (!isRecord(snapshot)) reasons.push('workspaces.list.snapshot')
        else {
          for (const field of REQUIRED_CONTRACT.workspaceSnapshot) {
            if (!Array.isArray(snapshot[field])) reasons.push(`workspaces.list.${field}`)
          }
          if (Array.isArray(snapshot.items)) {
            const first = snapshot.items[0]
            if (isRecord(first)) {
              for (const field of REQUIRED_CONTRACT.workspaceView) {
                if (!(field in first)) reasons.push(`workspaceView.${field}`)
              }
            }
          }
        }
      } catch {
        reasons.push('workspaces.list.threw')
      }
    }
    for (const source of REQUIRED_CONTRACT.workspaceSources) {
      if (source === 'checkResources') {
        if (!isFunction(workspaces.checkResources)) reasons.push('workspaces.checkResources')
      } else if (!isObservable(workspaces[source])) reasons.push(`workspaces.${source}`)
    }
  }
  const sessions = probe.sessions
  if (!isRecord(sessions)) reasons.push('missing:sessions')
  else {
    if (!isObservable(sessions.list)) reasons.push('sessions.list')
    for (const method of REQUIRED_CONTRACT.sessionSources) {
      if (method === 'list') continue
      if (
        !isFunction(sessions[method]) &&
        !(method === 'searchResultLimit' && typeof sessions[method] === 'number')
      ) {
        reasons.push(`sessions.${method}`)
      }
    }
  }
  const uiWorkspace = probe.uiWorkspace
  if (!isRecord(uiWorkspace)) reasons.push('missing:uiWorkspace')
  else {
    for (const method of REQUIRED_CONTRACT.uiWorkspace) {
      if (!isFunction(uiWorkspace[method])) reasons.push(`uiWorkspace.${method}`)
    }
  }
  if (!isRecord(probe.shortcuts) || !isObservable(probe.shortcuts.catalog))
    reasons.push('shortcuts.catalog')
  if (!isRecord(probe.contextMenus) || !isObservable(probe.contextMenus.opener))
    reasons.push('contextMenus.opener')
  // `remote.$host` is a facts object on the installed client, not an observable.
  if (!isRecord(probe.remote) || !('$host' in probe.remote)) reasons.push('remote.$host')
  return {
    compatible: reasons.length === 0,
    reasons,
    ...(version === undefined ? {} : { version }),
    contractFingerprint: contractFingerprint(REQUIRED_CONTRACT),
  }
}
