import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  GhResolver,
  loginCommand,
  validateHostname,
  validateRepoContext,
} from '../src/host/resolver.js'
import { GhRuntimeManager } from '../src/host/runtime.js'

let temp: string | undefined

afterEach(async () => {
  if (temp !== undefined) await rm(temp, { recursive: true, force: true })
  temp = undefined
})

async function workspace(): Promise<string> {
  temp = await mkdtemp(join(tmpdir(), 'dsh-gh-resolver-'))
  return temp
}

describe('GitHub CLI executable selection', () => {
  it('prefers a valid explicit override and reports all copies', async () => {
    const root = await workspace()
    const cache = join(root, 'cache')
    const managedDir = join(cache, 'versions', '1.1.0')
    mkdirSync(managedDir, { recursive: true })
    writeFileSync(join(managedDir, 'gh.exe'), 'managed')
    const config = join(root, 'configured gh.exe')
    writeFileSync(config, 'configured')
    const systemDir = join(root, 'system')
    mkdirSync(systemDir)
    writeFileSync(join(systemDir, 'gh.exe'), 'system')
    const versions = new Map([
      [config, '9.0.0'],
      [join(managedDir, 'gh.exe'), '1.1.0'],
      [join(systemDir, 'gh.exe'), '2.0.0'],
    ])
    const manager = new GhRuntimeManager({
      cacheDir: cache,
      platform: 'win32',
      arch: 'x64',
      probe: async (executable, version) => versions.get(executable) === version,
    })
    const resolver = new GhResolver({
      manager,
      configuredExecutable: config,
      platform: 'win32',
      probeVersion: async (executable) => versions.get(executable),
      pathValue: () => `${join(managedDir)};${systemDir}`,
    })
    const selected = await resolver.select()
    expect(selected).toEqual({ path: config, version: '9.0.0', source: 'configured' })
    const { comparison } = await resolver.describe(6)
    expect(comparison.configured?.version).toBe('9.0.0')
    expect(comparison.managed?.version).toBe('1.1.0')
    expect(comparison.system?.version).toBe('2.0.0')
    expect(comparison.system?.path).toBe(join(systemDir, 'gh.exe'))
  })

  it('fails an invalid override instead of silently falling back', async () => {
    const root = await workspace()
    const manager = new GhRuntimeManager({
      cacheDir: join(root, 'cache'),
      probe: async () => false,
    })
    const resolver = new GhResolver({
      manager,
      configuredExecutable: join(root, 'missing-gh'),
      probeVersion: async () => undefined,
      pathValue: () => '',
    })
    await expect(resolver.select()).rejects.toThrow('could not be resolved or probed')
    const { comparison } = await resolver.describe(6)
    expect(comparison.selected).toBeNull()
    expect(comparison.selectionError).toContain('could not be resolved')
  })

  it('uses a probed PATH copy when the managed cache is absent', async () => {
    const root = await workspace()
    const systemDir = join(root, 'system')
    mkdirSync(systemDir)
    const system = join(systemDir, 'gh.exe')
    writeFileSync(system, 'system')
    const manager = new GhRuntimeManager({
      cacheDir: join(root, 'cache'),
      platform: 'win32',
      probe: async () => false,
    })
    const resolver = new GhResolver({
      manager,
      platform: 'win32',
      probeVersion: async (executable) => (executable === system ? '2.0.0' : undefined),
      pathValue: () => systemDir,
    })
    await expect(resolver.select()).resolves.toEqual({
      path: system,
      version: '2.0.0',
      source: 'system',
    })
  })

  it('formats quoted owner login instructions and validates context', () => {
    const winGh = `${String.fromCharCode(67)}:\\Program Files\\GitHub CLI\\gh.exe`
    expect(loginCommand(winGh, 'github.com', 'win32')).toBe(
      `& '${winGh}' auth login --hostname github.com --web --git-protocol https`,
    )
    const drive = String.fromCharCode(67)
    const quotedWin = `${drive}:\\Program Files\\O'Brien\\gh.exe`
    const command = loginCommand(quotedWin, 'github.com', 'win32')
    expect(command).toBe(
      `& '${drive}:\\Program Files\\O''Brien\\gh.exe' auth login --hostname github.com --web --git-protocol https`,
    )
    if (process.platform === 'win32') {
      const script = [
        '$errors = $null',
        '$tokens = $null',
        '[System.Management.Automation.Language.Parser]::ParseInput($env:DSH_GH_LOGIN_COMMAND, [ref]$tokens, [ref]$errors) | Out-Null',
        'if ($errors.Count -gt 0) { $errors | ForEach-Object { Write-Error $_.Message }; exit 1 }',
      ].join('; ')
      const parsed = spawnSync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', script],
        {
          encoding: 'utf8',
          env: { ...process.env, DSH_GH_LOGIN_COMMAND: command },
        },
      )
      expect(parsed.error).toBeUndefined()
      expect(parsed.stderr).toBe('')
      expect(parsed.status).toBe(0)
    }
    expect(loginCommand("/tmp/it's gh", 'github.enterprise.test', 'linux')).toBe(
      "'/tmp/it'\\''s gh' auth login --hostname github.enterprise.test --web --git-protocol https",
    )
    expect(validateHostname(undefined)).toBe('github.com')
    expect(validateHostname('ghe.example:8443')).toBe('ghe.example:8443')
    expect(() => validateHostname('https://github.com')).toThrow('hostname')
    expect(() => validateHostname('github.com; rm')).toThrow('hostname')
    expect(validateRepoContext('owner/repo')).toBe('owner/repo')
    expect(validateRepoContext('ghe.example/owner/repo.name')).toBe('ghe.example/owner/repo.name')
    expect(() => validateRepoContext('https://github.com/a/b')).toThrow('repo')
  })
})
