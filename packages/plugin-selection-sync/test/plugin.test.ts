import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { apply, inject, name } from '../src/host/index.ts'
import { formatSelection, readSelection } from '../src/host/selection.ts'

const roots: string[] = []
const STATE_FILE = 'profiles/desktop.plugins.json'

const SETUP_PATCH = [
  '- insert:',
  '    - id: plugin-on',
  '      name: "@dsh-studio/plugin-a"',
  '    - id: plugin-off',
  '      name: "@dsh-studio/plugin-b"',
  '      disabled: true',
  '',
].join('\n')

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'Never' },
  }).trim()
}

function configure(cwd: string): void {
  git(cwd, ['config', 'user.name', 'Selection Test'])
  git(cwd, ['config', 'user.email', 'selection@example.invalid'])
}

function profileFixture(): string {
  const root = mkdtempSync(join(tmpdir(), 'dsh-selection-plugin-profile-'))
  roots.push(root)
  const setupDir = join(root, 'node_modules', '@dsh-studio', 'setup')
  mkdirSync(setupDir, { recursive: true })
  writeFileSync(join(setupDir, 'cordis.patch.yml'), SETUP_PATCH)
  writeFileSync(
    join(root, 'package.json'),
    JSON.stringify({
      dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@dsh-studio/setup'] } },
    }),
  )
  writeFileSync(join(root, 'cordis.patch.yml'), '[]\n')
  return root
}

function repositoryFixture(): { remote: string; local: string } {
  const root = mkdtempSync(join(tmpdir(), 'dsh-selection-plugin-git-'))
  roots.push(root)
  const remote = join(root, 'remote.git')
  const seed = join(root, 'seed')
  const local = join(root, 'local')
  git(root, ['init', '--bare', '--initial-branch=main', remote])
  git(root, ['init', '--initial-branch=main', seed])
  configure(seed)
  mkdirSync(join(seed, 'profiles'), { recursive: true })
  writeFileSync(join(seed, 'profiles', 'desktop.plugins.json'), '{"old":true}\n')
  git(seed, ['add', '.'])
  git(seed, ['commit', '-m', 'seed'])
  git(seed, ['remote', 'add', 'origin', remote])
  git(seed, ['push', '-u', 'origin', 'main'])
  git(root, ['clone', '--quiet', remote, local])
  configure(local)
  return { remote, local }
}

interface FakeContext {
  readonly get: (key: string) => unknown
  readonly effect: (callback: () => () => void) => void
  readonly on: (event: string, listener: () => void) => () => void
  readonly handlers: Map<string, () => void>
  readonly dispose: () => void
}

function context(profile: { dir: string; name: string }): FakeContext {
  const handlers = new Map<string, () => void>()
  const disposers: Array<() => void> = []
  return {
    handlers,
    get: (key) => (key === 'profileContext' ? profile : undefined),
    effect: (callback) => {
      disposers.push(callback())
    },
    on: (event, listener) => {
      handlers.set(event, listener)
      return () => handlers.delete(event)
    },
    dispose: () => {
      for (const disposer of disposers.reverse()) disposer()
    },
  }
}

async function waitForValue(
  read: () => string,
  expected: string,
  timeoutMs = 10_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  let last = ''
  while (Date.now() < deadline) {
    try {
      last = read()
      if (last === expected) return
    } catch {
      // The remote branch or file may not exist until the push lands.
    }
    await new Promise((resolve) => setTimeout(resolve, 75))
  }
  throw new Error(`timed out waiting for the synced snapshot; last value: ${last}`)
}

afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
})

describe('selection sync plugin', () => {
  it('identifies itself and waits for the plugin manager and profile', () => {
    expect(name).toBe('@dsh-studio/plugin-selection-sync')
    expect(inject).toEqual(['pluginManager', 'profileContext'])
  })

  it('pushes the saved selection on start and after a plugin-manager change', async () => {
    const profile = profileFixture()
    const { remote, local } = repositoryFixture()
    const ctx = context({ dir: profile, name: 'desktop' })
    apply(ctx as never, { repository: local })
    const initial = formatSelection(readSelection(profile, 'desktop'))
    await waitForValue(() => `${git(remote, ['show', `main:${STATE_FILE}`])}\n`, initial)

    writeFileSync(join(profile, 'cordis.patch.yml'), '- id: plugin-on\n  disabled: true\n')
    ctx.handlers.get('plugin-manager/changed')?.()
    const updated = formatSelection(readSelection(profile, 'desktop'))
    await waitForValue(() => `${git(remote, ['show', `main:${STATE_FILE}`])}\n`, updated)
    expect(JSON.parse(updated)).toMatchObject({
      plugins: { 'plugin-on': false, 'plugin-off': false },
    })
    await new Promise((resolve) => setTimeout(resolve, 250))
    ctx.dispose()
  })

  it('stays inert without a configured repository or in the mirrored dev profile', () => {
    const profile = profileFixture()
    const { local } = repositoryFixture()
    const unconfigured = context({ dir: profile, name: 'desktop' })
    apply(unconfigured as never, {})
    expect(unconfigured.handlers.size).toBe(0)
    const dev = context({ dir: profile, name: 'dev' })
    apply(dev as never, { repository: local })
    expect(dev.handlers.size).toBe(0)
  })
})
