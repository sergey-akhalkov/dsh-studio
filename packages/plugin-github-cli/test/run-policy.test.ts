import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import { describe, expect, it } from 'vitest'
import { resolveGhConfig } from '../src/host/config.js'
import type { GhResolver } from '../src/host/resolver.js'
import { GhRunPolicy, parseGhRunArgs } from '../src/host/run-policy.js'
import { fakeExec } from './fakes.js'

const builtinSet = new Set([
  'pr',
  'issue',
  'repo',
  'api',
  'auth',
  'secret',
  'alias',
  'extension',
  'run',
  'workflow',
  'help',
  'status',
  'search',
])

function policy(writePolicy: 'allow' | 'ask' | 'deny', timeoutMs = 120_000) {
  const config = resolveGhConfig({ writePolicy, timeoutMs })
  const resolver = {
    select: async () => ({ path: '/bin/gh', version: '2.10.0', source: 'managed' }),
  } as unknown as GhResolver
  const help = { builtins: async () => builtinSet } as unknown as ConstructorParameters<
    typeof GhRunPolicy
  >[1]
  return { config, policy: new GhRunPolicy(resolver, help, config) }
}

function execWithArgs(args: unknown, signal = new AbortController().signal): ToolExecution {
  const exec = fakeExec(signal, '/tmp')
  return { ...exec, name: 'gh_run', arguments: args } as ToolExecution
}

const allow = async () => ({ kind: 'allow' as const })
const deny = async () => ({ kind: 'deny' as const, reason: 'upstream denied' })

describe('gh_run policy integration', () => {
  it('validates argv, context conflicts and bounded overrides', () => {
    const { config } = policy('allow')
    expect(parseGhRunArgs({ argv: ['pr', 'view', '1'] }, config).argv).toEqual(['pr', 'view', '1'])
    expect(() => parseGhRunArgs({ argv: [] }, config)).toThrow('non-empty')
    expect(() => parseGhRunArgs({ argv: ['pr', 'view'], extra: true }, config)).toThrow(
      'unknown option',
    )
    expect(() => parseGhRunArgs({ argv: ['pr', 'view'], hostname: 'bad/host' }, config)).toThrow(
      'hostname',
    )
    expect(() =>
      parseGhRunArgs({ argv: ['pr', 'view', '-R', 'a/b'], repo: 'a/b' }, config),
    ).toThrow('conflicts')
    expect(() =>
      parseGhRunArgs({ argv: ['pr', 'view'], hostname: 'ghe.test', repo: 'other/a/b' }, config),
    ).toThrow('different')
    expect(() => parseGhRunArgs({ argv: ['pr', 'view'], timeoutMs: 900_001 }, config)).toThrow(
      'timeoutMs',
    )
    expect(() => parseGhRunArgs({ argv: ['pr', 'view'], maxOutputBytes: 262_145 }, config)).toThrow(
      'maxOutputBytes',
    )
  })

  it('allows reads and writes under allow but preserves downstream approvals and denials', async () => {
    const { policy: ghPolicy } = policy('allow')
    const readExec = execWithArgs({ argv: ['pr', 'view', '1'] })
    await expect(ghPolicy.preExecute(readExec, allow)).resolves.toEqual({ kind: 'allow' })
    const writeExec = execWithArgs({ argv: ['pr', 'comment', '1', '--body', 'x'] })
    await expect(ghPolicy.preExecute(writeExec, allow)).resolves.toEqual({ kind: 'allow' })
    const denied = execWithArgs({ argv: ['pr', 'view', '1'] })
    await expect(ghPolicy.preExecute(denied, deny)).resolves.toEqual({
      kind: 'deny',
      reason: 'upstream denied',
    })
  })

  it('asks under ask for writes/unclassified operations and respects upstream decisions', async () => {
    const { policy: ghPolicy } = policy('ask')
    const read = execWithArgs({ argv: ['pr', 'view', '1'] })
    await expect(ghPolicy.preExecute(read, allow)).resolves.toEqual({ kind: 'allow' })
    const write = execWithArgs({ argv: ['pr', 'comment', '1', '--body', 'x'] })
    const asked = await ghPolicy.preExecute(write, allow)
    expect(asked.kind).toBe('ask')
    expect(JSON.stringify(asked)).not.toContain('secret')
    const denied = execWithArgs({ argv: ['pr', 'comment', '1', '--body', 'x'] })
    await expect(ghPolicy.preExecute(denied, deny)).resolves.toEqual({
      kind: 'deny',
      reason: 'upstream denied',
    })
    const never = execWithArgs({ argv: ['pr', 'comment', '1', '--body', 'x'] })
    await expect(
      ghPolicy.preExecute(never, async () => ({
        kind: 'deny' as const,
        reason: 'tool "gh_run" requires approval (not yet supported)',
      })),
    ).resolves.toEqual({
      kind: 'deny',
      reason: 'tool "gh_run" requires approval (not yet supported)',
    })
    const noAnswerer = execWithArgs({ argv: ['issue', 'frobnicate'] })
    await expect(
      ghPolicy.preExecute(noAnswerer, async () => ({
        kind: 'deny' as const,
        reason: 'tool "gh_run" requires approval, but no approval channel is available',
      })),
    ).resolves.toEqual({
      kind: 'deny',
      reason: 'tool "gh_run" requires approval, but no approval channel is available',
    })
    expect(ghPolicy.guard(write)).toBeUndefined()
  })

  it('blocks writes under deny without asking and does not call next', async () => {
    const { policy: ghPolicy } = policy('deny')
    let called = false
    const next = async () => {
      called = true
      return { kind: 'allow' as const }
    }
    const write = execWithArgs({ argv: ['pr', 'comment', '1', '--body', 'x'] })
    await expect(ghPolicy.preExecute(write, next)).resolves.toMatchObject({ kind: 'deny' })
    expect(called).toBe(false)
    const read = execWithArgs({ argv: ['pr', 'view', '1'] })
    await expect(ghPolicy.preExecute(read, next)).resolves.toEqual({ kind: 'allow' })
    expect(called).toBe(true)
  })

  it('denies hard blocks before approval and repeats them monotonically in the guard', async () => {
    for (const writePolicy of ['allow', 'ask', 'deny'] as const) {
      for (const argv of [
        ['auth', 'token'],
        ['--help', 'auth', 'token', '--help=false'],
        ['--help', 'api', 'repos/o/r', '-X', 'DELETE', '--help=false'],
        ['repo', '--public', 'view', 'create'],
        ['secret', '--no-repos-selected', 'list', 'set', '--body', 'fixture', '--org', 'example'],
      ]) {
        const { policy: ghPolicy } = policy(writePolicy)
        const blocked = execWithArgs({ argv })
        let called = false
        const next = async () => {
          called = true
          return { kind: 'allow' as const }
        }
        await expect(ghPolicy.preExecute(blocked, next)).resolves.toMatchObject({ kind: 'deny' })
        expect(called).toBe(false)
        expect(ghPolicy.guard(blocked)).toBeDefined()
        if (argv[0] === 'auth') expect(ghPolicy.guard(blocked)?.reason).toContain('credential')
      }
    }
  })

  it('fails closed in the guard when policy verification did not run', () => {
    const { policy: ghPolicy } = policy('allow')
    const unverified = execWithArgs({ argv: ['pr', 'view', '1'] })
    expect(ghPolicy.guard(unverified)?.reason).toContain('could not verify')
  })
})
