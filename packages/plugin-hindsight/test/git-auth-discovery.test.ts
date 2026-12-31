import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  findGhExecutable,
  ghCliTokenForHost,
  githubCliExecutableFromPatch,
  onedevCliTokenForRemote,
  onedevServerUrlFromPatch,
} from '../lib/git-auth-discovery.js'

const tempDirs: string[] = []

afterEach(() => {
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true })
})

describe('Git CLI credential discovery', () => {
  it('uses the GitHub CLI token for the matching GitHub host', () => {
    let calls: string[] = []
    const token = ghCliTokenForHost('github.com', {
      executable: 'gh',
      run: (executable, args) => {
        calls = [executable, ...args]
        return { status: 0, stdout: 'ghs_discovered\n' }
      },
    })
    expect(token).toBe('ghs_discovered')
    expect(calls).toEqual(['gh', 'auth', 'token', '--hostname', 'github.com'])
  })

  it('treats a missing executable, failed command, empty token or empty host as unavailable', () => {
    const empty = mkdtempSync(join(tmpdir(), 'dsh-hindsight-gh-empty-'))
    tempDirs.push(empty)
    expect(
      findGhExecutable({ PATH: empty, LOCALAPPDATA: empty }, { platform: 'win32' }),
    ).toBeUndefined()
    expect(
      ghCliTokenForHost('github.com', {
        executable: 'gh',
        run: () => ({ status: 1, stdout: 'ignored-token\n' }),
      }),
    ).toBeUndefined()
    expect(
      ghCliTokenForHost('github.com', {
        executable: 'gh',
        run: () => ({ status: 0, stdout: ' \n' }),
      }),
    ).toBeUndefined()
    expect(
      ghCliTokenForHost('', {
        executable: 'gh',
        run: () => ({ status: 0, stdout: 'ignored-token\n' }),
      }),
    ).toBeUndefined()
  })

  it('finds the active or installed plugin-managed GitHub CLI executable', () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-hindsight-gh-managed-'))
    tempDirs.push(root)
    const base = join(root, 'dsh-studio', 'github-cli')
    const versionDir = join(base, 'versions', '2.108.0')
    mkdirSync(versionDir, { recursive: true })
    const executable = join(versionDir, 'gh.exe')
    writeFileSync(executable, '')
    writeFileSync(join(base, 'active.json'), JSON.stringify({ version: '2.108.0' }))
    expect(findGhExecutable({ PATH: '', LOCALAPPDATA: root }, { platform: 'win32' })).toBe(
      executable,
    )
    rmSync(join(base, 'active.json'))
    expect(findGhExecutable({ PATH: '', LOCALAPPDATA: root }, { platform: 'win32' })).toBe(
      executable,
    )
  })

  it('reuses the stored OneDev token only for the configured OneDev origin', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'dsh-hindsight-git-auth-'))
    tempDirs.push(directory)
    writeFileSync(
      join(directory, 'cordis.patch.yml'),
      '- id: dsh-studio-onedev-cli\n  config:\n    serverUrl: "https://onedev.example.com"\n',
      'utf8',
    )
    expect(onedevServerUrlFromPatch(directory)).toBe('https://onedev.example.com')
    const credentials = {
      readRecord: async (key: string) =>
        key === 'dsh-studio-onedev-cli/access-token'
          ? { kind: 'api-key', key: 'tod_stored_token' }
          : undefined,
    }
    expect(
      await onedevCliTokenForRemote(
        credentials,
        'https://onedev.example.com/org/memory.git',
        directory,
      ),
    ).toEqual({ token: 'tod_stored_token' })
    expect(
      await onedevCliTokenForRemote(credentials, 'https://github.com/org/memory.git', directory),
    ).toEqual({})
    expect(
      await onedevCliTokenForRemote(
        {
          readRecord: async () => {
            throw new Error('unreadable record')
          },
        },
        'https://onedev.example.com/org/memory.git',
        directory,
      ),
    ).toEqual({ unreadable: true })
    expect(
      await onedevCliTokenForRemote(
        { readRecord: async () => ({ kind: 'api-key', key: '  ' }) },
        'https://onedev.example.com/org/memory.git',
        directory,
      ),
    ).toEqual({ unreadable: true })
  })

  it('reads the configured GitHub CLI executable and honors an explicit path outside PATH', () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-hindsight-gh-config-'))
    tempDirs.push(root)
    const profile = join(root, 'profile')
    const bin = join(root, 'bin')
    mkdirSync(profile, { recursive: true })
    mkdirSync(bin, { recursive: true })
    const explicit = join(bin, 'gh.exe')
    writeFileSync(explicit, '')
    writeFileSync(
      join(profile, 'cordis.patch.yml'),
      '- id: dsh-studio-github-cli\n  config:\n    executable: "' +
        explicit.replaceAll('\\', '\\\\') +
        '"\n',
      'utf8',
    )
    expect(githubCliExecutableFromPatch(profile)).toBe(explicit)
    expect(findGhExecutable({ PATH: bin, LOCALAPPDATA: '' }, { platform: 'win32' })).toBe(explicit)
    expect(
      findGhExecutable({ PATH: '', LOCALAPPDATA: '' }, { platform: 'win32', executable: explicit }),
    ).toBe(explicit)
    expect(
      findGhExecutable(
        { PATH: '', LOCALAPPDATA: '' },
        { platform: 'win32', executable: join(bin, 'missing.exe') },
      ),
    ).toBeUndefined()
  })
})
