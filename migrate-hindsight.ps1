#Requires -Version 5.1
<#
.SYNOPSIS
  Preserve legacy Hindsight data and safely stop its verified daemon/logon start.

.DESCRIPTION
  Explicit operator helper for PCs that used the retired installer-provisioned
  Hindsight runtime. The installer no longer installs, starts or removes
  Hindsight; this script never deletes or modifies legacy data, configuration or
  isolated databases. It copies ~/.hindsight, the legacy pg0 database resolved
  from the legacy embed profile (including explicitly configured non-default
  instances), the machine-local hindsight-export.json and a configured local
  export directory into a timestamped backup, verifies every copied file with
  SHA-256, and writes a verified backup-manifest.json.

  Only after the backup is verified does it stop processes verified as the
  legacy Hindsight daemon (listening on the legacy configured port and outside
  the new plugin runtime) and unregister the verified legacy logon task
  ("Hindsight embed daemon"). The process identity is re-verified immediately
  before stopping. Without -Apply it only prints the plan.

  When the configured legacy database cannot be resolved and backed up, the
  helper refuses to stop the daemon. Legacy banks on other PCs are never merged
  automatically. After migration, choose the shared private Git repository and
  run explicit initialization in Settings -> Hindsight memory; the new plugin
  runtime uses a separate store.

.PARAMETER DshHome
  Harness home holding the legacy hindsight-export.json and the new plugin data
  root. Default: DSH_HOME or ~/.dsh.

.PARAMETER HindsightHome
  Legacy Hindsight home holding the embed profile and start script. Default:
  ~/.hindsight.

.PARAMETER PgHome
  Directory holding isolated legacy pg0 instances under instances/*. Default:
  ~/.pg0.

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
  $sourceRoot = (Get-Item -LiteralPath $Source -ErrorAction Stop).FullName.TrimEnd('\', '/')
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

function Get-LegacyEnvValue([string[]]$Lines, [string]$Name) {
  $pattern = '^\s*(?:export\s+)?' + [regex]::Escape($Name) + '\s*=(.*)$'
  $value = ''
  foreach ($line in $Lines) {
    $match = [regex]::Match($line, $pattern)
    if ($match.Success) {
      $value = $match.Groups[1].Value.Trim()
      if (
        $value.Length -ge 2 -and
        $value[0] -eq $value[$value.Length - 1] -and
        ($value[0] -eq '"' -or $value[0] -eq "'")
      ) {
        $value = $value.Substring(1, $value.Length - 2)
      }
    }
  }
  return $value
}

function Read-LegacyEmbedProfile([string]$HindsightHome) {
  $profilePath = Join-Path $HindsightHome 'embed'
  $hasProfile = Test-Path -LiteralPath $profilePath -PathType Leaf
  $lines = if ($hasProfile) { @(Get-Content -LiteralPath $profilePath) } else { @() }
  $databaseUrl = Get-LegacyEnvValue $lines 'HINDSIGHT_EMBED_API_DATABASE_URL'
  if ([string]::IsNullOrWhiteSpace($databaseUrl)) {
    $databaseUrl = Get-LegacyEnvValue $lines 'HINDSIGHT_API_DATABASE_URL'
  }
  if ([string]::IsNullOrWhiteSpace($databaseUrl)) {
    $databaseUrl = 'pg0://hindsight-embed-default'
  }
  $port = 8888
  $portText = Get-LegacyEnvValue $lines 'HINDSIGHT_API_PORT'
  if (-not [string]::IsNullOrWhiteSpace($portText)) {
    $parsedPort = 0
    if (
      -not [int]::TryParse($portText.Trim(), [ref]$parsedPort) -or
      $parsedPort -lt 1 -or
      $parsedPort -gt 65535
    ) {
      throw "cannot confirm the legacy Hindsight port in ${profilePath}: '$portText'"
    }
    $port = $parsedPort
  }
  return [pscustomobject]@{
    ProfilePath = $profilePath
    HasProfile = $hasProfile
    Port = $port
    DatabaseUrl = $databaseUrl
  }
}

function Get-DirectoryFileCount([string]$Path) {
  if (-not (Test-Path -LiteralPath $Path -PathType Container)) { return -1 }
  try {
    return @(Get-ChildItem -LiteralPath $Path -Recurse -File -Force -ErrorAction Stop).Count
  } catch {
    return -1
  }
}

function Test-FullyQualifiedPath([string]$Path) {
  if ([string]::IsNullOrWhiteSpace($Path)) { return $false }
  if ($Path -notmatch '^(?:[A-Za-z]:[\\/]|(?:\\\\|//)(?:\?[\\/])?[^\\/]+[\\/][^\\/]+)') {
    return $false
  }
  try {
    [System.IO.Path]::GetFullPath($Path) | Out-Null
  } catch {
    return $false
  }
  return $true
}

function Resolve-LegacyDatabases([string]$HindsightHome, [string]$PgHome, [object]$LegacyConfig) {
  $instancesDir = Join-Path $PgHome 'instances'
  $hasLegacyState =
    (Test-Path -LiteralPath $HindsightHome -PathType Container) -or
    (Test-Path -LiteralPath $instancesDir -PathType Container)
  if (-not $hasLegacyState) {
    return [pscustomobject]@{ Confirmed = $true; Reason = ''; Instances = @(); Primary = @() }
  }
  $url = [string]$LegacyConfig.DatabaseUrl
  if ([string]::IsNullOrWhiteSpace($url) -or $url -notmatch '^(?i)pg0://') {
    return [pscustomobject]@{
      Confirmed = $false
      Reason = 'unsupported legacy database URL (only pg0:// databases can be backed up)'
      Instances = @()
      Primary = @()
    }
  }
  $rest = $url.Substring(6)
  $queryText = ''
  $queryIndex = $rest.IndexOf('?')
  if ($queryIndex -ge 0) {
    $queryText = $rest.Substring($queryIndex + 1)
    $rest = $rest.Substring(0, $queryIndex)
  }
  $hashIndex = $rest.IndexOf('#')
  if ($hashIndex -ge 0) { $rest = $rest.Substring(0, $hashIndex) }
  $name = [uri]::UnescapeDataString($rest.Trim('/'))
  if (
    [string]::IsNullOrWhiteSpace($name) -or
    $name -match '[\\/]' -or
    $name -eq '.' -or
    $name -eq '..'
  ) {
    return [pscustomobject]@{
      Confirmed = $false
      Reason = 'configured legacy database URL has no valid pg0 instance name'
      Instances = @()
      Primary = @()
    }
  }
  $required = @()
  $instanceDir = Join-Path $instancesDir $name
  if ((Get-DirectoryFileCount $instanceDir) -gt 0) {
    $required += [pscustomobject]@{
      Name = $name
      Source = (Resolve-Path -LiteralPath $instanceDir).ProviderPath
      Label = 'pg0-instances/' + $name
      Required = $true
    }
  }
  if (-not [string]::IsNullOrWhiteSpace($queryText)) {
    foreach ($part in @($queryText -split '&')) {
      if ([string]::IsNullOrWhiteSpace($part)) { continue }
      $equals = $part.IndexOf('=')
      $key = if ($equals -ge 0) { $part.Substring(0, $equals) } else { $part }
      $rawValue = if ($equals -ge 0) { $part.Substring($equals + 1) } else { '' }
      if ($key -ne 'data_dir') { continue }
      if ([string]::IsNullOrWhiteSpace($rawValue)) {
        return [pscustomobject]@{
          Confirmed = $false
          Reason = 'configured legacy database data_dir is empty'
          Instances = @()
          Primary = @()
        }
      }
      $decoded = [uri]::UnescapeDataString($rawValue.Replace('+', ' '))
      if (-not (Test-FullyQualifiedPath $decoded)) {
        return [pscustomobject]@{
          Confirmed = $false
          Reason = 'configured legacy database data_dir is not a fully qualified path'
          Instances = @()
          Primary = @()
        }
      }
      $dataDir = [System.IO.Path]::GetFullPath($decoded)
      if ((Get-DirectoryFileCount $dataDir) -le 0) {
        return [pscustomobject]@{
          Confirmed = $false
          Reason = "configured legacy database data_dir is missing, empty or unreadable: $dataDir"
          Instances = @()
          Primary = @()
        }
      }
      $sameAsInstance = $false
      foreach ($existing in $required) {
        if ($dataDir.Equals([string]$existing.Source, [StringComparison]::OrdinalIgnoreCase)) {
          $sameAsInstance = $true
          break
        }
      }
      if (-not $sameAsInstance) {
        $required += [pscustomobject]@{
          Name = $name
          Source = $dataDir
          Label = 'pg0-data/' + $name
          Required = $true
        }
      }
    }
  }
  if ($required.Count -eq 0) {
    return [pscustomobject]@{
      Confirmed = $false
      Reason = "configured legacy database has no non-empty data directory under $instancesDir"
      Instances = @()
      Primary = @()
    }
  }
  $all = [System.Collections.Generic.List[object]]::new()
  $seen = @{}
  foreach ($entry in $required) {
    $key = $entry.Source.ToLowerInvariant()
    if (-not $seen.ContainsKey($key)) {
      $seen[$key] = $true
      $all.Add($entry)
    }
  }
  if (Test-Path -LiteralPath $instancesDir -PathType Container) {
    foreach ($item in @(Get-ChildItem -LiteralPath $instancesDir -Force | Where-Object { $_.Name -like 'hindsight-embed*' })) {
      $source = if ($item.PSIsContainer) { $item.FullName } else { $item.FullName }
      $key = (Resolve-Path -LiteralPath $source).ProviderPath.ToLowerInvariant()
      if (-not $seen.ContainsKey($key)) {
        $seen[$key] = $true
        $all.Add([pscustomobject]@{
          Name = $item.Name
          Source = (Resolve-Path -LiteralPath $source).ProviderPath
          Label = 'pg0-instances/' + $item.Name
          Required = $false
          IsFile = -not $item.PSIsContainer
        })
      }
    }
  }
  return [pscustomobject]@{
    Confirmed = $true
    Reason = ''
    Instances = @($all.ToArray())
    Primary = @($required)
  }
}

function Backup-LegacyHindsight(
  [string]$DshHome,
  [string]$HindsightHome,
  [string]$PgHome,
  [string]$BackupDir,
  [object]$DatabasePlan
) {
  if (Test-Path -LiteralPath $BackupDir) {
    throw "backup directory already exists: $BackupDir"
  }
  New-Item -ItemType Directory -Force -Path $BackupDir | Out-Null
  $files = [System.Collections.Generic.List[object]]::new()
  $databases = @()
  if (Test-Path -LiteralPath $HindsightHome -PathType Container) {
    Copy-VerifiedDirectory $HindsightHome (Join-Path $BackupDir 'hindsight-home') 'hindsight-home' $files
  }
  foreach ($instance in @($DatabasePlan.Instances)) {
    if (-not (Test-Path -LiteralPath $instance.Source)) {
      if ($instance.Required) {
        throw "backup verification failed: required legacy database is missing: $($instance.Source)"
      }
      continue
    }
    $label = [string]$instance.Label
    $destination = Join-Path $BackupDir ($label.Replace('/', [System.IO.Path]::DirectorySeparatorChar))
    if ($instance.PSObject.Properties['IsFile'] -and $instance.IsFile) {
      Copy-VerifiedFile $instance.Source $destination $label $label $files
    } else {
      Copy-VerifiedDirectory $instance.Source $destination $label $files
    }
    if ($instance.Required) { $databases += $label }
  }
  $configPath = Join-Path $DshHome 'hindsight-export.json'
  if (Test-Path -LiteralPath $configPath -PathType Leaf) {
    Copy-VerifiedFile $configPath (Join-Path (Join-Path $BackupDir 'dsh-home') 'hindsight-export.json') 'dsh-home' 'dsh-home/hindsight-export.json' $files
    $exportDir = Read-LegacyExportDirectory $configPath
    if ($exportDir -and (Test-Path -LiteralPath $exportDir -PathType Container)) {
      $resolvedExport = (Resolve-Path -LiteralPath $exportDir).ProviderPath.TrimEnd('\', '/')
      $backupPrefix = $BackupDir.TrimEnd('\', '/') + [System.IO.Path]::DirectorySeparatorChar
      if (
        -not $resolvedExport.Equals($BackupDir.TrimEnd('\', '/'), [StringComparison]::OrdinalIgnoreCase) -and
        -not $resolvedExport.StartsWith($backupPrefix, [StringComparison]::OrdinalIgnoreCase)
      ) {
        Copy-VerifiedDirectory $resolvedExport (Join-Path $BackupDir 'export-dir') 'export-dir' $files
      }
    }
  }
  $manifest = [ordered]@{
    schemaVersion = 1
    verified = $true
    createdAt = (Get-Date).ToUniversalTime().ToString('o')
    databases = @($databases)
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
    Databases = @($databases)
  }
}

function Get-NewPluginDataRoots([string]$DshHome) {
  $roots = @()
  if (-not [string]::IsNullOrWhiteSpace($env:HINDSIGHT_PLUGIN_ROOT)) {
    $roots += $env:HINDSIGHT_PLUGIN_ROOT
  }
  $roots += (Join-Path $DshHome 'hindsight')
  return @($roots | Where-Object { -not [string]::IsNullOrWhiteSpace($_) } | Select-Object -Unique)
}

function Resolve-ComparablePath([string]$Path, [int]$Depth = 0) {
  if ([string]::IsNullOrWhiteSpace($Path) -or $Depth -gt 32) { return $null }
  try {
    $full = [System.IO.Path]::GetFullPath($Path)
  } catch {
    return $null
  }
  $root = [System.IO.Path]::GetPathRoot($full)
  if ([string]::IsNullOrWhiteSpace($root)) { return $null }
  $remainder = $full.Substring($root.Length)
  $segments = @($remainder.Split([char[]]@('\', '/'), [System.StringSplitOptions]::RemoveEmptyEntries))
  $current = $root
  for ($i = 0; $i -lt $segments.Count; $i++) {
    if ($current.EndsWith('\') -or $current.EndsWith('/')) {
      $candidate = $current + $segments[$i]
    } else {
      $candidate = $current + [System.IO.Path]::DirectorySeparatorChar + $segments[$i]
    }
    $item = Get-Item -LiteralPath $candidate -Force -ErrorAction SilentlyContinue
    if ($null -eq $item) {
      $result = $candidate
      for ($j = $i + 1; $j -lt $segments.Count; $j++) {
        $result = $result + [System.IO.Path]::DirectorySeparatorChar + $segments[$j]
      }
      return $result
    }
    $attributesProperty = $item.PSObject.Properties['Attributes']
    $isLink =
      $null -ne $attributesProperty -and
      (($attributesProperty.Value -band [System.IO.FileAttributes]::ReparsePoint) -ne 0)
    if ($isLink) {
      $targetProperty = $item.PSObject.Properties['Target']
      $target = ''
      if ($null -ne $targetProperty) {
        foreach ($value in @($targetProperty.Value)) {
          if (-not [string]::IsNullOrWhiteSpace([string]$value)) {
            $target = [string]$value
            break
          }
        }
      }
      if ([string]::IsNullOrWhiteSpace($target)) { return $null }
      if ($target.StartsWith('\??\')) { $target = $target.Substring(4) }
      try {
        $targetFull = if ([System.IO.Path]::IsPathRooted($target)) {
          [System.IO.Path]::GetFullPath($target)
        } else {
          [System.IO.Path]::GetFullPath((Join-Path $current $target))
        }
      } catch {
        return $null
      }
      if ($null -eq (Get-Item -LiteralPath $targetFull -Force -ErrorAction SilentlyContinue)) {
        return $null
      }
      $suffix = ''
      for ($j = $i + 1; $j -lt $segments.Count; $j++) {
        $suffix = $suffix + [System.IO.Path]::DirectorySeparatorChar + $segments[$j]
      }
      return (Resolve-ComparablePath ($targetFull + $suffix) ($Depth + 1))
    }
    $current = $candidate
  }
  return $current
}

function Test-PathUnderRoot([string]$Path, [string]$Root) {
  if ([string]::IsNullOrWhiteSpace($Path) -or [string]::IsNullOrWhiteSpace($Root)) { return $false }
  # Resolve links so a new runtime merely aliased under a legacy root is not treated as legacy-owned.
  $fullPath = Resolve-ComparablePath $Path
  $fullRoot = Resolve-ComparablePath $Root
  if ([string]::IsNullOrWhiteSpace($fullPath) -or [string]::IsNullOrWhiteSpace($fullRoot)) { return $false }
  $fullPath = $fullPath.TrimEnd('\', '/')
  $fullRoot = $fullRoot.TrimEnd('\', '/')
  if ($fullPath.Equals($fullRoot, [StringComparison]::OrdinalIgnoreCase)) { return $true }
  $prefix = $fullRoot + [System.IO.Path]::DirectorySeparatorChar
  return $fullPath.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)
}

function Test-CommandLineReferencesRoot([string]$CommandLine, [string]$Root) {
  if ([string]::IsNullOrWhiteSpace($CommandLine) -or [string]::IsNullOrWhiteSpace($Root)) { return $false }
  try {
    $fullRoot = [System.IO.Path]::GetFullPath($Root).TrimEnd('\', '/')
  } catch {
    return $false
  }
  if ($CommandLine.IndexOf($fullRoot + [System.IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase) -ge 0) {
    return $true
  }
  if ($CommandLine.IndexOf(($fullRoot + '/'), [StringComparison]::OrdinalIgnoreCase) -ge 0) {
    return $true
  }
  return $false
}

function Test-ProcessUnderNewRuntime([string]$Executable, [string]$CommandLine, [string[]]$NewRoots) {
  foreach ($root in $NewRoots) {
    if (Test-PathUnderRoot $Executable $root) { return $true }
    if (Test-CommandLineReferencesRoot $CommandLine $root) { return $true }
  }
  return $false
}

function Get-LegacyInstallRoots([string]$HindsightHome) {
  $roots = @()
  $startScript = Join-Path $HindsightHome 'start-hindsight.ps1'
  if (Test-Path -LiteralPath $startScript -PathType Leaf) {
    try {
      $text = Get-Content -LiteralPath $startScript -Raw -ErrorAction Stop
    } catch {
      $text = ''
    }
    $pattern = "(?i)&\s*'([^']+)'\s+daemon\s+start|&\s*`"([^`"]+)`"\s+daemon\s+start"
    foreach ($match in [regex]::Matches($text, $pattern)) {
      $embedPath = if ($match.Groups[1].Success) { $match.Groups[1].Value } else { $match.Groups[2].Value }
      if ([string]::IsNullOrWhiteSpace($embedPath)) { continue }
      try {
        $fullEmbed = [System.IO.Path]::GetFullPath($embedPath)
      } catch {
        continue
      }
      $roots += $fullEmbed
      $directory = Split-Path -Parent $fullEmbed
      if (-not [string]::IsNullOrWhiteSpace($directory)) {
        $directoryLeaf = Split-Path -Leaf $directory
        $parent = Split-Path -Parent $directory
        $parentLeaf = if (-not [string]::IsNullOrWhiteSpace($parent)) { Split-Path -Leaf $parent } else { '' }
        if ($directoryLeaf -match '(?i)^hindsight-embed$') {
          $roots += $directory
        } elseif ($parentLeaf -match '(?i)^hindsight-embed$') {
          $roots += $parent
        }
      }
    }
  }
  $uvToolRoots = @()
  if (-not [string]::IsNullOrWhiteSpace($env:UV_TOOL_DIR)) { $uvToolRoots += $env:UV_TOOL_DIR }
  if (-not [string]::IsNullOrWhiteSpace($env:APPDATA)) { $uvToolRoots += (Join-Path $env:APPDATA 'uv\tools') }
  if (-not [string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) { $uvToolRoots += (Join-Path $env:LOCALAPPDATA 'uv\tools') }
  if (-not [string]::IsNullOrWhiteSpace($env:XDG_DATA_HOME)) { $uvToolRoots += (Join-Path $env:XDG_DATA_HOME 'uv\tools') }
  if (-not [string]::IsNullOrWhiteSpace($env:USERPROFILE)) {
    $uvToolRoots += (Join-Path $env:USERPROFILE '.local\share\uv\tools')
    $userBinEmbed = Join-Path $env:USERPROFILE '.local\bin\hindsight-embed.exe'
    if (Test-Path -LiteralPath $userBinEmbed -PathType Leaf) {
      $roots += $userBinEmbed
    }
  }
  foreach ($uvRoot in $uvToolRoots) {
    $toolDir = Join-Path $uvRoot 'hindsight-embed'
    if (Test-Path -LiteralPath $toolDir -PathType Container) {
      $roots += $toolDir
    }
  }
  return @($roots | Where-Object { -not [string]::IsNullOrWhiteSpace($_) } | Select-Object -Unique)
}

function Get-LegacyListeningProcessIds([int]$Port) {
  try {
    $connections = @(Get-NetTCPConnection -ErrorAction Stop)
  } catch {
    throw "cannot verify the legacy Hindsight listener on port ${Port}: $($_.Exception.Message)"
  }
  $processIds = @()
  foreach ($connection in $connections) {
    if ($null -eq $connection) { continue }
    $localPortProperty = $connection.PSObject.Properties['LocalPort']
    $remotePortProperty = $connection.PSObject.Properties['RemotePort']
    $ownerProperty = $connection.PSObject.Properties['OwningProcess']
    if ($null -eq $localPortProperty -or $null -eq $remotePortProperty -or $null -eq $ownerProperty) { continue }
    if ([int]$localPortProperty.Value -eq $Port -and [int]$remotePortProperty.Value -eq 0) {
      $processIds += [int]$ownerProperty.Value
    }
  }
  return @($processIds | Select-Object -Unique)
}

function Get-LegacyHindsightProcesses([string]$DshHome, [string]$HindsightHome, [object]$LegacyConfig) {
  $candidates = @()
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
    $candidates += [pscustomobject]@{
      ProcessId = $processId
      Name = $name
      ExecutablePath = $executable
      CommandLine = $commandLine
    }
  }
  if ($candidates.Count -eq 0) { return @() }
  $installRoots = @(Get-LegacyInstallRoots $HindsightHome)
  if ($installRoots.Count -eq 0) {
    throw 'cannot confirm the legacy Hindsight installation location; refusing to stop processes'
  }
  $newRoots = @(Get-NewPluginDataRoots $DshHome)
  $listeningProcessIds = @(Get-LegacyListeningProcessIds ([int]$LegacyConfig.Port))
  $verified = @()
  foreach ($candidate in $candidates) {
    if ([string]::IsNullOrWhiteSpace($candidate.ExecutablePath)) { continue }
    if (Test-ProcessUnderNewRuntime $candidate.ExecutablePath $candidate.CommandLine $newRoots) { continue }
    $owned = $false
    foreach ($root in $installRoots) {
      if (Test-PathUnderRoot $candidate.ExecutablePath $root) {
        $owned = $true
        break
      }
    }
    if (-not $owned) { continue }
    if ($listeningProcessIds -notcontains $candidate.ProcessId) { continue }
    $verified += $candidate
  }
  return $verified
}

function Confirm-LegacyHindsightProcess([object]$Process, [string]$DshHome, [string]$HindsightHome, [object]$LegacyConfig) {
  if ($null -eq $Process -or $null -eq $Process.PSObject.Properties['ProcessId']) {
    throw 'refusing to stop an unverified process'
  }
  $processId = [int]$Process.ProcessId
  $current = @(Get-LegacyHindsightProcesses $DshHome $HindsightHome $LegacyConfig) |
    Where-Object { $_.ProcessId -eq $processId } |
    Select-Object -First 1
  if ($null -eq $current) {
    throw "refusing to stop PID ${processId}: legacy Hindsight daemon identity could not be re-verified"
  }
  if (
    [string]$current.ExecutablePath -ne [string]$Process.ExecutablePath -or
    [string]$current.CommandLine -ne [string]$Process.CommandLine
  ) {
    throw "refusing to stop PID ${processId}: legacy Hindsight daemon identity changed"
  }
  return $current
}

function Stop-LegacyHindsightProcess([object]$Process, [string]$DshHome, [string]$HindsightHome, [object]$LegacyConfig) {
  $confirmed = Confirm-LegacyHindsightProcess $Process $DshHome $HindsightHome $LegacyConfig
  Stop-Process -Id ([int]$confirmed.ProcessId) -Force -ErrorAction Stop
  Write-MigrationStep "stopped verified legacy daemon PID $($confirmed.ProcessId)"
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
    if (
      -not [string]::IsNullOrWhiteSpace($StartScriptPath) -and
      $arguments.IndexOf($StartScriptPath, [StringComparison]::OrdinalIgnoreCase) -ge 0
    ) {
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
  $legacyConfig = Read-LegacyEmbedProfile $HindsightHome
  $databasePlan = Resolve-LegacyDatabases $HindsightHome $PgHome $legacyConfig
  if (-not $databasePlan.Confirmed) {
    throw "cannot confirm complete legacy database backup: $($databasePlan.Reason); refusing to stop the legacy daemon"
  }
  $startScript = Join-Path $HindsightHome 'start-hindsight.ps1'
  $processes = @(Get-LegacyHindsightProcesses $DshHome $HindsightHome $legacyConfig)
  $logonTask = Get-LegacyLogonTask $TaskName $startScript
  $processLabel = if ($processes.Count -gt 0) { ($processes | ForEach-Object { [string]$_.ProcessId }) -join ', ' } else { 'none' }
  $taskLabel = if ($null -ne $logonTask) { $TaskName } else { 'none' }
  $databaseLabel = if ($databasePlan.Primary.Count -gt 0) { ($databasePlan.Primary | ForEach-Object { [string]$_.Label }) -join ', ' } else { 'none' }
  if (-not $Apply) {
    Write-MigrationStep 'dry run: no changes will be made'
    Write-MigrationStep "would verify a backup of legacy state under $HindsightHome and $PgHome"
    Write-MigrationStep "legacy database(s): $databaseLabel"
    Write-MigrationStep "backup directory: $BackupDir"
    Write-MigrationStep "would stop verified legacy daemon PIDs: $processLabel"
    Write-MigrationStep "would remove verified legacy logon task: $taskLabel"
    Write-MigrationStep 'legacy data is preserved; no memory banks are merged automatically'
    return [pscustomobject]@{
      DryRun = $true
      BackupDir = $BackupDir
      Databases = $databaseLabel
      Processes = $processes
      LogonTask = $taskLabel
    }
  }
  $backup = Backup-LegacyHindsight $DshHome $HindsightHome $PgHome $BackupDir $databasePlan
  Write-MigrationStep "verified backup at $($backup.BackupDir) ($($backup.FileCount) file(s))"
  foreach ($process in $processes) {
    Stop-LegacyHindsightProcess $process $DshHome $HindsightHome $legacyConfig
  }
  if ($null -ne $logonTask) {
    $currentTask = Get-LegacyLogonTask $TaskName $startScript
    if ($null -eq $currentTask) {
      Write-MigrationStep "legacy logon task '$TaskName' was already absent or changed; not removing"
    } else {
      Remove-LegacyLogonTask $TaskName
    }
  }
  Write-MigrationStep 'legacy data, configuration and databases were preserved untouched'
  Write-MigrationStep 'no memory banks were merged automatically; choose the shared repository and run explicit initialization in Settings -> Hindsight memory'
  return [pscustomobject]@{
    DryRun = $false
    BackupDir = $backup.BackupDir
    ManifestPath = $backup.ManifestPath
    FileCount = $backup.FileCount
    Databases = $databaseLabel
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
