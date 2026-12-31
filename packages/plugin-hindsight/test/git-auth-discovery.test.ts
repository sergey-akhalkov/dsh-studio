import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  ghCliTokenForHost,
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
    ).toBe('tod_stored_token')
    expect(
      await onedevCliTokenForRemote(credentials, 'https://github.com/org/memory.git', directory),
    ).toBeUndefined()
  })
})
