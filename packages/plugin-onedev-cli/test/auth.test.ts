import { describe, expect, it } from 'vitest'
import { type TodAuthRunner, TodAuthService } from '../src/host/auth.js'
import type { ExecutableInfo } from '../src/host/types.js'
import { fakeExec, outputResult } from './fakes.js'

const executable: ExecutableInfo = { path: '/bin/tod', version: '4.6.1', source: 'managed' }
const exec = fakeExec(new AbortController().signal, '/workspace')

function runnerWith(
  responses: Readonly<Record<string, ReturnType<typeof outputResult>>>,
  calls: string[][] = [],
): TodAuthRunner {
  return async (_exec, _executable, args) => {
    calls.push([...args])
    const response = responses[args.join(' ')]
    return response ?? outputResult({ exitCode: 1, stderr: 'unexpected invocation' })
  }
}

const CONFIG_PATH = '/opt/tod-owner/config'
const MASKED_TOKEN = 'tod_***************9z9z'

function configResult(
  overrides: { serverUrl?: string; token?: string; trustCerts?: string; stderr?: string } = {},
): ReturnType<typeof outputResult> {
  const stdout = [
    `server-url=${overrides.serverUrl ?? 'https://onedev.example.com'}`,
    `access-token=${overrides.token ?? MASKED_TOKEN}`,
    `trust-certs-file=${overrides.trustCerts ?? ''}`,
  ].join('\n')
  return outputResult({
    stdout,
    stderr: overrides.stderr ?? `# config file: ${CONFIG_PATH}\n`,
  })
}

describe('sanitized OneDev CLI configuration status', () => {
  it('projects allowlisted configuration and verified login only', async () => {
    const calls: string[][] = []
    const service = new TodAuthService(
      runnerWith(
        {
          'config get': configResult({ trustCerts: '/etc/ssl/onedev-ca.pem' }),
          'get-login-name': outputResult({ stdout: 'alice\n' }),
        },
        calls,
      ),
    )
    const result = await service.check(exec, executable)
    expect(result).toEqual({
      state: 'authenticated',
      serverUrl: 'https://onedev.example.com',
      login: 'alice',
      configPath: CONFIG_PATH,
      tokenConfigured: true,
      trustCertsConfigured: true,
      credentialStorage: 'tod-config',
      message: expect.stringContaining('mode 0600'),
    })
    expect(calls).toEqual([['config', 'get'], ['get-login-name']])
    const serialized = JSON.stringify(result)
    expect(serialized).not.toContain(MASKED_TOKEN)
    expect(serialized).not.toContain('9z9z')
    expect(serialized).not.toContain('access-token')
  })

  it('reports missing configuration without throwing and never verifies a login', async () => {
    const calls: string[][] = []
    const service = new TodAuthService(
      runnerWith(
        {
          'config get': configResult({ serverUrl: '', token: '' }),
        },
        calls,
      ),
    )
    const result = await service.check(exec, executable)
    expect(result).toMatchObject({
      state: 'unauthenticated',
      tokenConfigured: false,
      trustCertsConfigured: false,
      credentialStorage: 'none',
    })
    expect(result.serverUrl).toBeUndefined()
    expect(result.message).toContain('server URL and access token are not configured')
    expect(calls).toEqual([['config', 'get']])

    const missingToken = await new TodAuthService(
      runnerWith({ 'config get': configResult({ token: '' }) }),
    ).check(exec, executable)
    expect(missingToken.state).toBe('unauthenticated')
    expect(missingToken.message).toContain('access token is not configured')
    expect(missingToken.serverUrl).toBe('https://onedev.example.com')
  })

  it('rejects invalid server URLs without echoing them', async () => {
    for (const serverUrl of [
      'https://user:password@onedev.example.com',
      'https://onedev.example.com/some/path',
      'ftp://onedev.example.com',
    ]) {
      const result = await new TodAuthService(
        runnerWith({ 'config get': configResult({ serverUrl }) }),
      ).check(exec, executable)
      expect(result.state).toBe('invalid')
      expect(result.serverUrl).toBeUndefined()
      expect(JSON.stringify(result)).not.toContain('password')
    }
  })

  it('reports invalid credentials and distinguishes network failure', async () => {
    const invalid = await new TodAuthService(
      runnerWith({
        'config get': configResult(),
        'get-login-name': outputResult({
          exitCode: 1,
          stderr:
            'failed to check version: non-successful status code received (status: 401 Unauthorized, message: Invalid account or incorrect credentials)\n',
        }),
      }),
    ).check(exec, executable)
    expect(invalid.state).toBe('invalid')
    expect(invalid.serverUrl).toBe('https://onedev.example.com')
    expect(invalid.login).toBeUndefined()
    expect(invalid.message).not.toContain('401')
    expect(invalid.message).not.toContain('credentials')

    const network = await new TodAuthService(
      runnerWith({
        'config get': configResult(),
        'get-login-name': outputResult({
          exitCode: 1,
          stderr:
            'failed to check version: Get "http://127.0.0.1:9/~api/tod/check-version": dial tcp 127.0.0.1:9: connectex: No connection could be made.\n',
        }),
      }),
    ).check(exec, executable)
    expect(network.state).toBe('network-error')
    expect(network.message).toContain('could not reach')
    expect(JSON.stringify(network)).not.toContain('127.0.0.1')

    const timeout = await new TodAuthService(
      runnerWith({
        'config get': configResult(),
        'get-login-name': outputResult({ exitCode: null, timedOut: true }),
      }),
    ).check(exec, executable)
    expect(timeout.state).toBe('network-error')

    const unknown = await new TodAuthService(
      runnerWith({
        'config get': configResult(),
        'get-login-name': outputResult({ exitCode: 1, stderr: 'something unexpected' }),
      }),
    ).check(exec, executable)
    expect(unknown.state).toBe('unknown')
    expect(unknown.message).not.toContain('something unexpected')
  })

  it('reports a missing setting or unexpected config output safely', async () => {
    const missingSetting = await new TodAuthService(
      runnerWith({
        'config get': configResult(),
        'get-login-name': outputResult({
          exitCode: 1,
          stderr: "Error: missing setting 'access-token' in /opt/tod-owner/config",
        }),
      }),
    ).check(exec, executable)
    expect(missingSetting.state).toBe('unauthenticated')

    const failed = await new TodAuthService(
      runnerWith({ 'config get': outputResult({ exitCode: 1, stderr: 'boom' }) }),
    ).check(exec, executable)
    expect(failed.state).toBe('unknown')
    expect(failed.message).not.toContain('boom')

    const unrecognized = await new TodAuthService(
      runnerWith({ 'config get': outputResult({ stdout: 'something else\n' }) }),
    ).check(exec, executable)
    expect(unrecognized.state).toBe('unknown')
    expect(unrecognized.message).toContain('no recognized configuration')

    const cancelled = new TodAuthService(
      runnerWith({ 'config get': outputResult({ cancelled: true }) }),
    )
    await expect(cancelled.check(exec, executable)).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('uses saved plugin settings when fallback config is empty and reports plugin provenance', async () => {
    const token = 'saved-plugin-token-abcdef'
    const settings = {
      serverUrl: 'https://saved.example.com',
      accessToken: token,
      trustCertsFile: '/saved/ca.pem',
    }
    const calls: string[][] = []
    const service = new TodAuthService(
      runnerWith(
        {
          'config get': configResult({ serverUrl: '', token: '', trustCerts: '' }),
          'get-login-name': outputResult({ stdout: 'bob\n' }),
        },
        calls,
      ),
      { settings: () => settings },
    )
    const result = await service.check(exec, executable)
    expect(result).toMatchObject({
      state: 'authenticated',
      serverUrl: 'https://saved.example.com',
      login: 'bob',
      tokenConfigured: true,
      trustCertsConfigured: true,
      credentialStorage: 'plugin-settings',
    })
    expect(result.message).toContain('machine-local profile settings')
    const serialized = JSON.stringify(result)
    expect(serialized).not.toContain(token)
    expect(serialized).not.toContain('/saved/ca.pem')
    expect(calls).toEqual([['config', 'get'], ['get-login-name']])
  })

  it('reports DSH credentials provenance for the shared token record', async () => {
    const token = 'saved-dsh-token-abcdef'
    const settings = {
      serverUrl: 'https://saved.example.com',
      accessToken: token,
      accessTokenSource: 'dsh-credentials' as const,
    }
    const service = new TodAuthService(
      runnerWith({
        'config get': configResult({ serverUrl: '', token: '', trustCerts: '' }),
        'get-login-name': outputResult({ stdout: 'alice\n' }),
      }),
      { settings: async () => settings },
    )
    const result = await service.check(exec, executable)
    expect(result).toMatchObject({
      state: 'authenticated',
      serverUrl: 'https://saved.example.com',
      tokenConfigured: true,
      credentialStorage: 'dsh-credentials',
    })
    expect(result.message).toContain('DSH credentials store')
    expect(JSON.stringify(result)).not.toContain(token)
  })

  it('rejects mixed provenance when the token source changes during authentication', async () => {
    let settings = {
      serverUrl: 'https://saved.example.com',
      accessToken: 'same-token',
      accessTokenSource: 'plugin-settings' as 'plugin-settings' | 'dsh-credentials',
    }
    const runner: TodAuthRunner = async (_exec, _executable, args) => {
      const key = args.join(' ')
      if (key === 'config get') {
        return configResult({ serverUrl: '', token: '', trustCerts: '' })
      }
      if (key === 'get-login-name') {
        settings = { ...settings, accessTokenSource: 'dsh-credentials' }
        return outputResult({ stdout: 'alice\n' })
      }
      return outputResult({ exitCode: 1, stderr: 'unexpected invocation' })
    }
    const result = await new TodAuthService(runner, { settings: () => settings }).check(
      exec,
      executable,
    )
    expect(result).toMatchObject({
      state: 'unknown',
      credentialStorage: 'plugin-settings',
    })
    expect(result.message).toContain('settings changed during the authentication check')
    expect(result.login).toBeUndefined()
  })

  it('keeps saved token provenance when fallback diagnostics fail', async () => {
    const token = 'saved-plugin-token-abcdef'
    const unreadable = new TodAuthService(
      runnerWith({
        'config get': outputResult({ exitCode: 1, stderr: 'boom' }),
        'get-login-name': outputResult({ stdout: 'alice\n' }),
      }),
      {
        settings: () => ({
          serverUrl: 'https://saved.example.com',
          accessToken: token,
        }),
      },
    )
    const authenticated = await unreadable.check(exec, executable)
    expect(authenticated).toMatchObject({
      state: 'authenticated',
      serverUrl: 'https://saved.example.com',
      login: 'alice',
      tokenConfigured: true,
      credentialStorage: 'plugin-settings',
    })
    expect(authenticated.message).toContain('machine-local profile settings')
    expect(JSON.stringify(authenticated)).not.toContain(token)

    const calls: string[][] = []
    const unknown = await new TodAuthService(
      runnerWith(
        {
          'config get': outputResult({ exitCode: 1, stderr: 'boom' }),
          'get-login-name': outputResult({ stdout: 'alice\n' }),
        },
        calls,
      ),
      { settings: () => ({ accessToken: token }) },
    ).check(exec, executable)
    expect(unknown).toMatchObject({
      state: 'unknown',
      tokenConfigured: true,
      credentialStorage: 'plugin-settings',
    })
    expect(unknown.message).toContain('configuration state is unknown')
    expect(JSON.stringify(unknown)).not.toContain(token)
    expect(calls).toEqual([['config', 'get']])
  })

  it('reports fallback token provenance when only server or trust settings are saved', async () => {
    const result = await new TodAuthService(
      runnerWith({
        'config get': configResult({
          serverUrl: 'https://file.example.com',
          token: MASKED_TOKEN,
        }),
        'get-login-name': outputResult({ stdout: 'alice\n' }),
      }),
      {
        settings: () => ({
          serverUrl: 'https://saved.example.com',
          trustCertsFile: '/saved/ca.pem',
        }),
      },
    ).check(exec, executable)
    expect(result).toMatchObject({
      state: 'authenticated',
      serverUrl: 'https://saved.example.com',
      tokenConfigured: true,
      trustCertsConfigured: true,
      credentialStorage: 'tod-config',
    })
    expect(result.message).toContain('mode 0600')
    expect(JSON.stringify(result)).not.toContain('/saved/ca.pem')

    const missingToken = await new TodAuthService(
      runnerWith({
        'config get': configResult({
          serverUrl: 'https://file.example.com',
          token: '',
        }),
      }),
      { settings: () => ({ serverUrl: 'https://saved.example.com' }) },
    ).check(exec, executable)
    expect(missingToken).toMatchObject({
      state: 'unauthenticated',
      serverUrl: 'https://saved.example.com',
      tokenConfigured: false,
      credentialStorage: 'none',
    })
    expect(missingToken.message).toContain('access token is not configured')
    expect(missingToken.message).toContain('Settings → Plugins → OneDev CLI')
  })

  it('guides replacement of an invalid saved token without exposing fallback output', async () => {
    const token = 'saved-bad-token-abcdef'
    const result = await new TodAuthService(
      runnerWith({
        'config get': configResult(),
        'get-login-name': outputResult({
          exitCode: 1,
          stderr:
            'failed to check version: non-successful status code received (status: 401 Unauthorized)\n',
        }),
      }),
      {
        settings: () => ({
          serverUrl: 'https://saved.example.com',
          accessToken: token,
        }),
      },
    ).check(exec, executable)
    expect(result).toMatchObject({
      state: 'invalid',
      credentialStorage: 'plugin-settings',
      tokenConfigured: true,
    })
    expect(result.message).toContain('saved plugin token must be replaced')
    expect(result.message).toContain('Settings → Plugins → OneDev CLI')
    expect(result.message).not.toContain('401')
    expect(JSON.stringify(result)).not.toContain(token)
  })

  it.each(['config get', 'get-login-name'] as const)(
    'rejects mixed authentication results when settings change during %s',
    async (changedDuring) => {
      let settings: { serverUrl?: string; accessToken?: string } = {
        serverUrl: 'https://saved.example.com',
        accessToken: 'first-token',
      }
      const calls: string[][] = []
      const runner: TodAuthRunner = async (_exec, _executable, args) => {
        const key = args.join(' ')
        calls.push([...args])
        if (key === 'config get') {
          const result = configResult({ serverUrl: '', token: '', trustCerts: '' })
          if (changedDuring === 'config get')
            settings = { ...settings, accessToken: 'second-token' }
          return result
        }
        if (key === 'get-login-name') {
          if (changedDuring === 'get-login-name')
            settings = { ...settings, accessToken: 'second-token' }
          return outputResult({ stdout: 'alice\n' })
        }
        return outputResult({ exitCode: 1, stderr: 'unexpected invocation' })
      }
      const result = await new TodAuthService(runner, { settings: () => settings }).check(
        exec,
        executable,
      )
      expect(result).toMatchObject({
        state: 'unknown',
        tokenConfigured: true,
        credentialStorage: 'plugin-settings',
      })
      expect(result.message).toContain('settings changed during the authentication check')
      expect(result.login).toBeUndefined()
      expect(result.message).not.toContain('first-token')
      expect(result.message).not.toContain('second-token')
      expect(calls).toEqual(
        changedDuring === 'config get'
          ? [['config', 'get']]
          : [['config', 'get'], ['get-login-name']],
      )
    },
  )
})
