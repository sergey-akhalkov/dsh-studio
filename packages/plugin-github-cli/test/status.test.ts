import { describe, expect, it } from 'vitest'
import type { GhAuthService } from '../src/host/auth.js'
import type { GhResolver } from '../src/host/resolver.js'
import { GhStatusService } from '../src/host/status.js'
import type { AuthProjection, ExecutableInfo, RuntimeComparison } from '../src/host/types.js'
import { fakeExec } from './fakes.js'

const exec = fakeExec(new AbortController().signal, '/workspace')
const selected: ExecutableInfo = { path: '/managed dir/gh', version: '2.10.0', source: 'managed' }

function runtime(selection: ExecutableInfo | null): RuntimeComparison {
  return {
    configured: null,
    managed: selection === null ? null : { path: selection.path, version: selection.version },
    system: null,
    selected: selection,
    ...(selection === null
      ? { selectionError: 'no usable GitHub CLI executable is available' }
      : {}),
    freshness: { stale: false, refreshHours: 6 },
  }
}

function service(
  selection: ExecutableInfo | null,
  auth: AuthProjection,
  platform: NodeJS.Platform = 'linux',
) {
  const resolver = {
    describe: async () => ({ comparison: runtime(selection) }),
  } as unknown as GhResolver
  const authService = { check: async () => auth } as unknown as GhAuthService
  return new GhStatusService({ resolver, auth: authService, platform, refreshHours: 6 })
}

describe('gh_status projection', () => {
  it('offers a correctly quoted owner login command when unauthenticated', async () => {
    const status = await service(selected, {
      host: 'github.com',
      state: 'unauthenticated',
      accounts: [],
      plaintextFallback: false,
    }).get(exec)
    expect(status.loginRequired).toBe(true)
    expect(status.loginCommand).toBe(
      "'/managed dir/gh' auth login --hostname github.com --web --git-protocol https",
    )
  })

  it('offers no login command when authenticated or credentials are invalid', async () => {
    const authenticated = await service(selected, {
      host: 'github.com',
      state: 'authenticated',
      accounts: [],
      plaintextFallback: false,
      activeAccount: 'alice',
    }).get(exec)
    expect(authenticated.loginRequired).toBe(false)
    expect(authenticated.loginCommand).toBeUndefined()
    const invalid = await service(selected, {
      host: 'github.com',
      state: 'invalid',
      accounts: [],
      plaintextFallback: false,
    }).get(exec, 'github.com')
    expect(invalid.loginRequired).toBe(true)
    expect(invalid.loginCommand).toBeDefined()
  })

  it('stays callable with unavailable runtime and rejects an invalid hostname', async () => {
    const unavailable = await service(null, {
      host: 'github.com',
      state: 'unavailable',
      accounts: [],
      plaintextFallback: false,
    }).get(exec)
    expect(unavailable.executable).toBeNull()
    expect(unavailable.authentication.state).toBe('unavailable')
    expect(unavailable.loginRequired).toBe(false)
    await expect(
      service(selected, {
        host: 'github.com',
        state: 'authenticated',
        accounts: [],
        plaintextFallback: false,
      }).get(exec, 'https://github.com'),
    ).rejects.toThrow('hostname')
  })

  it('quotes Windows executable paths with spaces', async () => {
    const winPath = `${String.fromCharCode(67)}:\\Program Files\\GitHub CLI\\gh.exe`
    const status = await service(
      { path: winPath, version: '2.10.0', source: 'managed' },
      { host: 'github.com', state: 'unauthenticated', accounts: [], plaintextFallback: false },
      'win32',
    ).get(exec)
    expect(status.loginCommand).toBe(
      `& '${winPath}' auth login --hostname github.com --web --git-protocol https`,
    )
  })
})
