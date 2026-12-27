import { posix, win32 } from 'node:path'

/** Normalize one PATH entry for ownership comparison. */
export function normalizePathEntry(value: string, platform: NodeJS.Platform): string {
  const trimmed = value.trim()
  if (trimmed === '') return ''
  if (platform === 'win32') {
    const normalized = win32.normalize(trimmed.replaceAll('/', '\\'))
    const withoutTrailing = normalized.replace(/\\+$/u, '')
    return (withoutTrailing === '' ? normalized : withoutTrailing).toLowerCase()
  }
  return posix.normalize(trimmed).replace(/\/+$/u, '') || '/'
}

function pathKeyOf(env: NodeJS.ProcessEnv): string {
  return Object.keys(env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH'
}

/**
 * Own the process-local PATH contribution for one or more runtime owners.
 * Only entries equal to a managed directory are changed; all unrelated entries
 * and their order stay intact.
 */
export class ProcessPathRegistry {
  private readonly owners = new Map<symbol, string>()
  private activeDirectory: string | undefined

  constructor(
    private readonly env: NodeJS.ProcessEnv = process.env,
    private readonly platform: NodeJS.Platform = process.platform,
  ) {}

  get active(): string | undefined {
    return this.activeDirectory
  }

  set(owner: symbol, directory: string): void {
    this.owners.delete(owner)
    this.owners.set(owner, directory)
    this.apply()
  }

  delete(owner: symbol): void {
    if (!this.owners.delete(owner)) return
    this.apply()
  }

  private apply(): void {
    const desired = [...this.owners.values()].at(-1)
    if (desired === undefined && this.activeDirectory === undefined) return
    const key = pathKeyOf(this.env)
    const separator = this.platform === 'win32' ? ';' : ':'
    const current = this.env[key] ?? ''
    const managed = new Set(
      [this.activeDirectory, desired]
        .filter((entry): entry is string => entry !== undefined)
        .map((entry) => normalizePathEntry(entry, this.platform)),
    )
    const kept = current
      .split(separator)
      .filter((entry) => !managed.has(normalizePathEntry(entry, this.platform)))
    const next = desired === undefined ? kept : [desired, ...kept]
    this.env[key] = next.join(separator)
    this.activeDirectory = desired
  }
}

/** The single Host-process PATH coordinator shared by mounted runtime instances. */
export const hostProcessPath = new ProcessPathRegistry()
