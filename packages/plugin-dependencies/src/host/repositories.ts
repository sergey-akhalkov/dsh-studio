import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { basename, resolve } from 'node:path'

export interface GitResult {
  readonly code: number
  readonly stdout: string
  readonly stderr: string
}

export type GitRunner = (
  cwd: string,
  args: readonly string[],
  timeoutMs?: number,
) => Promise<GitResult>

export interface WorkspaceLike {
  readonly id: string
  readonly title?: string
  readonly path?: string
  readonly defaultEnvironmentId?: string
  readonly remote?: unknown
  readonly nodeId?: unknown
}

export interface WorkspaceRegistryLike {
  list?(): readonly WorkspaceLike[]
  readonly environments?: {
    mainDirectory?(id: string): string
  }
}

export interface RepositoryInfo {
  readonly id: string
  readonly workspaceId: string
  readonly title: string
  readonly path: string
  readonly isGit: boolean
  readonly selected: boolean
  readonly probe: RepositoryProbe
}

export type RepositoryProbe = 'git' | 'non-git' | 'unavailable'

export interface RepositoryInventory {
  readonly repositories: RepositoryInfo[]
  /** False when the Workspace registry itself could not be listed. */
  readonly complete: boolean
}

/** Default git probe: `git -C <path> <args>` with a three-second timeout. */
export const defaultGitRunner: GitRunner = (cwd, args, timeoutMs = 3000) =>
  new Promise((resolveResult) => {
    execFile(
      'git',
      ['-C', cwd, ...args],
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 1024 * 1024 },
      (error, stdout, stderr) => {
        const out = typeof stdout === 'string' ? stdout : ''
        const err = typeof stderr === 'string' ? stderr : ''
        if (error !== null && error !== undefined) {
          const rawCode = (error as { code?: unknown }).code
          resolveResult({
            code: typeof rawCode === 'number' && rawCode !== 0 ? rawCode : 1,
            stdout: out,
            stderr: err === '' ? error.message : err,
          })
          return
        }
        resolveResult({ code: 0, stdout: out, stderr: err })
      },
    )
  })

function stripGitSuffix(value: string): string {
  return value
    .replace(/\\/gu, '/')
    .replace(/^\/+/u, '')
    .replace(/\/+$/u, '')
    .replace(/\.git$/iu, '')
}

function looksLikeRemote(value: string): boolean {
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//u.test(value)) return true
  if (/^[^@/\s]+@[^:/\s]+:/u.test(value)) return true
  if (/^[A-Za-z]:[\\/]/u.test(value)) return false
  if (value.startsWith('/') || value.startsWith('\\\\')) return false
  return /^[^\\/\s]+\.[^\\/\s]+\//u.test(value)
}

/** Normalize a git remote URL (HTTPS, SSH, scp-like, or host/path) for stable identity. */
export function normalizeRemoteUrl(input: string): string {
  const value = input.trim()
  if (value === '') return ''
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//u.test(value)) {
    try {
      const url = new URL(value)
      const host = url.hostname.toLowerCase()
      const path = stripGitSuffix(url.pathname)
      return (host === '' ? path : `${host}/${path}`).toLowerCase()
    } catch {
      // Fall through to the host/path fallback.
    }
  }
  const scp = /^(?:[^@/\s]+@)?([^:/\s]+):(.+)$/u.exec(value)
  if (scp !== null && !/^[A-Za-z]:[\\/]/u.test(value)) {
    const host = (scp[1] ?? '').toLowerCase()
    const path = stripGitSuffix(scp[2] ?? '')
    return `${host}/${path}`.toLowerCase()
  }
  return stripGitSuffix(value).toLowerCase()
}

/** Normalize an absolute workspace path for a stable local repository identity. */
export function normalizeRepositoryPath(input: string): string {
  const trimmed = input.trim()
  if (trimmed === '') return ''
  let resolved = resolve(trimmed).replace(/\\/gu, '/').replace(/\/+$/u, '')
  if (process.platform === 'win32') resolved = resolved.toLowerCase()
  return resolved
}

function hashNormalized(normalized: string): string {
  return `repo-${createHash('sha256').update(normalized).digest('hex').slice(0, 20)}`
}

/** Canonical logical repository id from a remote URL or absolute path. */
export function canonicalRepositoryId(source: string): string {
  const value = source.trim()
  const normalized = looksLikeRemote(value)
    ? normalizeRemoteUrl(value)
    : normalizeRepositoryPath(value)
  return hashNormalized(normalized)
}

function isRemoteWorkspace(workspace: WorkspaceLike): boolean {
  const remote = workspace.remote
  if (remote !== undefined && remote !== null && remote !== false) return true
  const nodeId = workspace.nodeId
  if (nodeId !== undefined && nodeId !== null && nodeId !== false && nodeId !== '') return true
  return false
}

function workspacePath(
  registry: WorkspaceRegistryLike,
  workspace: WorkspaceLike,
): { readonly path: string } | { readonly unavailable: true } {
  if (typeof workspace.defaultEnvironmentId === 'string' && workspace.defaultEnvironmentId !== '') {
    try {
      const mainDirectory = registry.environments?.mainDirectory?.(workspace.defaultEnvironmentId)
      if (typeof mainDirectory === 'string' && mainDirectory.trim() !== '') {
        return { path: mainDirectory }
      }
    } catch {
      // Fall back to the workspace path when the environment lookup fails.
    }
  }
  if (typeof workspace.path === 'string' && workspace.path.trim() !== '') {
    return { path: workspace.path }
  }
  return { unavailable: true }
}

async function runGit(
  git: GitRunner,
  cwd: string,
  args: readonly string[],
  log: (message: string) => void,
): Promise<GitResult | undefined> {
  try {
    return await git(cwd, args, 3000)
  } catch (error) {
    log(
      `git ${args.join(' ')} failed in ${cwd}: ${error instanceof Error ? error.message : String(error)}`,
    )
    return undefined
  }
}

async function probeRepository(
  git: GitRunner,
  path: string,
  log: (message: string) => void,
): Promise<{ readonly probe: RepositoryProbe; readonly remote?: string }> {
  const result = await runGit(git, path, ['rev-parse', '--is-inside-work-tree'], log)
  if (result === undefined) return { probe: 'unavailable' }
  if (result.code !== 0 || result.stdout.trim() !== 'true') {
    // A present non-Git directory is a stable answer; any other Git failure
    // (missing checkout, broken installation, timeout) stays uncertain.
    return /not a git repository/iu.test(result.stderr)
      ? { probe: 'non-git' }
      : { probe: 'unavailable' }
  }
  const remote = await runGit(git, path, ['config', '--get', 'remote.origin.url'], log)
  if (remote === undefined) return { probe: 'unavailable' }
  if (remote.code !== 0 && remote.code !== 1) return { probe: 'unavailable' }
  const url = remote.code === 0 ? remote.stdout.trim() : ''
  return url === '' ? { probe: 'git' } : { probe: 'git', remote: url }
}

/**
 * Resolve local Workspaces into deduplicated repository entries. Remote
 * Workspaces are excluded; non-Git entries stay listed but disabled, and
 * unprobeable repositories stay selectable so an outage does not rewrite the
 * owner's selection.
 */
export async function resolveRepositoryInventory(
  registry: WorkspaceRegistryLike | undefined,
  repositories: readonly string[] | undefined,
  git: GitRunner = defaultGitRunner,
  log: (message: string) => void = () => undefined,
): Promise<RepositoryInventory> {
  if (registry === undefined || typeof registry.list !== 'function') {
    log('workspace registry is unavailable')
    return { repositories: [], complete: false }
  }
  let listed: readonly WorkspaceLike[]
  try {
    listed = registry.list()
  } catch (error) {
    log(
      `workspace registry could not be listed: ${error instanceof Error ? error.message : String(error)}`,
    )
    return { repositories: [], complete: false }
  }
  if (!Array.isArray(listed)) return { repositories: [], complete: false }
  const selected = repositories === undefined ? undefined : new Set(repositories)
  const seen = new Set<string>()
  const result: RepositoryInfo[] = []
  let complete = true
  for (const workspace of listed) {
    if (typeof workspace !== 'object' || workspace === null) continue
    const candidate = workspace as WorkspaceLike
    if (typeof candidate.id !== 'string' || candidate.id.trim() === '') continue
    if (isRemoteWorkspace(candidate)) continue
    const resolvedPath = workspacePath(registry, candidate)
    if ('unavailable' in resolvedPath) {
      log(`workspace ${candidate.id} has no readable local directory`)
      complete = false
      continue
    }
    const path = resolvedPath.path
    const probed = await probeRepository(git, path, log)
    const isGit = probed.probe !== 'non-git'
    let sourceKey = normalizeRepositoryPath(path)
    if (probed.remote !== undefined) sourceKey = normalizeRemoteUrl(probed.remote)
    const id = hashNormalized(sourceKey)
    if (seen.has(id)) continue
    seen.add(id)
    const title =
      typeof candidate.title === 'string' && candidate.title.trim() !== ''
        ? candidate.title.trim()
        : basename(path) || candidate.id
    result.push({
      id,
      workspaceId: candidate.id,
      title,
      path,
      isGit,
      selected: isGit && (selected === undefined || selected.has(id)),
      probe: probed.probe,
    })
  }
  return { repositories: result, complete }
}

export async function resolveRepositories(
  registry: WorkspaceRegistryLike | undefined,
  repositories: readonly string[] | undefined,
  git: GitRunner = defaultGitRunner,
  log: (message: string) => void = () => undefined,
): Promise<RepositoryInfo[]> {
  return (await resolveRepositoryInventory(registry, repositories, git, log)).repositories
}
