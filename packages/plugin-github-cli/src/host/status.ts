import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import type { GhAuthService } from './auth.js'
import { redactSecrets } from './redact.js'
import { type GhResolver, loginCommand, validateHostname } from './resolver.js'
import type { AuthProjection, GhStatusOutput } from './types.js'

export interface GhStatusServiceOptions {
  resolver: GhResolver
  auth: GhAuthService
  platform: NodeJS.Platform
  refreshHours: number
  now?: () => number
}

/** Sanitized runtime and auth status with owner-run login onboarding. */
export class GhStatusService {
  readonly #options: GhStatusServiceOptions

  constructor(options: GhStatusServiceOptions) {
    this.#options = options
  }

  async get(exec: ToolExecution, hostname?: string): Promise<GhStatusOutput> {
    const host = validateHostname(hostname)
    const { comparison } = await this.#options.resolver.describe(
      this.#options.refreshHours,
      this.#options.now?.(),
    )
    const selected = comparison.selected
    let authentication: AuthProjection
    if (selected === null) {
      authentication = {
        host,
        state: 'unavailable',
        accounts: [],
        plaintextFallback: false,
        message: comparison.selectionError ?? 'No usable GitHub CLI executable is available.',
      }
    } else {
      try {
        authentication = await this.#options.auth.check(exec, selected, host)
      } catch (error: unknown) {
        if (exec.signal.aborted) throw error
        authentication = {
          host,
          state: 'unknown',
          accounts: [],
          plaintextFallback: false,
          message: redactSecrets(error instanceof Error ? error.message : String(error)),
        }
      }
    }
    const loginRequired =
      selected !== null &&
      (authentication.state === 'unauthenticated' || authentication.state === 'invalid')
    return {
      host,
      executable: selected,
      runtime: comparison,
      authentication,
      loginRequired,
      ...(loginRequired && selected !== null
        ? { loginCommand: loginCommand(selected.path, host, this.#options.platform) }
        : {}),
    }
  }
}
