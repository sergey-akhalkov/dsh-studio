import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import { describe, expect, it } from 'vitest'
import { resolveTodConfig } from '../src/host/config.js'
import type { TodResolver } from '../src/host/resolver.js'
import { parseTodRunArgs, TodRunPolicy } from '../src/host/run-policy.js'
import { fakeExec } from './fakes.js'

const builtinSet = new Set([
  'build',
  'code-comment',
  'completion',
  'config',
  'download',
  'issue',
  'pr',
  'project',
  'remote',
  'stack',
  'help',
  'version',
  'get-login-name',
  'get-unix-timestamp',
  'get-valid-labels',
  'get-commit-message-requirement',
])

function policy(writePolicy: 'allow' | 'ask' | 'deny', timeoutMs = 120_000) {
  const config = resolveTodConfig({ writePolicy, timeoutMs })
  const resolver = {
    select: async () => ({ path: '/bin/tod', version: '4.6.1', source: 'managed' }),
  } as unknown as TodResolver
  const help = { builtins: async () => builtinSet } as unknown as ConstructorParameters<
    typeof TodRunPolicy
  >[1]
  return { config, policy: new TodRunPolicy(resolver, help, config) }
}

function execWithArgs(args: unknown, signal = new AbortController().signal): ToolExecution {
  const exec = fakeExec(signal, '/tmp')
  return { ...exec, name: 'tod_run', arguments: args } as ToolExecution
}

const allow = async () => ({ kind: 'allow' as const })
const deny = async () => ({ kind: 'deny' as const, reason: 'upstream denied' })

describe('tod_run policy integration', () => {
  it('validates argv, cwd and bounded overrides', () => {
    const { config } = policy('allow')
    expect(parseTodRunArgs({ argv: ['pr', 'get', '1'] }, config).argv).toEqual(['pr', 'get', '1'])
    expect(() => parseTodRunArgs({ argv: [] }, config)).toThrow('non-empty')
    expect(() => parseTodRunArgs({ argv: ['pr', 'get'] }, config)).not.toThrow()
    expect(() => parseTodRunArgs({ argv: ['pr', 'get'], extra: true }, config)).toThrow(
      'unknown option',
    )
    expect(() => parseTodRunArgs({ argv: ['pr', 'get'], hostname: 'x' }, config)).toThrow(
      'unknown option',
    )
    expect(() => parseTodRunArgs({ argv: ['pr', 'get'], cwd: '' }, config)).toThrow('cwd')
    expect(() => parseTodRunArgs({ argv: ['pr', 'get'], cwd: 'a\0b' }, config)).toThrow('NUL')
    expect(() => parseTodRunArgs({ argv: ['pr', 'get'], timeoutMs: 900_001 }, config)).toThrow(
      'timeoutMs',
    )
    expect(() => parseTodRunArgs({ argv: ['pr', 'get'], maxOutputBytes: 262_145 }, config)).toThrow(
      'maxOutputBytes',
    )
  })

  it('allows reads and writes under allow but preserves downstream approvals and denials', async () => {
    const { policy: todPolicy } = policy('allow')
    const readExec = execWithArgs({ argv: ['pr', 'get', '1'] })
    await expect(todPolicy.preExecute(readExec, allow)).resolves.toEqual({ kind: 'allow' })
    const writeExec = execWithArgs({ argv: ['pr', 'add-comment', '1', '--file', 'note.md'] })
    await expect(todPolicy.preExecute(writeExec, allow)).resolves.toEqual({ kind: 'allow' })
    const denied = execWithArgs({ argv: ['pr', 'get', '1'] })
    await expect(todPolicy.preExecute(denied, deny)).resolves.toEqual({
      kind: 'deny',
      reason: 'upstream denied',
    })
  })

  it('asks under ask for writes/unclassified operations and respects upstream decisions', async () => {
    const { policy: todPolicy } = policy('ask')
    const read = execWithArgs({ argv: ['pr', 'get', '1'] })
    await expect(todPolicy.preExecute(read, allow)).resolves.toEqual({ kind: 'allow' })
    const write = execWithArgs({ argv: ['pr', 'add-comment', '1', '--file', 'note.md'] })
    const asked = await todPolicy.preExecute(write, allow)
    expect(asked.kind).toBe('ask')
    expect(JSON.stringify(asked)).not.toContain('secret')
    const denied = execWithArgs({ argv: ['pr', 'add-comment', '1', '--file', 'note.md'] })
    await expect(todPolicy.preExecute(denied, deny)).resolves.toEqual({
      kind: 'deny',
      reason: 'upstream denied',
    })
    const never = execWithArgs({ argv: ['pr', 'add-comment', '1', '--file', 'note.md'] })
    await expect(
      todPolicy.preExecute(never, async () => ({
        kind: 'deny' as const,
        reason: 'tool "tod_run" requires approval (not yet supported)',
      })),
    ).resolves.toEqual({
      kind: 'deny',
      reason: 'tool "tod_run" requires approval (not yet supported)',
    })
    const noAnswerer = execWithArgs({ argv: ['issue', 'frobnicate'] })
    await expect(
      todPolicy.preExecute(noAnswerer, async () => ({
        kind: 'deny' as const,
        reason: 'tool "tod_run" requires approval, but no approval channel is available',
      })),
    ).resolves.toEqual({
      kind: 'deny',
      reason: 'tool "tod_run" requires approval, but no approval channel is available',
    })
    expect(todPolicy.guard(write)).toBeUndefined()
  })

  it('blocks writes and unclassified calls under deny without asking', async () => {
    const { policy: todPolicy } = policy('deny')
    let called = false
    const next = async () => {
      called = true
      return { kind: 'allow' as const }
    }
    for (const argv of [
      ['pr', 'add-comment', '1', '--file', 'note.md'],
      ['issue', 'frobnicate'],
    ]) {
      const write = execWithArgs({ argv })
      await expect(todPolicy.preExecute(write, next)).resolves.toMatchObject({ kind: 'deny' })
    }
    expect(called).toBe(false)
    const read = execWithArgs({ argv: ['pr', 'get', '1'] })
    await expect(todPolicy.preExecute(read, next)).resolves.toEqual({ kind: 'allow' })
    expect(called).toBe(true)
  })

  it('denies hard blocks before approval and repeats them monotonically in the guard', async () => {
    for (const writePolicy of ['allow', 'ask', 'deny'] as const) {
      for (const argv of [
        ['config', 'get'],
        ['config', 'set', 'access-token', 'value'],
        ['download', 'https://evil.example/x', 'out'],
        ['download', '//evil.example/x', 'out'],
        ['--help', 'config', 'get', '--help=false'],
        ['issue', '--project', 'demo', 'list'],
        ['not-a-command'],
      ]) {
        const { policy: todPolicy } = policy(writePolicy)
        const blocked = execWithArgs({ argv })
        let called = false
        const next = async () => {
          called = true
          return { kind: 'allow' as const }
        }
        await expect(todPolicy.preExecute(blocked, next)).resolves.toMatchObject({ kind: 'deny' })
        expect(called).toBe(false)
        expect(todPolicy.guard(blocked)).toBeDefined()
        if (argv[0] === 'config') {
          expect(todPolicy.guard(blocked)?.reason).toContain('credential')
        }
      }
    }
  })

  it('fails closed in the guard when policy verification did not run', () => {
    const { policy: todPolicy } = policy('allow')
    const unverified = execWithArgs({ argv: ['pr', 'get', '1'] })
    expect(todPolicy.guard(unverified)?.reason).toContain('could not verify')
  })
})
