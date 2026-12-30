import { contractFingerprint, MINIMUM_DSH_VERSION, REQUIRED_CONTRACT } from './contract.js'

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

const SEMVER_PATTERN = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/

function parseSemver(
  version: string,
): readonly [number, number, number, readonly (number | string)[]] | undefined {
  const match = SEMVER_PATTERN.exec(version)
  if (match === null) return undefined
  const prerelease =
    match[4] === undefined
      ? []
      : match[4].split('.').map((part) => (/^\d+$/.test(part) ? Number(part) : part))
  return [Number(match[1]), Number(match[2]), Number(match[3]), prerelease]
}

/** True when the installed DSH version is at least the supported minimum. */
export function meetsMinimumDshVersion(version: string, minimum: string): boolean {
  const installed = parseSemver(version)
  const floor = parseSemver(minimum)
  if (installed === undefined || floor === undefined) return false
  for (let index = 0; index < 3; index += 1) {
    if (installed[index] !== floor[index])
      return (installed[index] as number) > (floor[index] as number)
  }
  if (installed[3].length === 0 || floor[3].length === 0) return installed[3].length === 0
  for (let index = 0; index < Math.max(installed[3].length, floor[3].length); index += 1) {
    const left = installed[3][index]
    const right = floor[3][index]
    if (left === right) continue
    if (left === undefined) return false
    if (right === undefined) return true
    if (typeof left === 'number' && typeof right === 'number') return left > right
    if (typeof left === 'number') return false
    if (typeof right === 'number') return true
    return left > right
  }
  return true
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
 * any missing slot/service/hook shape, an older installed DSH version or an
 * unreadable version reports incompatible and keeps the stock occupant.
 */
export function checkNativeWorkspacesCompat(
  probe: Record<string, unknown>,
  options: { readonly version?: string | undefined } = {},
): CompatibilityResult {
  const reasons: string[] = []
  const version = options.version
  if (version === undefined) reasons.push('dsh-version:unknown')
  else if (!meetsMinimumDshVersion(version, MINIMUM_DSH_VERSION)) {
    reasons.push(`dsh-version:${version}`)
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
