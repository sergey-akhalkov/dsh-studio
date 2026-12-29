// @ts-nocheck
/** Minimal pinned copies of the DSH 0.4.0-rc.1 workspace-path helpers the browser uses. */
function isWindowsStylePath(value: string): boolean {
  return /^[A-Za-z]:[/\\]/.test(value) || value.startsWith('\\\\')
}

export function workspaceTitleOf(path: string): string {
  const trimmed = path.replace(/[/\\]+$/, '')
  const separator = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  return trimmed.slice(separator + 1)
}

export function abbreviateHomePath(path: string, home?: string): string {
  if (home === undefined || home === '') return path
  if (isWindowsStylePath(path) || isWindowsStylePath(home)) return path
  const root = home.replace(/\/+$/, '')
  if (root === '' || root === '/') return path
  if (path.replace(/\/+$/, '') === root) return '~'
  if (path.startsWith(`${root}/`)) return `~${path.slice(root.length)}`
  return path
}

export function listedWorkingDirectory(list: any, id: string): string | undefined {
  const row = Object.hasOwn(list.byId, id) ? list.byId[id] : undefined
  const projected = row?.projectionValues?.workingDirectory
  return typeof projected === 'string' ? projected : row?.cwd
}
