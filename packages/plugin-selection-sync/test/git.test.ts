import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { normalizeStateFile, publishSelection, runGit } from '../src/host/git.ts'

const roots: string[] = []
const STATE_FILE = 'profiles/desktop.plugins.json'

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

interface Fixture {
  readonly root: string
  readonly remote: string
  readonly local: string
}

function fixture(initial: string): Fixture {
  const root = mkdtempSync(join(tmpdir(), 'dsh-selection-git-'))
  roots.push(root)
  const remote = join(root, 'remote.git')
  const seed = join(root, 'seed')
  const local = join(root, 'local')
  git(root, ['init', '--bare', '--initial-branch=main', remote])
  git(root, ['init', '--initial-branch=main', seed])
  configure(seed)
  mkdirSync(join(seed, 'profiles'), { recursive: true })
  writeFileSync(join(seed, 'profiles', 'desktop.plugins.json'), initial)
  writeFileSync(join(seed, 'README.md'), 'seed\n')
  git(seed, ['add', '.'])
  git(seed, ['commit', '-m', 'seed'])
  git(seed, ['remote', 'add', 'origin', remote])
  git(seed, ['push', '-u', 'origin', 'main'])
  git(root, ['clone', '--quiet', remote, local])
  configure(local)
  return { root, remote, local }
}

afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
})

describe('selection publication', () => {
  it('pushes only the snapshot through plumbing without moving the local checkout', async () => {
    const { remote, local } = fixture('{"old":true}\n')
    const before = git(local, ['rev-parse', 'HEAD'])
    const content = '{"new":true}\n'
    const result = await publishSelection({
      repository: local,
      remote: 'origin',
      branch: 'main',
      stateFile: STATE_FILE,
      profile: 'desktop',
      content,
    })
    expect(result.status).toBe('pushed')
    expect(git(remote, ['show', `main:${STATE_FILE}`])).toBe(content.trimEnd())
    expect(git(remote, ['show', 'main:README.md'])).toBe('seed')
    expect(git(local, ['rev-parse', 'HEAD'])).toBe(before)
    expect(git(local, ['status', '--porcelain'])).toBe('')
    expect(git(remote, ['log', '-1', '--pretty=%s', 'main'])).toBe(
      'chore(profile): sync desktop plugin selection',
    )
    expect(git(remote, ['rev-list', '--count', 'main'])).toBe('2')
  })

  it('is a no-op when the remote already holds the exact snapshot', async () => {
    const { remote, local } = fixture('{"same":true}\n')
    const content = '{"same":true}\n'
    const result = await publishSelection({
      repository: local,
      remote: 'origin',
      branch: 'main',
      stateFile: STATE_FILE,
      profile: 'desktop',
      content,
    })
    expect(result.status).toBe('unchanged')
    expect(git(remote, ['rev-list', '--count', 'main'])).toBe('1')
  })

  it('fetches again so a concurrent main push is preserved', async () => {
    const { root, remote, local } = fixture('{"v":1}\n')
    const other = join(root, 'other')
    git(root, ['clone', '--quiet', remote, other])
    configure(other)
    writeFileSync(join(other, 'README.md'), 'concurrent\n')
    git(other, ['add', 'README.md'])
    git(other, ['commit', '-m', 'concurrent change'])
    git(other, ['push', 'origin', 'main'])

    const content = '{"v":2}\n'
    const result = await publishSelection({
      repository: local,
      remote: 'origin',
      branch: 'main',
      stateFile: STATE_FILE,
      profile: 'desktop',
      content,
    })
    expect(result.status).toBe('pushed')
    expect(git(remote, ['show', `main:${STATE_FILE}`])).toBe(content.trimEnd())
    expect(git(remote, ['show', 'main:README.md'])).toBe('concurrent')
    expect(git(remote, ['rev-list', '--count', 'main'])).toBe('3')
    const parents = git(remote, ['rev-list', '--parents', '-1', 'main']).split(' ')
    expect(parents).toHaveLength(2)
    expect(parents[1]).toBe(git(other, ['rev-parse', 'HEAD']))
  })

  it('refetches and retries after a rejected push', async () => {
    const { remote, local } = fixture('{"v":1}\n')
    const hook = join(remote, 'hooks', 'pre-receive')
    writeFileSync(
      hook,
      [
        '#!/bin/sh',
        'marker="$(git rev-parse --git-dir)/dsh-rejected-once"',
        'if [ ! -f "$marker" ]; then',
        '  : > "$marker"',
        '  echo "non-fast-forward: simulated concurrent update" >&2',
        '  exit 1',
        'fi',
        'exit 0',
        '',
      ].join('\n'),
    )
    const content = '{"v":2}\n'
    const result = await publishSelection({
      repository: local,
      remote: 'origin',
      branch: 'main',
      stateFile: STATE_FILE,
      profile: 'desktop',
      content,
    })
    expect(result.status).toBe('pushed')
    expect(existsSync(join(remote, 'dsh-rejected-once'))).toBe(true)
    expect(git(remote, ['show', `main:${STATE_FILE}`])).toBe(content.trimEnd())
    expect(git(remote, ['rev-list', '--count', 'main'])).toBe('2')
  })

  it('rejects a non-repository path and exposes non-zero git failures', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-selection-not-git-'))
    roots.push(root)
    await expect(
      publishSelection({
        repository: root,
        remote: 'origin',
        branch: 'main',
        stateFile: STATE_FILE,
        profile: 'desktop',
        content: '{}\n',
      }),
    ).rejects.toThrow(/git fetch exited/)
    await expect(runGit(['rev-parse', '--is-inside-work-tree'], root)).rejects.toThrow(/exited/)
  })
})

describe('normalizeStateFile', () => {
  it('defaults by profile and normalizes separators', () => {
    expect(normalizeStateFile(undefined, 'desktop')).toBe('profiles/desktop.plugins.json')
    expect(normalizeStateFile('profiles\\desktop.plugins.json', 'desktop')).toBe(
      'profiles/desktop.plugins.json',
    )
  })

  it.each([
    '',
    '/absolute',
    ['C:', '/absolute'].join(''),
    '../escape',
    'a/../b',
    'a//b',
    '.git/config',
    './file',
  ])('refuses %j', (value) => {
    expect(() => normalizeStateFile(value, 'desktop')).toThrow(/stateFile/)
  })
})
