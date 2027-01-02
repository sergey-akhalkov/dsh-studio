import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { rootDir } from '../lib/workspace.ts'

const INSTALLER = join(rootDir, 'install.ps1')
const SETUP_DIR = join(rootDir, 'packages/setup')
const SETUP_VERSION = (
  JSON.parse(readFileSync(join(SETUP_DIR, 'package.json'), 'utf8')) as { version: string }
).version
const PWSH = process.env.PWSH ?? 'pwsh'
const hasPwsh =
  spawnSync(PWSH, ['-NoProfile', '-NonInteractive', '-Command', 'exit 0'], {
    stdio: 'ignore',
  }).status === 0
const isWindows = process.platform === 'win32'
const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    if (!dir.startsWith(tmpdir())) throw new Error(`refusing to remove ${dir}`)
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  }
})

function write(path: string, content: string): void {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, content)
}

function writeStubCli(root: string): string {
  const stub = join(root, 'stub-dsh.ps1')
  write(
    stub,
    [
      '$ErrorActionPreference = "Stop"',
      '$arguments = @($args)',
      'if ($arguments -contains "--version") { Write-Output $env:STUB_DSH_VERSION; exit 0 }',
      '$profileName = "ci"',
      'for ($index = 0; $index -lt $arguments.Count; $index++) {',
      '  if ($arguments[$index] -eq "--profile") { $profileName = [string]$arguments[$index + 1] }',
      '}',
      'if ($arguments -contains "--dump-config") { Write-Output "- id: dsh-studio-ponytail"; exit 0 }',
      'if ($arguments -contains "plugin") {',
      '  $profileDir = Join-Path (Join-Path $env:DSH_HOME "profiles") $profileName',
      '  $manifestPath = Join-Path $profileDir "package.json"',
      '  $addIndex = [Array]::IndexOf($arguments, "add")',
      '  if ($addIndex -lt 0) { exit 1 }',
      '  $spec = [string]$arguments[$addIndex + 1]',
      '  $manifest = Get-Content -Raw -LiteralPath $manifestPath | ConvertFrom-Json',
      '  if (-not $manifest.PSObject.Properties["dependencies"]) { $manifest | Add-Member -NotePropertyName dependencies -NotePropertyValue ([pscustomobject]@{}) }',
      '  if ($spec -eq $env:STUB_SETUP_SPEC -or $spec -match "@dsh-studio/setup" -or $spec -match "packages[\\\\/]setup$") {',
      '    $manifest.dependencies | Add-Member -NotePropertyName "@dsh-studio/setup" -NotePropertyValue $spec -Force',
      '    $manifest | ConvertTo-Json -Depth 32 | Set-Content -LiteralPath $manifestPath',
      '    $packageDir = Join-Path (Join-Path $profileDir "node_modules") "@dsh-studio/setup"',
      '    New-Item -ItemType Directory -Force -Path $packageDir | Out-Null',
      '    [pscustomobject]@{ name = "@dsh-studio/setup"; version = $env:STUB_SETUP_VERSION } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $packageDir "package.json")',
      '    exit 0',
      '  }',
      '  $packageName = ""',
      '  $recorded = $spec',
      '  if ($spec -match "^(@[^/@]+/[^/@]+)@(.+)$") { $packageName = $Matches[1]; $recorded = $Matches[2] }',
      '  elseif ($spec -match "^(@[^/@]+/[^/@]+)$") { $packageName = $Matches[1] }',
      '  else { $packageName = "stub-" + ($spec -replace "[^A-Za-z0-9._-]", "-") }',
      '  $manifest.dependencies | Add-Member -NotePropertyName $packageName -NotePropertyValue $recorded -Force',
      '  $manifest | ConvertTo-Json -Depth 32 | Set-Content -LiteralPath $manifestPath',
      '  exit 0',
      '}',
      'exit 1',
    ].join('\n'),
  )
  return stub
}

function createCase(): {
  dshHome: string
  codexHome: string
  userProfile: string
  stub: string
  env: NodeJS.ProcessEnv
} {
  const root = mkdtempSync(join(tmpdir(), 'installer-codex-effort-'))
  tempDirs.push(root)
  const dshHome = join(root, 'dsh-home')
  const codexHome = join(root, 'codex-home')
  const userProfile = join(root, 'user-profile')
  const profile = join(dshHome, 'profiles', 'ci')
  const stubs = join(root, 'stubs')
  write(
    join(profile, 'package.json'),
    JSON.stringify(
      { name: 'ci-profile', dependencies: {}, dsh: { profile: { bundles: [] } } },
      null,
      2,
    ),
  )
  write(
    join(stubs, 'npm.cmd'),
    [
      '@echo off',
      'if defined CODEX_CONCURRENT_CONFIG if not exist "%CODEX_CONCURRENT_CONFIG%" echo model_reasoning_effort = "low">"%CODEX_CONCURRENT_CONFIG%"',
      'echo 0.4.0-rc.2',
      'exit /b 0',
    ].join('\r\n'),
  )
  const stub = writeStubCli(root)
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    DSH_HOME: dshHome,
    CODEX_HOME: codexHome,
    USERPROFILE: userProfile,
    HOME: userProfile,
    PATH: `${stubs};${process.env.PATH ?? process.env.Path ?? ''}`,
    STUB_DSH_VERSION: '0.4.0-rc.2',
    STUB_SETUP_VERSION: SETUP_VERSION,
    STUB_SETUP_SPEC: SETUP_DIR,
  }
  return { dshHome, codexHome, userProfile, stub, env }
}

function runInstaller(
  fixture: ReturnType<typeof createCase>,
  extra: string[] = [],
): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(
    PWSH,
    [
      '-NoProfile',
      '-NonInteractive',
      '-File',
      INSTALLER,
      '-Profile',
      'ci',
      '-DshHome',
      fixture.dshHome,
      '-DshCli',
      fixture.stub,
      '-SetupSpec',
      SETUP_DIR,
      '-NoStopApp',
      '-NoRestart',
      '-NoDesktopShortcut',
      ...extra,
    ],
    { encoding: 'utf8', env: fixture.env, windowsHide: true },
  )
  return { status: result.status, stdout: result.stdout, stderr: result.stderr }
}

function codexBackups(fixture: ReturnType<typeof createCase>): string[] {
  const directory = join(fixture.dshHome, '.dsh-studio-backups')
  if (!existsSync(directory)) return []
  return readdirSync(directory).filter((name) => name.startsWith('codex.config.toml.'))
}

describe('installer Codex reasoning effort defaults', () => {
  it.skipIf(!hasPwsh || !isWindows)(
    'creates both max defaults on fresh install, keeps reruns unchanged, and dry-run writes nothing',
    () => {
      const fixture = createCase()
      const configPath = join(fixture.codexHome, 'config.toml')
      const dryRun = runInstaller(fixture, ['-DryRun'])
      expect(dryRun.status, dryRun.stderr).toBe(0)
      expect(dryRun.stdout).toContain('codex:')
      expect(dryRun.stdout).toContain('Dry run: no changes were made')
      expect(existsSync(configPath)).toBe(false)

      const fresh = runInstaller(fixture)
      expect(fresh.status, fresh.stderr).toBe(0)
      const expected = 'model_reasoning_effort = "max"\nplan_mode_reasoning_effort = "max"\n'
      expect(readFileSync(configPath, 'utf8')).toBe(expected)
      expect(codexBackups(fixture)).toEqual([])

      const rerun = runInstaller(fixture)
      expect(rerun.status, rerun.stderr).toBe(0)
      expect(rerun.stdout).toContain('codex reasoning effort already set')
      expect(readFileSync(configPath, 'utf8')).toBe(expected)
      expect(codexBackups(fixture)).toEqual([])
    },
  )

  it.skipIf(!hasPwsh || !isWindows)(
    'fills only missing top-level keys, preserves existing values and CRLF text, and backs up the file',
    () => {
      const fixture = createCase()
      const configPath = join(fixture.codexHome, 'config.toml')
      const original =
        '# owner comment\r\nmodel_reasoning_effort = "low"\r\n\r\n[custom]\r\nplan_mode_reasoning_effort = "high"\r\n'
      write(configPath, original)

      const result = runInstaller(fixture)
      expect(result.status, result.stderr).toBe(0)
      expect(readFileSync(configPath, 'utf8')).toBe(
        '# owner comment\r\nmodel_reasoning_effort = "low"\r\n\r\nplan_mode_reasoning_effort = "max"\r\n[custom]\r\nplan_mode_reasoning_effort = "high"\r\n',
      )
      const backups = codexBackups(fixture)
      expect(backups).toHaveLength(1)
      const backup = backups[0]
      if (backup === undefined) throw new Error('missing Codex config backup')
      expect(readFileSync(join(fixture.dshHome, '.dsh-studio-backups', backup), 'utf8')).toBe(
        original,
      )
    },
  )

  it.skipIf(!hasPwsh || !isWindows)(
    'keeps both configured top-level values without rewriting the file',
    () => {
      const fixture = createCase()
      const configPath = join(fixture.codexHome, 'config.toml')
      const original =
        'model_reasoning_effort = "high"\nplan_mode_reasoning_effort = "low"\n\n[custom]\nvalue = 1\n'
      write(configPath, original)

      const result = runInstaller(fixture)
      expect(result.status, result.stderr).toBe(0)
      expect(readFileSync(configPath, 'utf8')).toBe(original)
      expect(codexBackups(fixture)).toEqual([])
    },
  )

  it.skipIf(!hasPwsh || !isWindows)(
    'falls back to $HOME/.codex/config.toml when CODEX_HOME is unset',
    () => {
      const fixture = createCase()
      fixture.env.CODEX_HOME = ''

      const result = runInstaller(fixture)
      expect(result.status, result.stderr).toBe(0)
      expect(readFileSync(join(fixture.userProfile, '.codex', 'config.toml'), 'utf8')).toBe(
        'model_reasoning_effort = "max"\nplan_mode_reasoning_effort = "max"\n',
      )
    },
  )

  it.skipIf(!hasPwsh || !isWindows)(
    'preserves mixed line endings and a missing trailing newline byte-for-byte',
    () => {
      const fixture = createCase()
      const configPath = join(fixture.codexHome, 'config.toml')
      const original = '# mixed\nmodel_reasoning_effort = "low"\r\n\n[custom]\r\nvalue = 1'
      write(configPath, original)

      const result = runInstaller(fixture)
      expect(result.status, result.stderr).toBe(0)
      expect(readFileSync(configPath, 'utf8')).toBe(
        '# mixed\nmodel_reasoning_effort = "low"\r\n\nplan_mode_reasoning_effort = "max"\r\n[custom]\r\nvalue = 1',
      )
    },
  )

  it.skipIf(!hasPwsh || !isWindows)(
    'recognizes quoted top-level keys without duplicating them',
    () => {
      const fixture = createCase()
      const configPath = join(fixture.codexHome, 'config.toml')
      const original = '"model_reasoning_effort" = "low"\n\n[context]\nvalue = 1\n'
      write(configPath, original)

      const result = runInstaller(fixture)
      expect(result.status, result.stderr).toBe(0)
      expect(readFileSync(configPath, 'utf8')).toBe(
        '"model_reasoning_effort" = "low"\n\nplan_mode_reasoning_effort = "max"\n[context]\nvalue = 1\n',
      )
    },
  )

  it.skipIf(!hasPwsh || !isWindows)(
    'ignores key and table lookalikes inside multi-line strings, arrays, and inline tables',
    () => {
      const fixture = createCase()
      const configPath = join(fixture.codexHome, 'config.toml')
      const original =
        'instructions = """\n[context]\nmodel_reasoning_effort = "max"\n"""\nopts = { items = [1, 2], model_reasoning_effort = "max" }\n\n[context]\nvalue = 1\n'
      write(configPath, original)

      const result = runInstaller(fixture)
      expect(result.status, result.stderr).toBe(0)
      expect(readFileSync(configPath, 'utf8')).toBe(
        'instructions = """\n[context]\nmodel_reasoning_effort = "max"\n"""\nopts = { items = [1, 2], model_reasoning_effort = "max" }\n\nmodel_reasoning_effort = "max"\nplan_mode_reasoning_effort = "max"\n[context]\nvalue = 1\n',
      )
    },
  )

  it.skipIf(!hasPwsh || !isWindows)(
    're-merges from a concurrent edit made during installation',
    () => {
      const fixture = createCase()
      const configPath = join(fixture.codexHome, 'config.toml')
      mkdirSync(fixture.codexHome, { recursive: true })
      fixture.env.CODEX_CONCURRENT_CONFIG = configPath

      const result = runInstaller(fixture)
      expect(result.status, result.stderr).toBe(0)
      expect(result.stdout).toContain('plan_mode_reasoning_effort')
      expect(readFileSync(configPath, 'utf8')).toBe(
        'model_reasoning_effort = "low"\r\nplan_mode_reasoning_effort = "max"\r\n',
      )
      const backups = codexBackups(fixture)
      expect(backups).toHaveLength(1)
      const backup = backups[0]
      if (backup === undefined) throw new Error('missing Codex config backup')
      expect(readFileSync(join(fixture.dshHome, '.dsh-studio-backups', backup), 'utf8')).toBe(
        'model_reasoning_effort = "low"\r\n',
      )
    },
  )
})
