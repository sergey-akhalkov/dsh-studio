import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { rootDir } from '../lib/workspace.ts'

const SCRIPT = join(rootDir, 'migrate-hindsight.ps1')
const PWSH = process.env.PWSH ?? 'pwsh'
const hasPwsh =
  spawnSync(PWSH, ['-NoProfile', '-NonInteractive', '-Command', 'exit 0'], {
    stdio: 'ignore',
  }).status === 0

const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    if (!dir.startsWith(tmpdir())) throw new Error(`refusing to remove ${dir}`)
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  }
})

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'hindsight-migration-test-'))
  tempDirs.push(dir)
  return dir
}

function writeFile(path: string, content: string): void {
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

interface Fixture {
  readonly root: string
  readonly dshHome: string
  readonly hindsightHome: string
  readonly pgHome: string
  readonly backupDir: string
  readonly exportDir: string
  readonly startScript: string
  readonly legacyRoot: string
  readonly legacyEmbed: string
  readonly legacyPython: string
  readonly newRuntimeExe: string
  readonly legacyLog: string
  readonly junctionExe: string
  readonly harness: string
  readonly log: string
}

function createFixture(options: { sharedLauncher?: boolean } = {}): Fixture {
  const root = tempDir()
  const dshHome = join(root, 'dsh-home')
  const hindsightHome = join(root, 'hindsight-home')
  const pgHome = join(root, 'pg-home')
  const backupDir = join(root, 'backup')
  const exportDir = join(root, 'legacy-export')
  const legacyRoot = join(root, 'legacy-tools', 'hindsight-embed')
  const legacyEmbed = options.sharedLauncher
    ? join(root, 'shared-bin', 'hindsight-embed.exe')
    : join(legacyRoot, 'Scripts', 'hindsight-embed.exe')
  const legacyPython = join(legacyRoot, 'Scripts', 'python.exe')
  const newRuntimeExe = options.sharedLauncher
    ? join(
        root,
        'shared-bin',
        'managed-data',
        'runtime',
        'current',
        'venv',
        'Scripts',
        'hindsight-api.exe',
      )
    : join(root, 'custom-plugin-data', 'runtime', 'current', 'venv', 'Scripts', 'hindsight-api.exe')
  const profile = join(dshHome, 'profiles', 'desktop')
  writeFile(join(profile, 'package.json'), '{"name":"desktop-profile"}\n')
  writeFile(join(profile, 'cordis.patch.yml'), '- id: owner-row\n  config:\n    keep: true\n')
  writeFile(
    join(dshHome, 'hindsight-export.json'),
    `${JSON.stringify({ dir: exportDir, remote: 'https://git.example.invalid/private/legacy.git' })}\n`,
  )
  writeFile(
    join(hindsightHome, 'embed'),
    [
      'HINDSIGHT_API_MODEL=deepseek-chat',
      'HINDSIGHT_API_PORT=8888',
      'HINDSIGHT_EMBED_API_DATABASE_URL=pg0://hindsight-embed-default',
    ].join('\n') + '\n',
  )
  writeFile(join(hindsightHome, 'coding-agent.json'), '{"serverMode":"self-hosted"}\n')
  writeFile(
    join(hindsightHome, 'start-hindsight.ps1'),
    [
      "$env:HINDSIGHT_EMBED_PROFILE = 'default'",
      `& '${legacyEmbed}' daemon start *> (Join-Path $env:USERPROFILE '.hindsight\\daemon-start.log')`,
    ].join('\n') + '\n',
  )
  writeFile(join(hindsightHome, 'deepseek.key'), 'synthetic-key-placeholder\n')
  writeFile(join(pgHome, 'instances', 'hindsight-embed-default', 'PG_VERSION'), '16\n')
  writeFile(
    join(pgHome, 'instances', 'hindsight-embed-default', 'base', 'memory.bin'),
    'legacy-bank-bytes\n',
  )
  writeFile(join(exportDir, 'banks', 'bank-one', 'export.json'), '{"bank_id":"legacy-bank"}\n')
  writeFile(join(exportDir, 'banks', 'bank-one', 'documents', '000000.json'), 'legacy memory\n')
  const harness = join(root, 'harness.ps1')
  writeFile(
    harness,
    [
      '$ErrorActionPreference = "Stop"',
      '$ast = [System.Management.Automation.Language.Parser]::ParseFile($env:MIGRATE_SCRIPT, [ref]$null, [ref]$null)',
      'foreach ($f in $ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] }, $true)) { . ([scriptblock]::Create($f.Extent.Text)) }',
      'function Get-CimInstance {',
      '  [CmdletBinding()]',
      '  param([Parameter(Position=0)][string]$ClassName, [string]$Filter)',
      '  $legacyPython = $env:TEST_LEGACY_PYTHON',
      '  $newExe = $env:TEST_NEW_RUNTIME_EXE',
      '  if ($env:FAKE_DAEMON -eq "verified") {',
      '    return [pscustomobject]@{ ProcessId = 4242; Name = "python.exe"; ExecutablePath = $legacyPython; CommandLine = ($legacyPython + " -m hindsight_api") }',
      '  }',
      '  if ($env:FAKE_DAEMON -eq "both") {',
      '    return @(',
      '      [pscustomobject]@{ ProcessId = 4242; Name = "python.exe"; ExecutablePath = $legacyPython; CommandLine = ($legacyPython + " -m hindsight_api") },',
      '      [pscustomobject]@{ ProcessId = 4343; Name = "hindsight-api.exe"; ExecutablePath = $newExe; CommandLine = ($newExe + " --port 43111") }',
      '    )',
      '  }',
      '  if ($env:FAKE_DAEMON -eq "new-on-legacy-port") {',
      '    return [pscustomobject]@{ ProcessId = 4343; Name = "hindsight-api.exe"; ExecutablePath = $newExe; CommandLine = ($newExe + " --host 127.0.0.1 --port 8888") }',
      '  }',
      '  if ($env:FAKE_DAEMON -eq "new-with-legacy-argument") {',
      '    return [pscustomobject]@{ ProcessId = 4343; Name = "hindsight-api.exe"; ExecutablePath = $newExe; CommandLine = ($newExe + " --host 127.0.0.1 --port 8888 --log-config " + $env:TEST_LEGACY_LOG) }',
      '  }',
      '  if ($env:FAKE_DAEMON -eq "junction-escape") {',
      '    return [pscustomobject]@{ ProcessId = 4343; Name = "hindsight-api.exe"; ExecutablePath = $env:TEST_JUNCTION_EXE; CommandLine = ($env:TEST_JUNCTION_EXE + " --host 127.0.0.1 --port 8888") }',
      '  }',
      '  if ($env:FAKE_DAEMON -eq "flip") {',
      '    $manifest = Join-Path $env:EXPECTED_BACKUP "backup-manifest.json"',
      '    if (Test-Path -LiteralPath $manifest -PathType Leaf) {',
      '      return [pscustomobject]@{ ProcessId = 4242; Name = "hindsight-api.exe"; ExecutablePath = $newExe; CommandLine = ($newExe + " --port 43111") }',
      '    }',
      '    return [pscustomobject]@{ ProcessId = 4242; Name = "python.exe"; ExecutablePath = $legacyPython; CommandLine = ($legacyPython + " -m hindsight_api") }',
      '  }',
      '  if ($env:FAKE_DAEMON -eq "foreign") {',
      '    return [pscustomobject]@{ ProcessId = 9999; Name = "notepad.exe"; ExecutablePath = "fake\\notepad.exe"; CommandLine = "notepad.exe" }',
      '  }',
      '  return @()',
      '}',
      'function Get-NetTCPConnection {',
      '  [CmdletBinding()]',
      '  param([int]$LocalPort = 0, [string]$State)',
      '  $rows = @()',
      '  if ($env:FAKE_DAEMON -in @("verified", "both", "flip")) {',
      '    $rows += [pscustomobject]@{ LocalPort = 8888; RemotePort = 0; OwningProcess = 4242; LocalAddress = "127.0.0.1" }',
      '  }',
      '  if ($env:FAKE_DAEMON -eq "both") {',
      '    $rows += [pscustomobject]@{ LocalPort = 43111; RemotePort = 0; OwningProcess = 4343; LocalAddress = "127.0.0.1" }',
      '  }',
      '  if ($env:FAKE_DAEMON -eq "new-on-legacy-port") {',
      '    $rows += [pscustomobject]@{ LocalPort = 8888; RemotePort = 0; OwningProcess = 4343; LocalAddress = "127.0.0.1" }',
      '  }',
      '  if ($env:FAKE_DAEMON -in @("new-with-legacy-argument", "junction-escape")) {',
      '    $rows += [pscustomobject]@{ LocalPort = 8888; RemotePort = 0; OwningProcess = 4343; LocalAddress = "127.0.0.1" }',
      '  }',
      '  if ($LocalPort -gt 0) { $rows = @($rows | Where-Object { $_.LocalPort -eq $LocalPort }) }',
      '  return $rows',
      '}',
      'function Stop-Process {',
      '  [CmdletBinding()]',
      '  param([Parameter(Mandatory=$true)][int]$Id, [switch]$Force)',
      '  $manifest = Join-Path $env:EXPECTED_BACKUP "backup-manifest.json"',
      '  if (-not (Test-Path -LiteralPath $manifest -PathType Leaf)) { throw "daemon stopped before verified backup" }',
      '  Add-Content -LiteralPath $env:MIGRATION_LOG -Value ("stop:" + $Id)',
      '}',
      'function Get-ScheduledTask {',
      '  [CmdletBinding()]',
      '  param([string]$TaskName)',
      '  if ($env:FAKE_TASK -eq "verified") {',
      '    return [pscustomobject]@{ TaskName = $TaskName; Actions = @([pscustomobject]@{ Execute = "powershell.exe"; Arguments = ("-NoProfile -File "" + $env:FAKE_START_SCRIPT + """) }) }',
      '  }',
      '  if ($env:FAKE_TASK -eq "foreign") {',
      '    return [pscustomobject]@{ TaskName = $TaskName; Actions = @([pscustomobject]@{ Execute = "powershell.exe"; Arguments = "-File other\\task.ps1" }) }',
      '  }',
      '  return $null',
      '}',
      'function Unregister-ScheduledTask {',
      '  [CmdletBinding(SupportsShouldProcess = $true)]',
      '  param([string]$TaskName)',
      '  $manifest = Join-Path $env:EXPECTED_BACKUP "backup-manifest.json"',
      '  if (-not (Test-Path -LiteralPath $manifest -PathType Leaf)) { throw "logon task removed before verified backup" }',
      '  Add-Content -LiteralPath $env:MIGRATION_LOG -Value ("unregister:" + $TaskName)',
      '}',
      '$apply = $env:APPLY_MIGRATION -eq "1"',
      '$result = Invoke-HindsightMigration -DshHome $env:TEST_DSH_HOME -HindsightHome $env:TEST_HINDSIGHT_HOME -PgHome $env:TEST_PG_HOME -BackupDir $env:TEST_BACKUP_DIR -Apply:$apply',
      '$result | ConvertTo-Json -Depth 6 -Compress',
    ].join('\n'),
  )
  return {
    root,
    dshHome,
    hindsightHome,
    pgHome,
    backupDir,
    exportDir,
    startScript: join(hindsightHome, 'start-hindsight.ps1'),
    legacyRoot,
    legacyEmbed,
    legacyPython,
    newRuntimeExe,
    legacyLog: join(legacyRoot, 'logging.yaml'),
    junctionExe: join(legacyRoot, 'alias', 'hindsight-api.exe'),
    harness,
    log: join(root, 'effects.log'),
  }
}

function runMigration(
  fixture: Fixture,
  options: { apply?: boolean; daemon?: string; task?: string } = {},
): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(PWSH, ['-NoProfile', '-File', fixture.harness], {
    encoding: 'utf8',
    cwd: fixture.root,
    env: {
      ...process.env,
      MIGRATE_SCRIPT: SCRIPT,
      TEST_DSH_HOME: fixture.dshHome,
      TEST_HINDSIGHT_HOME: fixture.hindsightHome,
      TEST_PG_HOME: fixture.pgHome,
      TEST_BACKUP_DIR: fixture.backupDir,
      EXPECTED_BACKUP: fixture.backupDir,
      MIGRATION_LOG: fixture.log,
      FAKE_DAEMON: options.daemon ?? 'none',
      FAKE_TASK: options.task ?? 'none',
      FAKE_START_SCRIPT: fixture.startScript,
      TEST_LEGACY_PYTHON: fixture.legacyPython,
      TEST_NEW_RUNTIME_EXE: fixture.newRuntimeExe,
      TEST_LEGACY_LOG: fixture.legacyLog,
      TEST_JUNCTION_EXE: fixture.junctionExe,
      APPLY_MIGRATION: options.apply === false ? '0' : '1',
    },
  })
  return { status: result.status, stdout: result.stdout, stderr: result.stderr }
}

describe.skipIf(!hasPwsh)('migrate-hindsight.ps1', () => {
  it('verifies the backup before stopping the daemon and logon task, preserving all legacy state', () => {
    const fixture = createFixture()
    const before = {
      dsh: treeSnapshot(fixture.dshHome),
      hindsight: treeSnapshot(fixture.hindsightHome),
      pg: treeSnapshot(fixture.pgHome),
      export: treeSnapshot(fixture.exportDir),
    }
    const result = runMigration(fixture, { daemon: 'verified', task: 'verified' })
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain('verified backup')
    expect(result.stdout).toContain('no memory banks were merged automatically')
    const manifest = JSON.parse(
      readFileSync(join(fixture.backupDir, 'backup-manifest.json'), 'utf8'),
    ) as { verified: boolean; files: Array<{ path: string; sha256: string }> }
    expect(manifest.verified).toBe(true)
    const paths = manifest.files.map((file) => file.path)
    expect(paths).toContain('hindsight-home/embed')
    expect(paths).toContain('hindsight-home/coding-agent.json')
    expect(paths).toContain('hindsight-home/start-hindsight.ps1')
    expect(paths).toContain('pg0-instances/hindsight-embed-default/base/memory.bin')
    expect(paths).toContain('dsh-home/hindsight-export.json')
    expect(paths).toContain('export-dir/banks/bank-one/documents/000000.json')
    for (const file of manifest.files) {
      const copied = readFileSync(join(fixture.backupDir, ...file.path.split('/')))
      expect(createHash('sha256').update(copied).digest('hex')).toBe(file.sha256)
    }
    expect(readFileSync(fixture.log, 'utf8').trim().split(/\r?\n/u)).toEqual([
      'stop:4242',
      'unregister:Hindsight embed daemon',
    ])
    // Only the backup directory was written; legacy data, configuration and banks stay untouched.
    expect(treeSnapshot(fixture.dshHome)).toEqual(before.dsh)
    expect(treeSnapshot(fixture.hindsightHome)).toEqual(before.hindsight)
    expect(treeSnapshot(fixture.pgHome)).toEqual(before.pg)
    expect(treeSnapshot(fixture.exportDir)).toEqual(before.export)
  })

  it('ignores unverified processes and logon tasks while still preserving a backup', () => {
    const fixture = createFixture()
    const result = runMigration(fixture, { daemon: 'foreign', task: 'foreign' })
    expect(result.status, result.stderr).toBe(0)
    expect(existsSync(join(fixture.backupDir, 'backup-manifest.json'))).toBe(true)
    expect(existsSync(fixture.log)).toBe(false)
  })

  it('stops only the verified legacy daemon while a new plugin runtime is also running', () => {
    const fixture = createFixture()
    const result = runMigration(fixture, { daemon: 'both' })
    expect(result.status, result.stderr).toBe(0)
    expect(readFileSync(fixture.log, 'utf8').trim().split(/\r?\n/u)).toEqual(['stop:4242'])
    const manifest = JSON.parse(
      readFileSync(join(fixture.backupDir, 'backup-manifest.json'), 'utf8'),
    ) as { verified: boolean; databases: string[] }
    expect(manifest.verified).toBe(true)
    expect(manifest.databases).toContain('pg0-instances/hindsight-embed-default')
  })

  it('does not stop a new runtime with nonstandard dataDir reusing the legacy port', () => {
    const fixture = createFixture()
    const result = runMigration(fixture, { daemon: 'new-on-legacy-port' })
    expect(result.status, result.stderr).toBe(0)
    expect(existsSync(fixture.log)).toBe(false)
    const manifest = JSON.parse(
      readFileSync(join(fixture.backupDir, 'backup-manifest.json'), 'utf8'),
    ) as { verified: boolean }
    expect(manifest.verified).toBe(true)
  })

  it('does not stop a new runtime placed inside the shared legacy launcher directory', () => {
    const fixture = createFixture({ sharedLauncher: true })
    const result = runMigration(fixture, { daemon: 'new-on-legacy-port' })
    expect(result.status, result.stderr).toBe(0)
    expect(existsSync(fixture.log)).toBe(false)
    const manifest = JSON.parse(
      readFileSync(join(fixture.backupDir, 'backup-manifest.json'), 'utf8'),
    ) as { verified: boolean }
    expect(manifest.verified).toBe(true)
  })

  it('does not treat a legacy-looking command-line argument as runtime ownership', () => {
    const fixture = createFixture()
    writeFile(fixture.legacyLog, 'logging: legacy\n')
    const result = runMigration(fixture, { daemon: 'new-with-legacy-argument' })
    expect(result.status, result.stderr).toBe(0)
    expect(existsSync(fixture.log)).toBe(false)
    const manifest = JSON.parse(
      readFileSync(join(fixture.backupDir, 'backup-manifest.json'), 'utf8'),
    ) as { verified: boolean }
    expect(manifest.verified).toBe(true)
  })

  it('does not stop a new runtime aliased under the legacy root through a junction', () => {
    const fixture = createFixture()
    const runtimeDir = join(
      fixture.root,
      'custom-plugin-data',
      'runtime',
      'current',
      'venv',
      'Scripts',
    )
    writeFile(fixture.newRuntimeExe, 'synthetic-new-runtime\n')
    mkdirSync(fixture.legacyRoot, { recursive: true })
    symlinkSync(runtimeDir, join(fixture.legacyRoot, 'alias'), 'junction')
    const result = runMigration(fixture, { daemon: 'junction-escape' })
    expect(result.status, result.stderr).toBe(0)
    expect(existsSync(fixture.log)).toBe(false)
    const manifest = JSON.parse(
      readFileSync(join(fixture.backupDir, 'backup-manifest.json'), 'utf8'),
    ) as { verified: boolean }
    expect(manifest.verified).toBe(true)
  })

  it('refuses to stop a process whose legacy identity changed after the backup', () => {
    const fixture = createFixture()
    const before = treeSnapshot(fixture.hindsightHome)
    const result = runMigration(fixture, { daemon: 'flip' })
    expect(result.status).not.toBe(0)
    expect(`${result.stdout}\n${result.stderr}`).toContain('identity could not be re-verified')
    expect(existsSync(fixture.log)).toBe(false)
    expect(existsSync(join(fixture.backupDir, 'backup-manifest.json'))).toBe(true)
    expect(treeSnapshot(fixture.hindsightHome)).toEqual(before)
  })

  it('backs up an explicitly configured non-default pg0 database before stopping', () => {
    const fixture = createFixture()
    writeFile(
      join(fixture.hindsightHome, 'embed'),
      [
        'HINDSIGHT_API_MODEL=deepseek-chat',
        'HINDSIGHT_API_PORT=8888',
        'HINDSIGHT_EMBED_API_DATABASE_URL=pg0://personal-memory',
      ].join('\n') + '\n',
    )
    writeFile(
      join(fixture.pgHome, 'instances', 'personal-memory', 'base', 'personal.bin'),
      'personal-memory-bytes\n',
    )
    const result = runMigration(fixture, { daemon: 'verified' })
    expect(result.status, result.stderr).toBe(0)
    const manifest = JSON.parse(
      readFileSync(join(fixture.backupDir, 'backup-manifest.json'), 'utf8'),
    ) as { verified: boolean; databases: string[]; files: Array<{ path: string }> }
    expect(manifest.verified).toBe(true)
    expect(manifest.databases).toContain('pg0-instances/personal-memory')
    expect(manifest.files.map((file) => file.path)).toContain(
      'pg0-instances/personal-memory/base/personal.bin',
    )
    expect(
      readFileSync(
        join(fixture.backupDir, 'pg0-instances', 'personal-memory', 'base', 'personal.bin'),
        'utf8',
      ),
    ).toBe('personal-memory-bytes\n')
    expect(readFileSync(fixture.log, 'utf8').trim()).toBe('stop:4242')
  })

  it('backs up explicit absolute data_dir paths in drive and UNC forms', () => {
    const dataDir = join(tempDir(), 'absolute-data-dir')
    writeFile(join(dataDir, 'base', 'personal.bin'), 'personal-memory-bytes\n')
    const driveBackslash = dataDir
    const driveForward = dataDir.replaceAll('\\', '/')
    const uncBackslash = `\\\\localhost\\${dataDir.slice(0, 1)}$` + dataDir.slice(2)
    const uncForward =
      `//localhost/${dataDir.slice(0, 1)}$` + dataDir.slice(2).replaceAll('\\', '/')
    const forms = [
      { name: 'drive-backslash', path: driveBackslash },
      { name: 'drive-forward', path: driveForward },
      { name: 'unc-backslash', path: uncBackslash },
      { name: 'unc-forward', path: uncForward },
    ]
    for (const form of forms) {
      const fixture = createFixture()
      writeFile(
        join(fixture.pgHome, 'instances', 'personal-memory', 'base', 'personal.bin'),
        'personal-memory-bytes\n',
      )
      writeFile(
        join(fixture.hindsightHome, 'embed'),
        [
          'HINDSIGHT_API_MODEL=deepseek-chat',
          'HINDSIGHT_API_PORT=8888',
          `HINDSIGHT_EMBED_API_DATABASE_URL=pg0://personal-memory?data_dir=${encodeURIComponent(form.path)}`,
        ].join('\n') + '\n',
      )
      const result = runMigration(fixture, { daemon: 'verified' })
      const output = `${result.stdout}\n${result.stderr}`
      expect(result.status, `${form.name}: ${output}`).toBe(0)
      const manifest = JSON.parse(
        readFileSync(join(fixture.backupDir, 'backup-manifest.json'), 'utf8'),
      ) as { verified: boolean; databases: string[]; files: Array<{ path: string }> }
      expect(manifest.verified, form.name).toBe(true)
      expect(manifest.databases, form.name).toContain('pg0-data/personal-memory')
      expect(
        manifest.files.map((file) => file.path),
        form.name,
      ).toContain('pg0-data/personal-memory/base/personal.bin')
      expect(
        readFileSync(
          join(fixture.backupDir, 'pg0-data', 'personal-memory', 'base', 'personal.bin'),
          'utf8',
        ),
        form.name,
      ).toBe('personal-memory-bytes\n')
      expect(readFileSync(fixture.log, 'utf8').trim(), form.name).toBe('stop:4242')
    }
  })

  it('refuses to stop when the configured legacy database cannot be confirmed', () => {
    for (const databaseUrl of ['pg0://missing-memory', 'postgresql://localhost/memory']) {
      const fixture = createFixture()
      writeFile(
        join(fixture.hindsightHome, 'embed'),
        [
          'HINDSIGHT_API_MODEL=deepseek-chat',
          'HINDSIGHT_API_PORT=8888',
          `HINDSIGHT_EMBED_API_DATABASE_URL=${databaseUrl}`,
        ].join('\n') + '\n',
      )
      const result = runMigration(fixture, { daemon: 'verified', task: 'verified' })
      expect(result.status, databaseUrl).not.toBe(0)
      expect(`${result.stdout}\n${result.stderr}`, databaseUrl).toContain(
        'cannot confirm complete legacy database backup',
      )
      expect(existsSync(fixture.log), databaseUrl).toBe(false)
      expect(existsSync(fixture.backupDir), databaseUrl).toBe(false)
    }
  })

  it('refuses to stop when an explicit data_dir is missing, empty or unreadable', () => {
    const emptyDir = join(tempDir(), 'empty-data-dir')
    mkdirSync(emptyDir, { recursive: true })
    const missingDir = join(tempDir(), 'missing-data-dir')
    for (const query of [
      `data_dir=${encodeURIComponent(missingDir)}`,
      `data_dir=${encodeURIComponent(emptyDir)}`,
      'data_dir=',
    ]) {
      const fixture = createFixture()
      writeFile(
        join(fixture.pgHome, 'instances', 'personal-memory', 'base', 'personal.bin'),
        'personal-memory-bytes\n',
      )
      writeFile(
        join(fixture.hindsightHome, 'embed'),
        [
          'HINDSIGHT_API_MODEL=deepseek-chat',
          'HINDSIGHT_API_PORT=8888',
          `HINDSIGHT_EMBED_API_DATABASE_URL=pg0://personal-memory?${query}`,
        ].join('\n') + '\n',
      )
      const result = runMigration(fixture, { daemon: 'verified', task: 'verified' })
      expect(result.status, query).not.toBe(0)
      expect(`${result.stdout}\n${result.stderr}`, query).toContain(
        'cannot confirm complete legacy database backup',
      )
      expect(existsSync(fixture.log), query).toBe(false)
      expect(existsSync(fixture.backupDir), query).toBe(false)
    }
  })

  it('does not leak a configured database URL password in diagnostics', () => {
    const fixture = createFixture()
    const scheme = ['post', 'gresql'].join('')
    const password = ['syn', 'thetic', 'migration', 'pass'].join('-')
    const host = ['db', 'example', 'invalid'].join('.')
    const databaseUrl = `${scheme}://migration-user:${password}@${host}:5432/memory`
    writeFile(
      join(fixture.hindsightHome, 'embed'),
      [
        'HINDSIGHT_API_MODEL=deepseek-chat',
        'HINDSIGHT_API_PORT=8888',
        `HINDSIGHT_EMBED_API_DATABASE_URL=${databaseUrl}`,
      ].join('\n') + '\n',
    )
    const result = runMigration(fixture, { daemon: 'verified', task: 'verified' })
    const output = `${result.stdout}\n${result.stderr}`
    expect(result.status).not.toBe(0)
    expect(output).toContain('unsupported legacy database URL')
    expect(output).not.toContain(password)
    expect(output).not.toContain(databaseUrl)
    expect(existsSync(fixture.log)).toBe(false)
    expect(existsSync(fixture.backupDir)).toBe(false)
  })

  it('rejects drive-relative and root-relative data_dir paths before stopping', () => {
    for (const relativePath of [
      (root: string) => `${root.slice(0, 2)}relative-db`,
      (root: string) => `${root.slice(2)}\\relative-db`,
    ]) {
      const fixture = createFixture()
      writeFile(join(fixture.root, 'relative-db', 'marker.bin'), 'relative-data\n')
      writeFile(
        join(fixture.pgHome, 'instances', 'personal-memory', 'base', 'personal.bin'),
        'personal-memory-bytes\n',
      )
      const dataDir = relativePath(fixture.root)
      writeFile(
        join(fixture.hindsightHome, 'embed'),
        [
          'HINDSIGHT_API_MODEL=deepseek-chat',
          'HINDSIGHT_API_PORT=8888',
          `HINDSIGHT_EMBED_API_DATABASE_URL=pg0://personal-memory?data_dir=${encodeURIComponent(dataDir)}`,
        ].join('\n') + '\n',
      )
      const result = runMigration(fixture, { daemon: 'verified', task: 'verified' })
      const output = `${result.stdout}\n${result.stderr}`
      expect(result.status, dataDir).not.toBe(0)
      expect(output, dataDir).toContain('cannot confirm complete legacy database backup')
      expect(output, dataDir).toContain('data_dir is not a fully qualified path')
      expect(existsSync(fixture.log), dataDir).toBe(false)
      expect(existsSync(fixture.backupDir), dataDir).toBe(false)
    }
  })

  it('rejects malformed UNC data_dir paths before stopping', () => {
    for (const dataDir of ['//server', '\\\\server', '//server/', '\\\\server\\']) {
      const fixture = createFixture()
      writeFile(
        join(fixture.pgHome, 'instances', 'personal-memory', 'base', 'personal.bin'),
        'personal-memory-bytes\n',
      )
      writeFile(
        join(fixture.hindsightHome, 'embed'),
        [
          'HINDSIGHT_API_MODEL=deepseek-chat',
          'HINDSIGHT_API_PORT=8888',
          `HINDSIGHT_EMBED_API_DATABASE_URL=pg0://personal-memory?data_dir=${encodeURIComponent(dataDir)}`,
        ].join('\n') + '\n',
      )
      const result = runMigration(fixture, { daemon: 'verified', task: 'verified' })
      const output = `${result.stdout}\n${result.stderr}`
      expect(result.status, dataDir).not.toBe(0)
      expect(output, dataDir).toContain('cannot confirm complete legacy database backup')
      expect(output, dataDir).toContain('data_dir is not a fully qualified path')
      expect(existsSync(fixture.log), dataDir).toBe(false)
      expect(existsSync(fixture.backupDir), dataDir).toBe(false)
    }
  })

  it('does not stop anything when the backup cannot be verified', () => {
    const fixture = createFixture()
    writeFileSync(fixture.backupDir, 'not a directory')
    const before = {
      dsh: treeSnapshot(fixture.dshHome),
      hindsight: treeSnapshot(fixture.hindsightHome),
      pg: treeSnapshot(fixture.pgHome),
      export: treeSnapshot(fixture.exportDir),
    }
    const result = runMigration(fixture, { daemon: 'verified', task: 'verified' })
    expect(result.status).not.toBe(0)
    expect(`${result.stdout}\n${result.stderr}`).toContain('backup')
    expect(existsSync(fixture.log)).toBe(false)
    expect(treeSnapshot(fixture.dshHome)).toEqual(before.dsh)
    expect(treeSnapshot(fixture.hindsightHome)).toEqual(before.hindsight)
    expect(treeSnapshot(fixture.pgHome)).toEqual(before.pg)
    expect(treeSnapshot(fixture.exportDir)).toEqual(before.export)
  })

  it('plans without touching anything when -Apply is omitted', () => {
    const fixture = createFixture()
    const result = runMigration(fixture, {
      apply: false,
      daemon: 'verified',
      task: 'verified',
    })
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain('dry run: no changes will be made')
    expect(result.stdout).toContain('would stop verified legacy daemon PIDs: 4242')
    expect(existsSync(fixture.backupDir)).toBe(false)
    expect(existsSync(fixture.log)).toBe(false)
  })
})
