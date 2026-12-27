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
})
