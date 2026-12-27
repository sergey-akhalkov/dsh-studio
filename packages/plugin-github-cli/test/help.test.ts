import { describe, expect, it } from 'vitest'
import { HelpCatalog, parseRootCommands } from '../src/host/help.js'
import type { ExecutableInfo } from '../src/host/types.js'
import { fakeExec, outputResult, ROOT_HELP } from './fakes.js'

const executable: ExecutableInfo = { path: '/bin/gh', version: '2.10.0', source: 'managed' }
const exec = fakeExec(new AbortController().signal, '/workspace')

function catalog(
  stdoutFor: (args: string[]) => string,
  calls: string[][] = [],
  overrides: Partial<ConstructorParameters<typeof HelpCatalog>[0]> = {},
) {
  return new HelpCatalog({
    runHelp: async (_exec, _info, args) => {
      calls.push([...args])
      const stdout = stdoutFor(args)
      return outputResult({ stdout, stdoutBytes: Buffer.byteLength(stdout) })
    },
    defaultLimit: 32,
    maxLimit: 32,
    timeoutMs: 1000,
    ...overrides,
  })
}

describe('installed gh help discovery', () => {
  it('parses builtin command sections but excludes aliases and extensions', () => {
    const commands = parseRootCommands(ROOT_HELP)
    expect(commands.has('pr')).toBe(true)
    expect(commands.has('repo')).toBe(true)
    expect(commands.has('api')).toBe(true)
    expect(commands.has('auth')).toBe(true)
    expect(commands.has('extension')).toBe(true)
    expect(commands.has('help')).toBe(true)
    expect(commands.has('co')).toBe(false)
    expect(commands.has('ext')).toBe(false)
  })

  it('loads root, nested, and help-topic help without executing an action', async () => {
    const calls: string[][] = []
    const help = catalog(
      (args) =>
        args[0] === 'help'
          ? 'help topic'
          : args[0] === '--help'
            ? ROOT_HELP
            : `help for ${args.join(' ')}`,
      calls,
      { defaultLimit: 2000, maxLimit: 2000 },
    )
    const root = await help.get(exec, executable, [])
    const nested = await help.get(exec, executable, ['pr', 'create'])
    const topic = await help.get(exec, executable, ['help', 'formatting'])
    expect(root.text).toContain('CORE COMMANDS')
    expect(nested.text).toBe('help for pr create --help')
    expect(topic.text).toBe('help topic')
    expect(calls).toEqual([['--help'], ['pr', 'create', '--help'], ['help', 'formatting']])
  })

  it('caches help and invalidates on clear or executable version change', async () => {
    const calls: string[][] = []
    const help = catalog((args) => (args[0] === '--help' ? ROOT_HELP : 'nested'), calls)
    await help.get(exec, executable, ['pr', 'view'])
    await help.get(exec, executable, ['pr', 'view'])
    expect(calls).toHaveLength(1)
    help.clear()
    await help.get(exec, executable, ['pr', 'view'])
    expect(calls).toHaveLength(2)
    await help.get(exec, { ...executable, version: '2.11.0' }, ['pr', 'view'])
    expect(calls).toHaveLength(3)
    const builtins = await help.builtins(exec, executable)
    expect(calls).toHaveLength(4)
    expect(builtins.has('pr')).toBe(true)
    expect(builtins.has('co')).toBe(false)
    await help.get(exec, executable, ['pr', 'view'])
    expect(calls).toHaveLength(4)
  })

  it('pages bounded UTF-8 help text and rejects flags or oversized pages', async () => {
    const text = `aя${'x'.repeat(80)}`
    const help = catalog(() => text, [], { defaultLimit: 8, maxLimit: 8 })
    const pages: string[] = []
    let offset = 0
    while (true) {
      const page = await help.get(exec, executable, ['pr'], offset, 8)
      pages.push(page.text)
      expect(page.totalBytes).toBe(Buffer.byteLength(text))
      expect(page.offsetBytes).toBeLessThanOrEqual(offset)
      offset = page.nextOffset
      if (!page.truncated) break
    }
    expect(pages.join('')).toBe(text)
    await expect(help.get(exec, executable, ['--web'])).rejects.toThrow('command tokens')
    await expect(help.get(exec, executable, ['pr'], 0, 9)).rejects.toThrow('limit')
    await expect(help.get(exec, executable, ['pr'], -1, 8)).rejects.toThrow('offset')
  })

  it('reports failed or timed-out help without forwarding raw diagnostics', async () => {
    const help = new HelpCatalog({
      runHelp: async () =>
        outputResult({ exitCode: 1, stderr: 'bad flag ghp_abcdefghijklmnopqrstuvwxyz0123456789' }),
      defaultLimit: 32,
      maxLimit: 32,
      timeoutMs: 1000,
    })
    await expect(help.get(exec, executable, ['pr'])).rejects.toThrow('gh_help failed')
    const timedOut = new HelpCatalog({
      runHelp: async () => outputResult({ timedOut: true }),
      defaultLimit: 32,
      maxLimit: 32,
      timeoutMs: 1000,
    })
    await expect(timedOut.get(exec, executable, ['pr'])).rejects.toThrow('timed out')
    const cancelled = new HelpCatalog({
      runHelp: async () => outputResult({ cancelled: true }),
      defaultLimit: 32,
      maxLimit: 32,
      timeoutMs: 1000,
    })
    await expect(cancelled.get(exec, executable, ['pr'])).rejects.toMatchObject({
      name: 'AbortError',
    })
  })
})
