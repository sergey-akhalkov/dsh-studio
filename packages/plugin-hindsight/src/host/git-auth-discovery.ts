/** Reuse credentials already configured by the GitHub CLI and OneDev CLI plugins for Git HTTPS. */
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { DshHindsightCredentialsLike } from './credentials.js'

const ONEDEV_TOKEN_RECORD = 'dsh-studio-onedev-cli/access-token'

export interface GhTokenRunResult {
  readonly status: number | null
  readonly stdout: string
}

export type GhTokenRunner = (executable: string, args: readonly string[]) => GhTokenRunResult

export interface GitCliCredentialResult {
  readonly token?: string
  readonly unreadable?: boolean
}

function defaultRunGh(executable: string, args: readonly string[]): GhTokenRunResult {
  const result = spawnSync(executable, [...args], {
    encoding: 'utf8',
    timeout: 5_000,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'ignore'],
  })
  return { status: result.status, stdout: result.stdout ?? '' }
}

export function findGhExecutable(
  env: NodeJS.ProcessEnv = process.env,
  options: { readonly platform?: NodeJS.Platform; readonly executable?: string } = {},
): string | undefined {
  const platform = options.platform ?? process.platform
  const delimiter = platform === 'win32' ? ';' : ':'
  const names = platform === 'win32' ? ['gh.exe', 'gh.cmd'] : ['gh']
  if (options.executable !== undefined && options.executable.trim() !== '') {
    const configured = options.executable.trim()
    const hasPath =
      configured.includes('/') ||
      configured.includes('\\') ||
      (platform === 'win32' && /^[A-Za-z]:/u.test(configured))
    if (hasPath) return existsSync(configured) ? configured : undefined
    const configuredNames =
      platform === 'win32' && !/\.(?:exe|cmd|bat)$/iu.test(configured)
        ? [`${configured}.exe`, `${configured}.cmd`, configured]
        : [configured]
    for (const directory of (env.PATH ?? '').split(delimiter)) {
      if (directory === '') continue
      for (const name of configuredNames) {
        const candidate = join(directory, name)
        if (existsSync(candidate)) return candidate
      }
    }
    return undefined
  }
  for (const directory of (env.PATH ?? '').split(delimiter)) {
    if (directory === '') continue
    for (const name of names) {
      const candidate = join(directory, name)
      if (existsSync(candidate)) return candidate
    }
  }
  if (platform === 'win32' && env.LOCALAPPDATA !== undefined) {
    const base = join(env.LOCALAPPDATA, 'dsh-studio', 'github-cli')
    const root = join(base, 'versions')
    let activeVersion: string | undefined
    try {
      const active = JSON.parse(readFileSync(join(base, 'active.json'), 'utf8')) as {
        readonly version?: unknown
      }
      activeVersion = typeof active.version === 'string' ? active.version : undefined
    } catch {
      // No active-version pointer; fall back to the installed versions.
    }
    try {
      const versions = [
        ...(activeVersion === undefined ? [] : [activeVersion]),
        ...readdirSync(root).sort().reverse(),
      ]
      for (const version of versions) {
        for (const name of ['gh.exe', join('bin', 'gh.exe')]) {
          const candidate = join(root, version, name)
          if (existsSync(candidate)) return candidate
        }
      }
    } catch {
      // No managed GitHub CLI installation.
    }
  }
  return undefined
}

export function ghCliTokenForHost(
  host: string,
  options: { readonly executable?: string; readonly run?: GhTokenRunner } = {},
): string | undefined {
  if (host === '') return undefined
  const executable = options.executable ?? findGhExecutable()
  if (executable === undefined) return undefined
  const run = options.run ?? defaultRunGh
  const result = run(executable, ['auth', 'token', '--hostname', host])
  if (result.status !== 0) return undefined
  const token = result.stdout.trim()
  return token === '' ? undefined : token
}

function unquote(value: string): string {
  const trimmed = value.trim()
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(trimmed)
      if (typeof parsed === 'string') return parsed
    } catch {
      // Fall back to stripping the quotes when the scalar uses non-JSON YAML escapes.
    }
    return trimmed.slice(1, -1)
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1).replaceAll("''", "'")
  }
  return trimmed
}

function profilePatchValue(profileDir: string, rowId: string, key: string): string | undefined {
  let text: string
  try {
    text = readFileSync(join(profileDir, 'cordis.patch.yml'), 'utf8')
  } catch {
    return undefined
  }
  const keyPattern = new RegExp(`^\\s+${key}:\\s*(.+?)\\s*$`, 'u')
  let inRow = false
  for (const line of text.split(/\r?\n/u)) {
    const row = /^-\s+id:\s*(.+?)\s*$/u.exec(line)
    if (row !== null && unquote(row[1] ?? '') === rowId) {
      inRow = true
      continue
    }
    if (inRow && /^-\s/u.test(line)) break
    if (!inRow) continue
    const match = keyPattern.exec(line)
    if (match !== null) return unquote(match[1] ?? '')
  }
  return undefined
}

/** Read the owner-saved OneDev server URL from the profile's top-level patch rows. */
export function onedevServerUrlFromPatch(profileDir: string): string | undefined {
  return profilePatchValue(profileDir, 'dsh-studio-onedev-cli', 'serverUrl')
}

/** Read the owner-configured GitHub CLI executable from the profile patch rows. */
export function githubCliExecutableFromPatch(profileDir: string): string | undefined {
  return profilePatchValue(profileDir, 'dsh-studio-github-cli', 'executable')
}

export async function onedevCliTokenForRemote(
  credentials: DshHindsightCredentialsLike | undefined,
  remoteUrl: string,
  profileDir: string | undefined,
): Promise<GitCliCredentialResult> {
  let remote: URL
  try {
    remote = new URL(remoteUrl)
  } catch {
    return {}
  }
  if (remote.protocol !== 'https:' && remote.protocol !== 'http:') return {}
  const serverUrl = profileDir === undefined ? undefined : onedevServerUrlFromPatch(profileDir)
  if (serverUrl === undefined) return {}
  try {
    if (new URL(serverUrl).origin !== remote.origin) return {}
  } catch {
    return {}
  }
  let record:
    | Awaited<ReturnType<NonNullable<DshHindsightCredentialsLike['readRecord']>>>
    | undefined
  try {
    record = await credentials?.readRecord?.(ONEDEV_TOKEN_RECORD)
  } catch {
    return { unreadable: true }
  }
  if (record === undefined) return {}
  if (record.kind !== 'api-key' || typeof record.key !== 'string') return { unreadable: true }
  const token = record.key.trim()
  return token === '' ? { unreadable: true } : { token }
}
