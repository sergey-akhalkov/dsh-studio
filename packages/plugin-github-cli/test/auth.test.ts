import { describe, expect, it } from 'vitest'
import { type GhAuthRunner, GhAuthService } from '../src/host/auth.js'
import type { ExecutableInfo } from '../src/host/types.js'
import { fakeExec, outputResult } from './fakes.js'

const executable: ExecutableInfo = { path: '/bin/gh', version: '2.10.0', source: 'managed' }
const exec = fakeExec(new AbortController().signal, '/workspace')

function runnerWith(
  responses: Array<ReturnType<typeof outputResult>>,
  calls: string[][] = [],
): GhAuthRunner {
  let index = 0
  return async (_exec, _executable, args) => {
    calls.push([...args])
    const response = responses[Math.min(index, responses.length - 1)]
    index += 1
    return response ?? outputResult()
  }
}

function accountsJson(accounts: Array<Record<string, unknown>>, host = 'github.com'): string {
  return JSON.stringify({ hosts: { [host]: accounts } })
}

describe('sanitized GitHub CLI authentication status', () => {
  it('projects successful accounts, active selection and credential source only', async () => {
    const service = new GhAuthService(
      runnerWith([
        outputResult({
          stdout: accountsJson([
            {
              host: 'github.com',
              login: 'alice',
              active: false,
              state: 'success',
              tokenSource: 'keyring',
              token: 'ghp_should_never_escape',
            },
            {
              host: 'github.com',
              login: 'bob',
              active: true,
              state: 'success',
              tokenSource: 'keyring',
            },
          ]),
        }),
      ]),
    )
    const result = await service.check(exec, executable, 'github.com')
    expect(result.state).toBe('authenticated')
    expect(result.activeAccount).toBe('bob')
    expect(result.accounts).toEqual([
      {
        host: 'github.com',
        login: 'alice',
        active: false,
        valid: true,
        verification: 'valid',
        credentialSource: 'keyring',
      },
      {
        host: 'github.com',
        login: 'bob',
        active: true,
        valid: true,
        verification: 'valid',
        credentialSource: 'keyring',
      },
    ])
    expect(JSON.stringify(result)).not.toContain('ghp_')
    expect(JSON.stringify(result)).not.toContain('token"')
  })

  it('reports invalid credentials even when gh exits zero and distinguishes network failure', async () => {
    const invalid = new GhAuthService(
      runnerWith([
        outputResult({
          exitCode: 0,
          stdout: accountsJson([
            {
              host: 'github.com',
              login: 'alice',
              active: true,
              state: 'error',
              tokenSource: 'keyring',
            },
          ]),
        }),
      ]),
    )
    const invalidResult = await invalid.check(exec, executable, 'github.com')
    expect(invalidResult.state).toBe('invalid')
    expect(invalidResult.accounts[0]?.valid).toBe(false)
    expect(invalidResult.accounts[0]?.verification).toBe('invalid')

    const network = new GhAuthService(
      runnerWith([
        outputResult({
          exitCode: 1,
          stderr: 'error connecting to api.github.com: dial tcp: i/o timeout',
        }),
      ]),
    )
    const networkResult = await network.check(exec, executable, 'github.com')
    expect(networkResult.state).toBe('network-error')
    expect(networkResult.message).toContain('could not reach')
    expect(JSON.stringify(networkResult)).not.toContain('dial tcp')

    const loggedOut = new GhAuthService(
      runnerWith([
        outputResult({
          exitCode: 1,
          stderr: 'You are not logged into any GitHub hosts. Run gh auth login.',
        }),
      ]),
    )
    expect((await loggedOut.check(exec, executable, 'github.com')).state).toBe('unauthenticated')
  })

  it('reports plaintext fallback without enabling it', async () => {
    const service = new GhAuthService(
      runnerWith([
        outputResult({
          stdout: accountsJson([
            {
              host: 'github.com',
              login: 'alice',
              active: true,
              state: 'success',
              tokenSource: 'file',
            },
          ]),
        }),
      ]),
    )
    const result = await service.check(exec, executable, 'github.com')
    expect(result.plaintextFallback).toBe(true)
    expect(result.accounts[0]?.credentialSource).toBe('plaintext')
    expect(result.message).toContain('plaintext')
  })

  it('maps timeout to network-error and prefers the active account state', async () => {
    const timeout = new GhAuthService(
      runnerWith([
        outputResult({
          exitCode: 0,
          stdout: accountsJson([
            {
              host: 'github.com',
              login: 'alice',
              active: true,
              state: 'timeout',
              tokenSource: '/home/alice/.config/gh/hosts.yml',
            },
            {
              host: 'github.com',
              login: 'bob',
              active: false,
              state: 'success',
              tokenSource: 'keyring',
            },
          ]),
        }),
      ]),
    )
    const timeoutResult = await timeout.check(exec, executable, 'github.com')
    expect(timeoutResult.state).toBe('network-error')
    expect(timeoutResult.accounts[0]).toMatchObject({
      login: 'alice',
      active: true,
      valid: false,
      verification: 'network-error',
      credentialSource: 'plaintext',
    })
    expect(timeoutResult.plaintextFallback).toBe(true)
    expect(JSON.stringify(timeoutResult)).not.toContain('hosts.yml')
    expect(JSON.stringify(timeoutResult)).not.toContain('/home/alice')

    const expired = new GhAuthService(
      runnerWith([
        outputResult({
          exitCode: 0,
          stdout: accountsJson([
            {
              host: 'github.com',
              login: 'alice',
              active: true,
              state: 'refresh_expired',
              tokenSource: 'keyring',
            },
            {
              host: 'github.com',
              login: 'bob',
              active: false,
              state: 'success',
              tokenSource: 'keyring',
            },
          ]),
        }),
      ]),
    )
    const expiredResult = await expired.check(exec, executable, 'github.com')
    expect(expiredResult.state).toBe('invalid')
    expect(expiredResult.accounts[0]?.verification).toBe('invalid')

    const errored = new GhAuthService(
      runnerWith([
        outputResult({
          exitCode: 0,
          stdout: accountsJson([
            {
              host: 'github.com',
              login: 'alice',
              active: true,
              state: 'error',
              tokenSource: '.config/gh/hosts.yml',
            },
          ]),
        }),
      ]),
    )
    const erroredResult = await errored.check(exec, executable, 'github.com')
    expect(erroredResult.state).toBe('invalid')
    expect(erroredResult.accounts[0]?.credentialSource).toBe('plaintext')
    expect(erroredResult.accounts[0]?.verification).toBe('invalid')
    expect(JSON.stringify(erroredResult)).not.toContain('hosts.yml')

    const unknown = new GhAuthService(
      runnerWith([
        outputResult({
          exitCode: 0,
          stdout: accountsJson([
            { host: 'github.com', login: 'alice', active: true, state: 'mystery' },
          ]),
        }),
      ]),
    )
    expect((await unknown.check(exec, executable, 'github.com')).state).toBe('unknown')
  })

  it('uses --no-refresh when supported and caches the fallback for older gh', async () => {
    const calls: string[][] = []
    const modern = new GhAuthService(
      runnerWith(
        [
          outputResult({
            stdout: accountsJson([
              { login: 'alice', active: true, state: 'success', tokenSource: 'keyring' },
            ]),
          }),
        ],
        calls,
      ),
    )
    await modern.check(exec, executable, 'github.com')
    await modern.check(exec, executable, 'github.com')
    expect(calls[0]).toEqual(['auth', 'status', '--json', 'hosts', '--no-refresh'])
    expect(calls[1]).toEqual(calls[0])

    const oldCalls: string[][] = []
    const old = new GhAuthService(
      runnerWith(
        [
          outputResult({ exitCode: 1, stderr: 'unknown flag: --no-refresh' }),
          outputResult({
            stdout: accountsJson([
              { login: 'alice', active: true, state: 'success', tokenSource: 'keyring' },
            ]),
          }),
          outputResult({
            stdout: accountsJson([
              { login: 'alice', active: true, state: 'success', tokenSource: 'keyring' },
            ]),
          }),
        ],
        oldCalls,
      ),
    )
    await old.check(exec, executable, 'github.com')
    expect(oldCalls[0]).toEqual(['auth', 'status', '--json', 'hosts', '--no-refresh'])
    expect(oldCalls[1]).toEqual(['auth', 'status', '--json', 'hosts'])
    await old.check(exec, executable, 'github.com')
    expect(oldCalls[2]).toEqual(['auth', 'status', '--json', 'hosts'])
  })
})
