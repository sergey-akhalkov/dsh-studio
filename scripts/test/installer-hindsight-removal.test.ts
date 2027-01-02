import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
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
import { join, relative } from 'node:path'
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

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'installer-hindsight-removal-'))
  tempDirs.push(dir)
  return dir
}

function write(path: string, content: string): void {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, content)
}

function treeSnapshot(root: string): Record<string, string> {
  const files: Record<string, string> = {}
  const walk = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name)
      if (entry.isDirectory()) walk(full)
      else {
        files[relative(root, full).replaceAll('\\', '/')] = createHash('sha256')
          .update(readFileSync(full))
          .digest('hex')
      }
    }
  }
  walk(root)
  return files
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
      '  elseif ($spec -match "^github:[^/]+/([^#]+)#") { $packageName = "stub-" + ($Matches[1] -replace "[^A-Za-z0-9._-]", "-") }',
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
  userProfile: string
  profile: string
  stub: string
  stubs: string
  marker: string
  env: NodeJS.ProcessEnv
} {
  const root = tempDir()
  const dshHome = join(root, 'dsh-home')
  const userProfile = join(root, 'user-profile')
  const profile = join(dshHome, 'profiles', 'ci')
  const stubs = join(root, 'stubs')
  const marker = join(root, 'uv-called.txt')
  write(
    join(profile, 'package.json'),
    JSON.stringify(
      { name: 'ci-profile', dependencies: {}, dsh: { profile: { bundles: [] } } },
      null,
      2,
    ),
  )
  write(join(profile, 'cordis.patch.yml'), '- id: owner-row\n  config:\n    keep: true\n')
  write(
    join(dshHome, 'hindsight-export.json'),
    '{"dir":"legacy-export","remote":"https://git.example.invalid/legacy.git"}\n',
  )
  write(join(userProfile, '.hindsight', 'embed'), 'legacy profile\n')
  write(join(userProfile, '.pg0', 'instances', 'hindsight-embed-default', 'data'), 'legacy db\n')
  write(join(stubs, 'npm.cmd'), '@echo off\r\necho 0.4.0-rc.2\r\nexit /b 0\r\n')
  write(join(stubs, 'uv.cmd'), `@echo off\r\necho uv-called>>"%UV_MARKER%"\r\nexit /b 0\r\n`)
  const stub = writeStubCli(root)
  const baseEnv = { ...process.env }
  for (const key of [
    'DEEPSEEK_API_KEY',
    'HINDSIGHT_API_URL',
    'DSH_SESSION_ID',
    'DSH_SHELL',
    'CODEX_HOME',
  ]) {
    delete baseEnv[key]
  }
  const env: NodeJS.ProcessEnv = {
    ...baseEnv,
    DSH_HOME: dshHome,
    USERPROFILE: userProfile,
    HOME: userProfile,
    PATH: `${stubs};${baseEnv.PATH ?? baseEnv.Path ?? ''}`,
    UV_MARKER: marker,
    STUB_DSH_VERSION: '0.4.0-rc.2',
    STUB_SETUP_VERSION: SETUP_VERSION,
    STUB_SETUP_SPEC: SETUP_DIR,
  }
  return { dshHome, userProfile, profile, stub, stubs, marker, env }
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

function expectNoHindsightProvisioning(output: string): void {
  for (const marker of [
    '==> Hindsight',
    'hindsight:',
    'Hindsight dry run',
    'Hindsight was not provisioned',
    'Hindsight is ready',
    'DeepSeek API key',
    'uv is not installed',
    'hindsight-embed',
  ]) {
    expect(output, marker).not.toContain(marker)
  }
}

describe('installer Hindsight removal', () => {
  it('keeps no Hindsight provisioning options, prompts, daemon or logon task in install.ps1', () => {
    const source = readFileSync(INSTALLER, 'utf8')
    for (const forbidden of [
      '-DeepSeekApiKey',
      '-ExportDir',
      '-ExportRemote',
      '-ApiPort',
      '-NoLogonTask',
      '-SkipVerify',
      '-NoHindsight',
      '-HindsightOnly',
      '-RepairHindsight',
      '-SelfTest',
      'Register-ScheduledTask',
      'Unregister-ScheduledTask',
      'New-ScheduledTaskAction',
      'New-ScheduledTaskTrigger',
      'Start-HindsightDaemon',
      'Register-LogonStart',
      'Invoke-HindsightPhase',
      'Get-UvCommand',
      'hindsight-embed',
      'hindsight_api',
      'hindsight-api',
      'uv tool',
    ]) {
      expect(source, forbidden).not.toContain(forbidden)
    }
    expect(source).not.toMatch(/Read-Host\s+-AsSecureString/u)
    expect(source).not.toMatch(/\$TaskName\s*=/u)
    expect(existsSync(join(rootDir, 'setup-hindsight.ps1'))).toBe(false)
  })

  it.skipIf(!hasPwsh || !isWindows)(
    'performs no Hindsight work on dry-run, fresh and rerun installer paths',
    () => {
      const fixture = createCase()
      const sentinelBefore = {
        dsh: treeSnapshot(fixture.dshHome),
        hindsight: treeSnapshot(join(fixture.userProfile, '.hindsight')),
        pg: treeSnapshot(join(fixture.userProfile, '.pg0')),
      }
      const dryRun = runInstaller(fixture, ['-DryRun'])
      expect(dryRun.status, dryRun.stderr).toBe(0)
      expect(dryRun.stdout).toContain('Dry run: no changes were made')
      expectNoHindsightProvisioning(dryRun.stdout)
      expect(existsSync(fixture.marker)).toBe(false)
      expect(treeSnapshot(fixture.dshHome)).toEqual(sentinelBefore.dsh)
      expect(treeSnapshot(join(fixture.userProfile, '.hindsight'))).toEqual(
        sentinelBefore.hindsight,
      )
      expect(treeSnapshot(join(fixture.userProfile, '.pg0'))).toEqual(sentinelBefore.pg)

      const fresh = runInstaller(fixture)
      expect(fresh.status, fresh.stderr).toBe(0)
      expect(fresh.stdout).toContain('Installed. Start DeepSeek Harness')
      expectNoHindsightProvisioning(fresh.stdout)
      expect(existsSync(fixture.marker)).toBe(false)
      expect(treeSnapshot(join(fixture.userProfile, '.hindsight'))).toEqual(
        sentinelBefore.hindsight,
      )
      expect(treeSnapshot(join(fixture.userProfile, '.pg0'))).toEqual(sentinelBefore.pg)
      const manifest = JSON.parse(readFileSync(join(fixture.profile, 'package.json'), 'utf8')) as {
        dependencies?: Record<string, string>
        dsh?: { profile?: { bundles?: string[] } }
      }
      expect(manifest.dependencies?.['@dsh-studio/setup']).toBeDefined()
      expect(manifest.dsh?.profile?.bundles?.at(-1)).toBe('@dsh-studio/setup')

      const rerun = runInstaller(fixture)
      expect(rerun.status, rerun.stderr).toBe(0)
      expectNoHindsightProvisioning(rerun.stdout)
      expect(existsSync(fixture.marker)).toBe(false)
      expect(treeSnapshot(join(fixture.userProfile, '.hindsight'))).toEqual(
        sentinelBefore.hindsight,
      )
      expect(treeSnapshot(join(fixture.userProfile, '.pg0'))).toEqual(sentinelBefore.pg)
      expect(readFileSync(join(fixture.dshHome, 'hindsight-export.json'), 'utf8')).toBe(
        '{"dir":"legacy-export","remote":"https://git.example.invalid/legacy.git"}\n',
      )
    },
  )
})
