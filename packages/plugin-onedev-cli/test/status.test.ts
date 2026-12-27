import { describe, expect, it } from 'vitest'
import type { TodAuthService } from '../src/host/auth.js'
import type { TodResolver } from '../src/host/resolver.js'
import { TodStatusService } from '../src/host/status.js'
import type { AuthProjection, ExecutableInfo, RuntimeComparison } from '../src/host/types.js'
import { fakeExec } from './fakes.js'

const exec = fakeExec(new AbortController().signal, '/workspace')
const selected: ExecutableInfo = { path: '/managed dir/tod', version: '4.6.1', source: 'managed' }

function runtime(selection: ExecutableInfo | null): RuntimeComparison {
  return {
    configured: null,
    managed: selection === null ? null : { path: selection.path, version: selection.version },
    system: null,
    selected: selection,
    ...(selection === null
      ? { selectionError: 'no usable OneDev CLI executable is available' }
      : {}),
    freshness: { stale: false, refreshHours: 6 },
  }
}

function projection(overrides: Partial<AuthProjection> = {}): AuthProjection {
  const state = overrides.state ?? 'unauthenticated'
  const tokenConfigured = overrides.tokenConfigured ?? state === 'authenticated'
  return {
    state,
    tokenConfigured,
    trustCertsConfigured: false,
    credentialStorage: tokenConfigured ? 'tod-config' : 'none',
    ...overrides,
  }
}

function service(
  selection: ExecutableInfo | null,
  auth: AuthProjection,
  platform: NodeJS.Platform = 'linux',
) {
  const resolver = {
    describe: async () => ({ comparison: runtime(selection) }),
  } as unknown as TodResolver
  const authService = { check: async () => auth } as unknown as TodAuthService
  return new TodStatusService({ resolver, auth: authService, platform, refreshHours: 6 })
}

describe('tod_status projection', () => {
  it('offers a correctly quoted owner config command when unauthenticated', async () => {
    const status = await service(selected, projection()).get(exec)
    expect(status.loginRequired).toBe(true)
    expect(status.loginCommand).toBe(
      `env XDG_CONFIG_HOME="$HOME/.config" '/managed dir/tod' config set`,
    )
  })

  it('offers no login command when authenticated or the network failed', async () => {
    const authenticated = await service(
      selected,
      projection({ state: 'authenticated', login: 'alice' }),
    ).get(exec)
    expect(authenticated.loginRequired).toBe(false)
    expect(authenticated.loginCommand).toBeUndefined()
    expect(authenticated.authentication.login).toBe('alice')
    const network = await service(selected, projection({ state: 'network-error' })).get(exec)
    expect(network.loginRequired).toBe(false)
    expect(network.loginCommand).toBeUndefined()
    const invalid = await service(selected, projection({ state: 'invalid' })).get(exec)
    expect(invalid.loginRequired).toBe(true)
    expect(invalid.loginCommand).toBeDefined()
  })

  it('stays callable with unavailable runtime and tolerates an auth check failure', async () => {
    const unavailable = await service(null, projection({ state: 'unavailable' })).get(exec)
    expect(unavailable.executable).toBeNull()
    expect(unavailable.authentication.state).toBe('unavailable')
    expect(unavailable.loginRequired).toBe(false)
    expect(unavailable.loginCommand).toBeUndefined()

    const resolver = {
      describe: async () => ({ comparison: runtime(selected) }),
    } as unknown as TodResolver
    const throwing = {
      check: async () => {
        throw new Error('config read failed')
      },
    } as unknown as TodAuthService
    const failed = await new TodStatusService({
      resolver,
      auth: throwing,
      platform: 'linux',
      refreshHours: 6,
    }).get(exec)
    expect(failed.authentication).toMatchObject({
      state: 'unknown',
      tokenConfigured: false,
      credentialStorage: 'none',
      message: 'config read failed',
    })
    expect(failed.loginRequired).toBe(false)
  })

  it('quotes Windows executable paths with spaces', async () => {
    const winPath = `${String.fromCharCode(67)}:\\Program Files\\OneDev\\tod.exe`
    const status = await service(
      { path: winPath, version: '4.6.1', source: 'managed' },
      projection(),
      'win32',
    ).get(exec)
    expect(status.loginCommand).toBe(
      [
        '& {',
        '  $previousTodXdg = $env:XDG_CONFIG_HOME',
        '  try {',
        "    $env:XDG_CONFIG_HOME = Join-Path $HOME '.config'",
        `    & '${winPath}' config set`,
        '  } finally {',
        '    $env:XDG_CONFIG_HOME = $previousTodXdg',
        '  }',
        '}',
      ].join('\n'),
    )
  })
})
