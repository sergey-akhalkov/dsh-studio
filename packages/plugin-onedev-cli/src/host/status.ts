import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import type { TodAuthService } from './auth.js'
import { redactSecrets } from './redact.js'
import { loginCommand, type TodResolver } from './resolver.js'
import type { AuthProjection, TodStatusOutput } from './types.js'

export interface TodStatusServiceOptions {
  resolver: TodResolver
  auth: TodAuthService
  platform: NodeJS.Platform
  refreshHours: number
  now?: () => number
}

/** Sanitized runtime and configuration status with owner-run setup onboarding. */
export class TodStatusService {
  readonly #options: TodStatusServiceOptions

  constructor(options: TodStatusServiceOptions) {
    this.#options = options
  }

  async get(exec: ToolExecution): Promise<TodStatusOutput> {
    const { comparison } = await this.#options.resolver.describe(
      this.#options.refreshHours,
      this.#options.now?.(),
    )
    const selected = comparison.selected
    let authentication: AuthProjection
    if (selected === null) {
      authentication = {
        state: 'unavailable',
        tokenConfigured: false,
        trustCertsConfigured: false,
        credentialStorage: 'none',
        message: comparison.selectionError ?? 'No usable OneDev CLI executable is available.',
      }
    } else {
      try {
        authentication = await this.#options.auth.check(exec, selected)
      } catch (error: unknown) {
        if (exec.signal.aborted) throw error
        authentication = {
          state: 'unknown',
          tokenConfigured: false,
          trustCertsConfigured: false,
          credentialStorage: 'none',
          message: redactSecrets(error instanceof Error ? error.message : String(error)),
        }
      }
    }
    const loginRequired =
      selected !== null &&
      (authentication.state === 'unauthenticated' || authentication.state === 'invalid')
    return {
      executable: selected,
      runtime: comparison,
      authentication,
      loginRequired,
      ...(loginRequired && selected !== null
        ? { loginCommand: loginCommand(selected.path, this.#options.platform) }
        : {}),
    }
  }
}
