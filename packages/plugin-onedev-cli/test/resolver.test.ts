import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { loginCommand, TodResolver } from '../src/host/resolver.js'
import { TodRuntimeManager } from '../src/host/runtime.js'

let temp: string | undefined

afterEach(async () => {
  if (temp !== undefined) await rm(temp, { recursive: true, force: true })
  temp = undefined
})

async function workspace(): Promise<string> {
  temp = await mkdtemp(join(tmpdir(), 'dsh-tod-resolver-'))
  return temp
}

describe('OneDev CLI executable selection', () => {
  it('prefers a valid explicit override and reports all copies', async () => {
    const root = await workspace()
    const cache = join(root, 'cache')
    const managedDir = join(cache, 'versions', '1.1.0')
    mkdirSync(managedDir, { recursive: true })
    writeFileSync(join(managedDir, 'tod.exe'), 'managed')
    const config = join(root, 'configured tod.exe')
    writeFileSync(config, 'configured')
    const systemDir = join(root, 'system')
    mkdirSync(systemDir)
    writeFileSync(join(systemDir, 'tod.exe'), 'system')
    const versions = new Map([
      [config, '9.0.0'],
      [join(managedDir, 'tod.exe'), '1.1.0'],
      [join(systemDir, 'tod.exe'), '2.0.0'],
    ])
    const manager = new TodRuntimeManager({
      cacheDir: cache,
      platform: 'win32',
      arch: 'x64',
      probe: async (executable, version) => versions.get(executable) === version,
    })
    const resolver = new TodResolver({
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
    expect(comparison.system?.path).toBe(join(systemDir, 'tod.exe'))
  })

  it('fails an invalid override instead of silently falling back', async () => {
    const root = await workspace()
    const manager = new TodRuntimeManager({
      cacheDir: join(root, 'cache'),
      probe: async () => false,
    })
    const resolver = new TodResolver({
      manager,
      configuredExecutable: join(root, 'missing-tod'),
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
    const system = join(systemDir, 'tod.exe')
    writeFileSync(system, 'system')
    const manager = new TodRuntimeManager({
      cacheDir: join(root, 'cache'),
      platform: 'win32',
      probe: async () => false,
    })
    const resolver = new TodResolver({
      manager,
      platform: 'win32',
      probeVersion: async (executable) => (executable === system ? '4.6.1' : undefined),
      pathValue: () => systemDir,
    })
    await expect(resolver.select()).resolves.toEqual({
      path: system,
      version: '4.6.1',
      source: 'system',
    })
  })

  it('formats quoted owner configuration instructions', () => {
    const winTod = `${String.fromCharCode(67)}:\\Program Files\\OneDev\\tod.exe`
    expect(loginCommand(winTod, 'win32')).toBe(
      [
        '& {',
        '  $previousTodXdg = $env:XDG_CONFIG_HOME',
        '  try {',
        "    $env:XDG_CONFIG_HOME = Join-Path $HOME '.config'",
        `    & '${winTod}' config set`,
        '  } finally {',
        '    $env:XDG_CONFIG_HOME = $previousTodXdg',
        '  }',
        '}',
      ].join('\n'),
    )
    const drive = String.fromCharCode(67)
    const quotedWin = `${drive}:\\Program Files\\O'Brien\\tod.exe`
    const command = loginCommand(quotedWin, 'win32')
    expect(command).toBe(
      [
        '& {',
        '  $previousTodXdg = $env:XDG_CONFIG_HOME',
        '  try {',
        "    $env:XDG_CONFIG_HOME = Join-Path $HOME '.config'",
        `    & '${drive}:\\Program Files\\O''Brien\\tod.exe' config set`,
        '  } finally {',
        '    $env:XDG_CONFIG_HOME = $previousTodXdg',
        '  }',
        '}',
      ].join('\n'),
    )
    if (process.platform === 'win32') {
      const script = [
        '$errors = $null',
        '$tokens = $null',
        '[System.Management.Automation.Language.Parser]::ParseInput($env:DSH_TOD_LOGIN_COMMAND, [ref]$tokens, [ref]$errors) | Out-Null',
        'if ($errors.Count -gt 0) { $errors | ForEach-Object { Write-Error $_.Message }; exit 1 }',
      ].join('; ')
      const parsed = spawnSync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', script],
        {
          encoding: 'utf8',
          env: { ...process.env, DSH_TOD_LOGIN_COMMAND: command },
        },
      )
      expect(parsed.error).toBeUndefined()
      expect(parsed.stderr).toBe('')
      expect(parsed.status).toBe(0)
    }
    expect(loginCommand("/tmp/it's tod", 'linux')).toBe(
      "env XDG_CONFIG_HOME=\"$HOME/.config\" '/tmp/it'\\''s tod' config set",
    )
  })
})
