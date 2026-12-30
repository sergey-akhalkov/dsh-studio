#Requires -Version 5.1
<#
.SYNOPSIS
  Preserve legacy Hindsight data and safely stop its verified daemon/logon start.

.DESCRIPTION
  Explicit operator helper for PCs that used the retired installer-provisioned
  Hindsight runtime. The installer no longer installs, starts or removes
  Hindsight; this script never deletes or modifies legacy data, configuration or
  isolated databases. It copies ~/.hindsight, isolated ~/.pg0 Hindsight
  instances, the machine-local hindsight-export.json and a configured local
  export directory into a timestamped backup, verifies every copied file with
  SHA-256, and writes a verified backup-manifest.json.

  Only after the backup is verified does it stop processes verified as the
  legacy Hindsight daemon and unregister the verified legacy logon task
  ("Hindsight embed daemon"). Without -Apply it only prints the plan.

  Legacy banks on other PCs are never merged automatically. After migration,
  choose the shared private Git repository and run explicit initialization in
  Settings -> Hindsight memory; the new plugin runtime uses a separate store.

.PARAMETER DshHome
  Harness home holding the legacy hindsight-export.json. Default: DSH_HOME or
  ~/.dsh.

.PARAMETER HindsightHome
  Legacy Hindsight home. Default: ~/.hindsight.

.PARAMETER PgHome
  Directory holding isolated legacy pg0 instances under instances/hindsight-embed*.
  Default: ~/.pg0.

.PARAMETER BackupDir
  Verified backup destination. Default:
  <DshHome>/.dsh-studio-backups/hindsight-legacy-<timestamp>.

.PARAMETER TaskName
  Legacy logon task name. Default: Hindsight embed daemon.

.PARAMETER Apply
  Create and verify the backup, then stop the verified legacy daemon and remove
  the verified legacy logon task. Without it, only the plan is printed.

.EXAMPLE
  pwsh -NoProfile -File migrate-hindsight.ps1 -Apply

.EXAMPLE
  pwsh -NoProfile -File migrate-hindsight.ps1 -DshHome "$env:TEMP\dsh" -HindsightHome "$env:TEMP\hindsight" -PgHome "$env:TEMP\pg0" -BackupDir "$env:TEMP\hindsight-backup" -Apply
#>
[CmdletBinding()]
param(
  [string]$DshHome,
  [string]$HindsightHome,
  [string]$PgHome,
  [string]$BackupDir,
  [string]$TaskName = 'Hindsight embed daemon',
  [switch]$Apply
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Write-MigrationStep([string]$Message) {
  Write-Host "migrate-hindsight: $Message"
}

function Get-LegacySha256([string]$Path) {
  return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
}

function Add-VerifiedCopy(
  [string]$Source,
  [string]$Destination,
  [string]$Label,
  [string]$RelativePath,
  [System.Collections.Generic.List[object]]$ManifestFiles
) {
  $parent = Split-Path -Parent $Destination
  if ($parent -and -not (Test-Path -LiteralPath $parent -PathType Container)) {
    New-Item -ItemType Directory -Force -Path $parent | Out-Null
  }
  $sourceHash = Get-LegacySha256 $Source
  Copy-Item -LiteralPath $Source -Destination $Destination -Force
  $destinationHash = Get-LegacySha256 $Destination
  if ($sourceHash -ne $destinationHash) {
    throw "backup verification failed for $Label/$RelativePath"
  }
  $ManifestFiles.Add([pscustomobject]@{
    label = $Label
    path = $RelativePath
    sha256 = $sourceHash
    bytes = (Get-Item -LiteralPath $Destination).Length
  })
}

function Copy-VerifiedDirectory(
  [string]$Source,
  [string]$Destination,
  [string]$Label,
  [System.Collections.Generic.List[object]]$ManifestFiles
) {
  if (-not (Test-Path -LiteralPath $Source)) { return }
  if (-not (Test-Path -LiteralPath $Source -PathType Container)) {
    throw "legacy source is not a directory: $Source"
  }
  $sourceRoot = (Resolve-Path -LiteralPath $Source).Path.TrimEnd('\', '/')
  $entries = @(Get-ChildItem -LiteralPath $sourceRoot -Recurse -File -Force -ErrorAction Stop)
  foreach ($file in $entries) {
    $relative = $file.FullName.Substring($sourceRoot.Length).TrimStart('\', '/').Replace('\', '/')
    $destinationFile = Join-Path $Destination ($relative.Replace('/', [System.IO.Path]::DirectorySeparatorChar))
    Add-VerifiedCopy $file.FullName $destinationFile $Label ($Label + '/' + $relative) $ManifestFiles
  }
}

function Copy-VerifiedFile(
  [string]$Source,
  [string]$Destination,
  [string]$Label,
  [string]$RelativePath,
  [System.Collections.Generic.List[object]]$ManifestFiles
) {
  if (-not (Test-Path -LiteralPath $Source)) { return }
  if (-not (Test-Path -LiteralPath $Source -PathType Leaf)) {
    throw "legacy source is not a file: $Source"
  }
  Add-VerifiedCopy $Source $Destination $Label $RelativePath $ManifestFiles
}

function Read-LegacyExportDirectory([string]$ConfigPath) {
  if (-not (Test-Path -LiteralPath $ConfigPath -PathType Leaf)) { return $null }
  try {
    $config = Get-Content -LiteralPath $ConfigPath -Raw | ConvertFrom-Json
  } catch {
    return $null
  }
  if ($null -eq $config) { return $null }
  $property = $config.PSObject.Properties['dir']
  if ($null -eq $property) { return $null }
  $directory = [string]$property.Value
  if ([string]::IsNullOrWhiteSpace($directory)) { return $null }
  if ($directory -match '^(https?|ssh|file)://' -or $directory -match '^[^@\s]+@[^:\s]+:') {
    return $null
  }
  return $directory
}

function Backup-LegacyHindsight(
  [string]$DshHome,
  [string]$HindsightHome,
  [string]$PgHome,
  [string]$BackupDir
) {
  if (Test-Path -LiteralPath $BackupDir) {
    throw "backup directory already exists: $BackupDir"
  }
  New-Item -ItemType Directory -Force -Path $BackupDir | Out-Null
  $files = [System.Collections.Generic.List[object]]::new()
  $state = [ordered]@{}
  if (Test-Path -LiteralPath $HindsightHome -PathType Container) {
    Copy-VerifiedDirectory $HindsightHome (Join-Path $BackupDir 'hindsight-home') 'hindsight-home' $files
    $state['hindsightHome'] = $HindsightHome
  }
  $instancesDir = Join-Path $PgHome 'instances'
  if (Test-Path -LiteralPath $instancesDir -PathType Container) {
    foreach ($instance in @(Get-ChildItem -LiteralPath $instancesDir -Force | Where-Object { $_.Name -like 'hindsight-embed*' })) {
      $relative = 'pg0-instances/' + $instance.Name
      $destination = Join-Path (Join-Path $BackupDir 'pg0-instances') $instance.Name
      if ($instance.PSIsContainer) {
        Copy-VerifiedDirectory $instance.FullName $destination ('pg0-instances/' + $instance.Name) $files
      } else {
        Copy-VerifiedFile $instance.FullName $destination ('pg0-instances/' + $instance.Name) $relative $files
      }
    }
    $state['pgInstances'] = $instancesDir
  }
  $configPath = Join-Path $DshHome 'hindsight-export.json'
  if (Test-Path -LiteralPath $configPath -PathType Leaf) {
    Copy-VerifiedFile $configPath (Join-Path (Join-Path $BackupDir 'dsh-home') 'hindsight-export.json') 'dsh-home' 'dsh-home/hindsight-export.json' $files
    $state['exportConfig'] = $configPath
    $exportDir = Read-LegacyExportDirectory $configPath
    if ($exportDir -and (Test-Path -LiteralPath $exportDir -PathType Container)) {
      $resolvedExport = (Resolve-Path -LiteralPath $exportDir).Path.TrimEnd('\', '/')
      $backupPrefix = $BackupDir.TrimEnd('\', '/') + [System.IO.Path]::DirectorySeparatorChar
      if (
        -not $resolvedExport.Equals($BackupDir.TrimEnd('\', '/'), [StringComparison]::OrdinalIgnoreCase) -and
        -not $resolvedExport.StartsWith($backupPrefix, [StringComparison]::OrdinalIgnoreCase)
      ) {
        Copy-VerifiedDirectory $resolvedExport (Join-Path $BackupDir 'export-dir') 'export-dir' $files
        $state['exportDirectory'] = $resolvedExport
      }
    }
  }
  $manifest = [ordered]@{
    schemaVersion = 1
    verified = $true
    createdAt = (Get-Date).ToUniversalTime().ToString('o')
    files = @($files.ToArray())
  }
  $manifestPath = Join-Path $BackupDir 'backup-manifest.json'
  $json = ($manifest | ConvertTo-Json -Depth 8) + "`n"
  [System.IO.File]::WriteAllText($manifestPath, $json, [System.Text.UTF8Encoding]::new($false))
  if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) {
    throw "backup manifest was not written: $manifestPath"
  }
  $read = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
  if ($null -eq $read -or -not $read.verified) {
    throw 'backup verification failed: manifest is not marked verified'
  }
  foreach ($entry in @($read.files)) {
    $copied = Join-Path $BackupDir (([string]$entry.path).Replace('/', [System.IO.Path]::DirectorySeparatorChar))
    if (-not (Test-Path -LiteralPath $copied -PathType Leaf)) {
      throw "backup verification failed: missing $($entry.path)"
    }
    if ((Get-LegacySha256 $copied) -ne [string]$entry.sha256) {
      throw "backup verification failed: checksum mismatch for $($entry.path)"
    }
  }
  return [pscustomobject]@{
    BackupDir = $BackupDir
    ManifestPath = $manifestPath
    FileCount = @($read.files).Count
  }
}

function Get-LegacyHindsightProcesses {
  $verified = @()
  try {
    $processes = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue)
  } catch {
    return @()
  }
  foreach ($process in $processes) {
    if ($null -eq $process) { continue }
    $processIdProperty = $process.PSObject.Properties['ProcessId']
    if ($null -eq $processIdProperty) { continue }
    $processId = 0
    try { $processId = [int]$processIdProperty.Value } catch { continue }
    if ($processId -le 0 -or $processId -eq $PID) { continue }
    $nameProperty = $process.PSObject.Properties['Name']
    $commandProperty = $process.PSObject.Properties['CommandLine']
    $pathProperty = $process.PSObject.Properties['ExecutablePath']
    $name = if ($null -ne $nameProperty) { [string]$nameProperty.Value } else { '' }
    $commandLine = if ($null -ne $commandProperty) { [string]$commandProperty.Value } else { '' }
    $executable = if ($null -ne $pathProperty) { [string]$pathProperty.Value } else { '' }
    if ([string]::IsNullOrWhiteSpace($commandLine)) { continue }
    if ($commandLine -notmatch '(?i)hindsight[_-]api') { continue }
    $isPython = $name -match '(?i)^pythonw?(\.exe)?$' -or $executable -match '(?i)python'
    $isHindsightBinary = $name -match '(?i)hindsight' -or $executable -match '(?i)hindsight'
    if (-not ($isPython -or $isHindsightBinary)) { continue }
    $verified += [pscustomobject]@{
      ProcessId = $processId
      Name = $name
      ExecutablePath = $executable
      CommandLine = $commandLine
    }
  }
  return $verified
}

function Stop-LegacyHindsightProcess([object]$Process) {
  if ($null -eq $Process -or $null -eq $Process.PSObject.Properties['ProcessId']) {
    throw 'refusing to stop an unverified process'
  }
  Stop-Process -Id ([int]$Process.ProcessId) -Force -ErrorAction Stop
  Write-MigrationStep "stopped verified legacy daemon PID $($Process.ProcessId)"
}

function Get-LegacyLogonTask([string]$TaskName, [string]$StartScriptPath) {
  try {
    $task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue | Select-Object -First 1
  } catch {
    return $null
  }
  if ($null -eq $task) { return $null }
  $actionsProperty = $task.PSObject.Properties['Actions']
  if ($null -eq $actionsProperty -or $null -eq $actionsProperty.Value) { return $null }
  $leaf = Split-Path -Leaf $StartScriptPath
  foreach ($action in @($actionsProperty.Value)) {
    $argumentsProperty = $action.PSObject.Properties['Arguments']
    $arguments = if ($null -ne $argumentsProperty) { [string]$argumentsProperty.Value } else { '' }
    if (-not [string]::IsNullOrWhiteSpace($StartScriptPath) -and $arguments.IndexOf($StartScriptPath, [StringComparison]::OrdinalIgnoreCase) -ge 0) {
      return $task
    }
    if ($arguments -match ('(?i)(?:^|[\\/"''])' + [regex]::Escape($leaf) + '(?:["'']|\s|$)')) {
      return $task
    }
  }
  return $null
}

function Remove-LegacyLogonTask([string]$TaskName) {
  Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction Stop
  Write-MigrationStep "removed verified legacy logon task '$TaskName'"
}

function Invoke-HindsightMigration {
  param(
    [string]$DshHome,
    [string]$HindsightHome,
    [string]$PgHome,
    [string]$BackupDir,
    [string]$TaskName = 'Hindsight embed daemon',
    [switch]$Apply
  )
  if ([string]::IsNullOrWhiteSpace($DshHome)) {
    $DshHome = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' }
  }
  if ([string]::IsNullOrWhiteSpace($HindsightHome)) {
    $HindsightHome = Join-Path $env:USERPROFILE '.hindsight'
  }
  if ([string]::IsNullOrWhiteSpace($PgHome)) {
    $PgHome = Join-Path $env:USERPROFILE '.pg0'
  }
  $DshHome = [System.IO.Path]::GetFullPath($DshHome)
  $HindsightHome = [System.IO.Path]::GetFullPath($HindsightHome)
  $PgHome = [System.IO.Path]::GetFullPath($PgHome)
  if ([string]::IsNullOrWhiteSpace($BackupDir)) {
    $BackupDir = Join-Path $DshHome (Join-Path '.dsh-studio-backups' ('hindsight-legacy-' + (Get-Date -Format 'yyyyMMdd-HHmmss')))
  }
  $BackupDir = [System.IO.Path]::GetFullPath($BackupDir)
  foreach ($legacyRoot in @($HindsightHome, $PgHome)) {
    $prefix = $legacyRoot.TrimEnd('\', '/') + [System.IO.Path]::DirectorySeparatorChar
    if (
      $BackupDir.Equals($legacyRoot.TrimEnd('\', '/'), [StringComparison]::OrdinalIgnoreCase) -or
      $BackupDir.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)
    ) {
      throw "backup directory must not be inside legacy state: $BackupDir"
    }
  }
  $startScript = Join-Path $HindsightHome 'start-hindsight.ps1'
  $processes = @(Get-LegacyHindsightProcesses)
  $logonTask = Get-LegacyLogonTask $TaskName $startScript
  $processLabel = if ($processes.Count -gt 0) { ($processes | ForEach-Object { [string]$_.ProcessId }) -join ', ' } else { 'none' }
  $taskLabel = if ($null -ne $logonTask) { $TaskName } else { 'none' }
  if (-not $Apply) {
    Write-MigrationStep 'dry run: no changes will be made'
    Write-MigrationStep "would verify a backup of legacy state under $HindsightHome and $PgHome"
    Write-MigrationStep "backup directory: $BackupDir"
    Write-MigrationStep "would stop verified legacy daemon PIDs: $processLabel"
    Write-MigrationStep "would remove verified legacy logon task: $taskLabel"
    Write-MigrationStep 'legacy data is preserved; no memory banks are merged automatically'
    return [pscustomobject]@{
      DryRun = $true
      BackupDir = $BackupDir
      Processes = $processes
      LogonTask = $taskLabel
    }
  }
  $backup = Backup-LegacyHindsight $DshHome $HindsightHome $PgHome $BackupDir
  Write-MigrationStep "verified backup at $($backup.BackupDir) ($($backup.FileCount) file(s))"
  foreach ($process in $processes) {
    Stop-LegacyHindsightProcess $process
  }
  if ($null -ne $logonTask) {
    Remove-LegacyLogonTask $TaskName
  }
  Write-MigrationStep 'legacy data, configuration and databases were preserved untouched'
  Write-MigrationStep 'no memory banks were merged automatically; choose the shared repository and run explicit initialization in Settings -> Hindsight memory'
  return [pscustomobject]@{
    DryRun = $false
    BackupDir = $backup.BackupDir
    ManifestPath = $backup.ManifestPath
    FileCount = $backup.FileCount
    Processes = $processes
    LogonTask = $taskLabel
  }
}

if ($MyInvocation.InvocationName -ne '.') {
  $result = Invoke-HindsightMigration -DshHome $DshHome -HindsightHome $HindsightHome -PgHome $PgHome -BackupDir $BackupDir -TaskName $TaskName -Apply:$Apply
  if ($result.DryRun) {
    Write-MigrationStep 'dry run complete'
  } else {
    Write-MigrationStep 'migration complete'
  }
}
