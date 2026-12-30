#Requires -Version 5.1
<#
.SYNOPSIS
  Restore Hindsight memory banks from an exported tree or full generation.

.DESCRIPTION
  Operator fallback for restoring memory banks. Rebuilds each bank's transfer
  archive from a legacy exported JSON tree (`index.json` plus bank folders with
  `export.json`) or from a current complete generation (`generation.json` with
  verified snapshot checksums, `operation-history.json`, and `banks/*` folders).
  Every archived section is carried into the rebuilt archive: data, bank
  config, history, attachment rows and blob bytes. Metadata and checksums are
  verified, the import is submitted through the local Hindsight REST API, and
  imported counts are compared with the manifest. `restore` creates an absent
  bank; `merge` folds an archive's documents into an existing one.

  A generation's `operation-history.json` is validated and reported but never
  sent to Hindsight: it is a plugin-owned inert history artifact. A metadata
  mismatch, missing/extra generation file, bad checksum, bad operation-history
  checksum/count or malformed bank fails the restore with a non-zero exit.

  The exported tree may come from -From, from the machine-local
  ~/.dsh/hindsight-export.json directory, or from a private remote cloned with
  -Repo. The plugin owns the Hindsight runtime; this script never provisions or
  installs one. When the local daemon is down, it offers the offline
  `hindsight-admin import-bank` command instead.

  Nothing is written to the live Harness home or the Hindsight database by this
  script beyond the import it submits.

.PARAMETER From
  Exported JSON tree (the directory holding `banks/` and `index.json`) or a
  complete generation (holding `generation.json`, `operation-history.json` and
  `banks/`).

.PARAMETER Repo
  Private Git remote to clone when the local export copy is gone.

.PARAMETER Bank
  Bank id(s) to restore; default is every bank in the tree.

.PARAMETER Mode
  `restore` (default) creates an absent bank; `merge` imports documents into an
  existing bank with a skip-on-conflict policy.

.PARAMETER TargetBank
  Restore target id (defaults to the archive's source bank). Only valid for one
  selected bank.

.PARAMETER DryRun
  Verify the tree, rebuild each archive in memory, and report the plan without
  contacting the server or changing any bank.

.PARAMETER IncludeHistory
  Restore the operational history section when the archive carries it. Full
  generation archives enable this automatically from their manifest and files.

.PARAMETER SkipVerify
  Skip the post-import count comparison against the manifest.

.PARAMETER ApiUrl
  Local Hindsight endpoint; defaults to HINDSIGHT_API_URL or
  http://127.0.0.1:43111 (the plugin-managed runtime default).

.PARAMETER ArchiveOut
  Directory that receives each rebuilt `.zip` (named after the bank folder).
  Meant for `-DryRun` inspection and for handing an archive to
  `hindsight-admin import-bank` by hand.

.EXAMPLE
  pwsh -NoProfile -File restore-hindsight.ps1 -From "$env:USERPROFILE\hindsight-export" -DryRun

.EXAMPLE
  pwsh -NoProfile -File restore-hindsight.ps1 -Repo https://example.invalid/private/hindsight-export.git

.EXAMPLE
  pwsh -NoProfile -File restore-hindsight.ps1 -From "$env:TEMP\hindsight-generation" -DryRun
#>
[CmdletBinding()]
param(
  [string]$From,
  [string]$Repo,
  [string[]]$Bank,
  [ValidateSet('restore', 'merge')]
  [string]$Mode = 'restore',
  [string]$TargetBank,
  [switch]$DryRun,
  [switch]$IncludeHistory,
  [switch]$SkipVerify,
  [string]$ApiUrl,
  [string]$ArchiveOut
)

$ErrorActionPreference = 'Stop'
$script:SchemaVersion = 1
$script:GenerationMode = $false
$script:GenerationId = ''
$script:GenerationOperationCount = 0
if ([string]::IsNullOrWhiteSpace($ApiUrl)) {
  $ApiUrl = if ($env:HINDSIGHT_API_URL) { $env:HINDSIGHT_API_URL } else { 'http://127.0.0.1:43111' }
}
$ApiUrl = $ApiUrl.TrimEnd('/')

try { Add-Type -AssemblyName System.IO.Compression -ErrorAction Stop } catch { }
try { Add-Type -AssemblyName System.IO.Compression.FileSystem -ErrorAction Stop } catch { }
try { Add-Type -AssemblyName System.Net.Http -ErrorAction Stop } catch { }

function Write-Step([string]$Message) {
  Write-Host "restore-hindsight: $Message"
}

function Remove-Scratch {
  if ($script:ScratchZip -and (Test-Path -LiteralPath $script:ScratchZip)) {
    Remove-Item -LiteralPath $script:ScratchZip -Force -ErrorAction SilentlyContinue
  }
  if ($script:CloneRoot -and (Test-Path -LiteralPath $script:CloneRoot)) {
    Remove-Item -LiteralPath $script:CloneRoot -Recurse -Force -ErrorAction SilentlyContinue
  }
}

function Stop-WithError([int]$Code, [string]$Message) {
  Remove-Scratch
  [Console]::Error.WriteLine("restore-hindsight: $Message")
  exit $Code
}

function Read-JsonFile([string]$Path) {
  if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) {
    Stop-WithError 1 "missing file: $Path"
  }
  try {
    $raw = Get-Content -LiteralPath $Path -Raw
    if ((Get-Command ConvertFrom-Json).Parameters.ContainsKey('NoEnumerate')) {
      $parsed = $raw | ConvertFrom-Json -NoEnumerate
    } else {
      $parsed = $raw | ConvertFrom-Json
    }
    return ,$parsed
  } catch {
    Stop-WithError 1 "invalid JSON in ${Path}: $($_.Exception.Message)"
  }
}

function Test-IsJsonObject($Value) {
  return ($null -ne $Value -and $Value.GetType().FullName -eq 'System.Management.Automation.PSCustomObject')
}

function Get-ExactJsonProperty([object]$Object, [string]$Name) {
  if ($null -eq $Object) { return $null }
  foreach ($property in $Object.PSObject.Properties) {
    if ($property.Name -ceq $Name) { return $property }
  }
  return $null
}

function Test-JsonInteger($Value) {
  if ($null -eq $Value -or $Value -is [bool]) { return $false }
  if (
    -not (
      $Value -is [int] -or
      $Value -is [long] -or
      $Value -is [int16] -or
      $Value -is [byte] -or
      $Value -is [decimal] -or
      $Value -is [double] -or
      $Value -is [single]
    )
  ) {
    return $false
  }
  $number = [double]$Value
  if ([double]::IsNaN($number) -or [double]::IsInfinity($number)) { return $false }
  return [math]::Floor($number) -eq $number
}

function Test-JsonStringLike($Value) {
  return ($Value -is [string] -or $Value -is [System.DateTime])
}

function Assert-OperationHistoryEntry([object]$Entry, [int]$Index) {
  $invalid = "generation metadata mismatch: operation-history.json contains an invalid inert entry at index $Index"
  if (-not (Test-IsJsonObject $Entry)) { Stop-WithError 1 $invalid }
  foreach ($name in @('operationId', 'taskType')) {
    $property = Get-ExactJsonProperty $Entry $name
    if ($null -eq $property -or -not (Test-JsonStringLike $property.Value)) {
      Stop-WithError 1 $invalid
    }
  }
  foreach ($name in @('bankId', 'createdAt', 'updatedAt', 'completedAt', 'webhookId', 'eventId')) {
    $property = Get-ExactJsonProperty $Entry $name
    if ($null -eq $property) { Stop-WithError 1 $invalid }
    if ($null -ne $property.Value -and -not (Test-JsonStringLike $property.Value)) {
      Stop-WithError 1 $invalid
    }
  }
  $statusProperty = Get-ExactJsonProperty $Entry 'status'
  if (
    $null -eq $statusProperty -or
    -not ($statusProperty.Value -is [string]) -or
    -not ($statusProperty.Value -ceq 'pending' -or $statusProperty.Value -ceq 'processing')
  ) {
    Stop-WithError 1 $invalid
  }
  $attemptsProperty = Get-ExactJsonProperty $Entry 'attempts'
  if (
    $null -eq $attemptsProperty -or
    -not (Test-JsonInteger $attemptsProperty.Value) -or
    [double]$attemptsProperty.Value -lt 1
  ) {
    Stop-WithError 1 $invalid
  }
  $summaryProperty = Get-ExactJsonProperty $Entry 'summary'
  if ($null -eq $summaryProperty -or -not (Test-IsJsonObject $summaryProperty.Value)) {
    Stop-WithError 1 $invalid
  }
}

function Get-ArchiveHistoryRows([string]$Path) {
  if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { return @() }
  $parsed = Read-JsonFile $Path
  if ($null -eq $parsed) { return @() }
  if ($parsed -is [System.Array]) { return @($parsed) }
  if (Test-IsJsonObject $parsed) {
    foreach ($key in @('items', 'entries', 'rows', 'audit_log', 'llm_requests')) {
      $property = $parsed.PSObject.Properties[$key]
      if ($null -ne $property -and $property.Value -is [System.Array]) {
        return @($property.Value)
      }
    }
  }
  return @()
}

function Get-AsyncOperationSummary([string]$Folder) {
  $opsPath = Join-Path (Join-Path $Folder 'data') 'async_operations.json'
  if (-not (Test-Path -LiteralPath $opsPath -PathType Leaf)) {
    return [pscustomobject]@{ Total = 0; Finished = 0 }
  }
  $ops = Read-JsonFile $opsPath
  if ($null -eq $ops -or -not ($ops -is [System.Array])) {
    Stop-WithError 1 "archive in $Folder has a malformed data/async_operations.json"
  }
  $rows = @($ops)
  $finished = 0
  foreach ($row in $rows) {
    if (-not (Test-IsJsonObject $row)) { continue }
    $statusProperty = Get-ExactJsonProperty $row 'status'
    if ($null -eq $statusProperty -or -not ($statusProperty.Value -is [string])) { continue }
    if (
      $statusProperty.Value -ceq 'completed' -or
      $statusProperty.Value -ceq 'failed' -or
      $statusProperty.Value -ceq 'cancelled'
    ) {
      $finished += 1
    }
  }
  return [pscustomobject]@{ Total = $rows.Count; Finished = $finished }
}

function Resolve-ExportRoot {
  if ($Repo) {
    $clone = Join-Path ([System.IO.Path]::GetTempPath()) ("hindsight-restore-" + [guid]::NewGuid().ToString('N').Substring(0, 8))
    Write-Step "cloning the private export remote into a temporary directory"
    try {
      # Generation checksums cover raw Git blob bytes; disable EOL conversion on checkout.
      & git -c core.autocrlf=false -c core.eol=lf clone --quiet $Repo $clone
      if ($LASTEXITCODE -ne 0) { Stop-WithError 1 "git clone failed (exit $LASTEXITCODE)" }
    } catch {
      Stop-WithError 1 "cannot clone the export remote: $($_.Exception.Message)"
    }
    $script:CloneRoot = $clone
    return $clone
  }
  if ($From) {
    if (-not (Test-Path -LiteralPath $From -PathType Container)) { Stop-WithError 1 "export directory not found: $From" }
    return (Resolve-Path -LiteralPath $From).Path
  }
  $dshHome = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' }
  $machineFile = Join-Path $dshHome 'hindsight-export.json'
  if (Test-Path -LiteralPath $machineFile -PathType Leaf) {
    $machine = Read-JsonFile $machineFile
    if ($machine.dir) { return [string]$machine.dir }
  }
  $fallback = Join-Path $env:USERPROFILE 'hindsight-export'
  if (Test-Path -LiteralPath $fallback -PathType Container) { return $fallback }
  Stop-WithError 1 "no export directory found; pass -From, -Repo, or set dir in $machineFile"
}

function Get-GenerationRootFiles([string]$Root) {
  $marker = [System.IO.Path]::DirectorySeparatorChar + (Split-Path -Leaf $Root) + [System.IO.Path]::DirectorySeparatorChar
  $files = @()
  foreach ($file in Get-ChildItem -LiteralPath $Root -Recurse -File) {
    $index = $file.FullName.LastIndexOf($marker, [StringComparison]::OrdinalIgnoreCase)
    if ($index -lt 0) { Stop-WithError 1 "cannot derive the generation-relative path for $($file.FullName)" }
    $relative = $file.FullName.Substring($index + $marker.Length).Replace('\', '/')
    if (
      $relative -eq 'generation.json' -or
      $relative -eq '.gitignore' -or
      $relative -eq '.git' -or
      $relative.StartsWith('.git/') -or
      $relative -eq '.export-pending.json' -or
      $relative.StartsWith('.export-staging/') -or
      $relative.StartsWith('.export.lock') -or
      $relative.StartsWith('.export-askpass.') -or
      $relative.StartsWith('banks.old-')
    ) { continue }
    $files += $relative
  }
  return $files
}

function Confirm-Generation([string]$Root) {
  $generation = Read-JsonFile (Join-Path $Root 'generation.json')
  if ($null -eq $generation -or [int]$generation.schemaVersion -ne 1) {
    Stop-WithError 1 'generation metadata mismatch: generation.json has an unsupported schema'
  }
  $snapshot = $generation.snapshot
  if ($null -eq $snapshot -or $null -eq $snapshot.checksums) {
    Stop-WithError 1 'generation metadata mismatch: snapshot checksums are missing'
  }
  $declared = @($snapshot.checksums.PSObject.Properties | ForEach-Object { [string]$_.Name })
  $stored = @(Get-GenerationRootFiles $Root)
  $missing = @($declared | Where-Object { $stored -notcontains $_ })
  $undeclared = @($stored | Where-Object { $declared -notcontains $_ })
  if ($missing.Count -gt 0 -or $undeclared.Count -gt 0) {
    $details = @()
    if ($missing.Count -gt 0) { $details += "missing: $($missing -join ', ')" }
    if ($undeclared.Count -gt 0) { $details += "unlisted: $($undeclared -join ', ')" }
    Stop-WithError 1 "generation metadata mismatch: file list does not match generation.json checksums ($($details -join '; '))"
  }
  foreach ($property in $snapshot.checksums.PSObject.Properties) {
    $relative = [string]$property.Name
    $file = Join-Path $Root ($relative.Replace('/', [System.IO.Path]::DirectorySeparatorChar))
    if (-not (Test-Path -LiteralPath $file -PathType Leaf)) {
      Stop-WithError 1 "generation metadata mismatch: missing exported file: $relative"
    }
    $actual = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actual -ne ([string]$property.Value).ToLowerInvariant()) {
      Stop-WithError 1 "generation metadata mismatch: checksum mismatch for $relative"
    }
  }
  $operationHistory = $generation.operationHistory
  if (
    $null -eq $operationHistory -or
    [int]$operationHistory.schemaVersion -ne 1 -or
    [string]$operationHistory.file -ne 'operation-history.json'
  ) {
    Stop-WithError 1 'generation metadata mismatch: operation history reference is invalid'
  }
  $historyPath = Join-Path $Root 'operation-history.json'
  if (-not (Test-Path -LiteralPath $historyPath -PathType Leaf)) {
    Stop-WithError 1 'generation metadata mismatch: operation-history.json is missing'
  }
  $historyHash = (Get-FileHash -LiteralPath $historyPath -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($historyHash -ne ([string]$operationHistory.checksum).ToLowerInvariant()) {
    Stop-WithError 1 'generation metadata mismatch: operation-history.json checksum mismatch'
  }
  $history = Read-JsonFile $historyPath
  $historySchemaProperty = Get-ExactJsonProperty $history 'schemaVersion'
  if (
    -not (Test-IsJsonObject $history) -or
    $null -eq $historySchemaProperty -or
    -not (Test-JsonInteger $historySchemaProperty.Value) -or
    [int]$historySchemaProperty.Value -ne 1
  ) {
    Stop-WithError 1 'generation metadata mismatch: operation-history.json has an unsupported schema'
  }
  $entriesProperty = Get-ExactJsonProperty $history 'entries'
  if ($null -eq $entriesProperty -or -not ($entriesProperty.Value -is [System.Array])) {
    Stop-WithError 1 'generation metadata mismatch: operation-history.json has an unsupported schema'
  }
  $entries = @($entriesProperty.Value)
  if ($entries.Count -ne [int]$operationHistory.count) {
    Stop-WithError 1 'generation metadata mismatch: operation-history.json count mismatch'
  }
  for ($index = 0; $index -lt $entries.Count; $index++) {
    Assert-OperationHistoryEntry $entries[$index] $index
  }
  $script:GenerationOperationCount = $entries.Count
  $script:GenerationId = [string]$snapshot.generationId
  $banksProperty = $generation.PSObject.Properties['banks']
  if ($null -eq $banksProperty -or $null -eq $banksProperty.Value) {
    Stop-WithError 1 'generation metadata mismatch: generation.json lists no banks'
  }
  $banks = @()
  foreach ($entry in @($banksProperty.Value)) {
    if ($null -eq $entry) { continue }
    $bankId = [string]$entry.bankId
    $folderName = [string]$entry.folder
    if ([string]::IsNullOrWhiteSpace($bankId) -or [string]::IsNullOrWhiteSpace($folderName)) {
      Stop-WithError 1 'generation metadata mismatch: a bank entry is incomplete'
    }
    if ($folderName -match '[\\/]' -or $folderName -eq '.' -or $folderName -eq '..') {
      Stop-WithError 1 "generation metadata mismatch: invalid bank folder '$folderName'"
    }
    $folder = Join-Path (Join-Path $Root 'banks') $folderName
    if (-not (Test-Path -LiteralPath $folder -PathType Container)) {
      Stop-WithError 1 "generation metadata mismatch: missing bank folder banks/$folderName"
    }
    $banks += [pscustomobject]@{ BankId = $bankId; Folder = $folder }
  }
  if ($banks.Count -eq 0) {
    Stop-WithError 1 'generation metadata mismatch: generation.json lists no banks'
  }
  return $banks
}

function Get-Banks([string]$Root) {
  if (Test-Path -LiteralPath (Join-Path $Root 'generation.json') -PathType Leaf) {
    $script:GenerationMode = $true
    return @(Confirm-Generation $Root)
  }
  $banks = @()
  $indexPath = Join-Path $Root 'index.json'
  if (Test-Path -LiteralPath $indexPath -PathType Leaf) {
    $index = Read-JsonFile $indexPath
    foreach ($entry in @($index.banks)) {
      if ($null -eq $entry) { continue }
      $folder = Join-Path (Join-Path $Root 'banks') ([string]$entry.folder)
      if (-not (Test-Path -LiteralPath $folder -PathType Container)) {
        Stop-WithError 1 "index.json names a missing bank folder: $folder"
      }
      $banks += [pscustomobject]@{ BankId = [string]$entry.bank_id; Folder = $folder }
    }
  }
  if ($banks.Count -eq 0) {
    $banksDir = Join-Path $Root 'banks'
    if (Test-Path -LiteralPath $banksDir -PathType Container) {
      foreach ($directory in Get-ChildItem -LiteralPath $banksDir -Directory) {
        $metadataPath = Join-Path $directory.FullName 'export.json'
        if (-not (Test-Path -LiteralPath $metadataPath -PathType Leaf)) { continue }
        $metadata = Read-JsonFile $metadataPath
        $banks += [pscustomobject]@{ BankId = [string]$metadata.bank_id; Folder = $directory.FullName }
      }
    }
  }
  return $banks
}

function Confirm-BankTree([string]$BankId, [string]$Folder) {
  $manifest = Read-JsonFile (Join-Path $Folder 'manifest.json')
  if ([int]$manifest.schema_version -ne $script:SchemaVersion) {
    Stop-WithError 1 "unsupported transfer schema version $($manifest.schema_version) in $Folder"
  }
  if ([string]$manifest.archive_type -ne 'bank') {
    Stop-WithError 1 "archive in $Folder is not a whole-bank archive"
  }
  if ([string]$manifest.source_bank_id -ne $BankId) {
    $prefix = if ($script:GenerationMode) { 'generation metadata mismatch: ' } else { '' }
    Stop-WithError 1 "${prefix}manifest names bank '$($manifest.source_bank_id)', expected '$BankId'"
  }
  $includesHistory =
    ($manifest.includes_history -eq $true) -or
    (Test-Path -LiteralPath (Join-Path $Folder 'history') -PathType Container) -or
    (Test-Path -LiteralPath (Join-Path $Folder 'mental_model_history.json') -PathType Leaf) -or
    (Test-Path -LiteralPath (Join-Path (Join-Path $Folder 'data') 'async_operations.json') -PathType Leaf)
  $operationSummary = Get-AsyncOperationSummary $Folder
  $totalOperations = [int]$operationSummary.Total
  $finishedOperations = [int]$operationSummary.Finished
  $operationCountProperty = $manifest.PSObject.Properties['operation_count']
  if ($null -ne $operationCountProperty -and $null -ne $operationCountProperty.Value) {
    $manifestOperationCount = 0
    if (-not [int]::TryParse([string]$operationCountProperty.Value, [ref]$manifestOperationCount)) {
      Stop-WithError 1 "manifest operation_count is invalid in $Folder"
    }
    if ($manifestOperationCount -ne $totalOperations) {
      $prefix = if ($script:GenerationMode) { 'generation metadata mismatch: ' } else { '' }
      Stop-WithError 1 "${prefix}manifest operation_count $manifestOperationCount does not match $totalOperations archived operation row(s)"
    }
  }
  $auditRows = @(Get-ArchiveHistoryRows (Join-Path (Join-Path $Folder 'history') 'audit_log.json'))
  $llmRows = @(Get-ArchiveHistoryRows (Join-Path (Join-Path $Folder 'history') 'llm_requests.json'))
  $expectations = [pscustomobject]@{
    FinishedOperations = $finishedOperations
    TotalOperations = $totalOperations
    IncludesHistory = $includesHistory
    AuditLogCount = $auditRows.Count
    LlmRequestCount = $llmRows.Count
  }
  if ($script:GenerationMode) {
    return [pscustomobject]@{ Metadata = $null; Manifest = $manifest; IncludeHistory = $includesHistory; Expectations = $expectations }
  }
  $metadata = Read-JsonFile (Join-Path $Folder 'export.json')
  if ([int]$metadata.schema_version -ne $script:SchemaVersion) {
    Stop-WithError 1 "unsupported export metadata version $($metadata.schema_version) in $Folder"
  }
  if ([string]$metadata.bank_id -ne $BankId) {
    Stop-WithError 1 "export.json names bank '$($metadata.bank_id)', expected '$BankId'"
  }
  foreach ($property in $metadata.checksums.PSObject.Properties) {
    $relative = ([string]$property.Name).Replace('/', [System.IO.Path]::DirectorySeparatorChar)
    $file = Join-Path $Folder $relative
    if (-not (Test-Path -LiteralPath $file -PathType Leaf)) {
      Stop-WithError 1 "missing exported file: $($property.Name)"
    }
    $actual = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actual -ne ([string]$property.Value).ToLowerInvariant()) {
      Stop-WithError 1 "checksum mismatch for $($property.Name) in $Folder"
    }
  }
  # Every archive entry must be covered by a checksum, not merely the listed ones.
  $declared = @($metadata.checksums.PSObject.Properties | ForEach-Object { [string]$_.Name })
  # Derive entries from the bank folder name, not from resolved path lengths:
  # Windows short (8.3) and long path forms can disagree inside one tree.
  $marker = [System.IO.Path]::DirectorySeparatorChar + (Split-Path -Leaf $Folder) + [System.IO.Path]::DirectorySeparatorChar
  $stored = @(
    Get-ChildItem -LiteralPath $Folder -Recurse -File |
      Where-Object { $_.Name -ne 'export.json' } |
      ForEach-Object {
        $index = $_.FullName.LastIndexOf($marker, [StringComparison]::OrdinalIgnoreCase)
        if ($index -lt 0) { Stop-WithError 1 "cannot derive the archive-relative path for $($_.FullName)" }
        $_.FullName.Substring($index + $marker.Length).Replace('\', '/')
      }
  )
  $undeclared = @($stored | Where-Object { $declared -notcontains $_ })
  if ($undeclared.Count -gt 0) {
    Stop-WithError 1 "file(s) without a checksum in export.json: $($undeclared -join ', ')"
  }
  return [pscustomobject]@{ Metadata = $metadata; Manifest = $manifest; IncludeHistory = $includesHistory; Expectations = $expectations }
}

function New-TransferArchive([string]$Folder, [string]$ZipPath) {
  # Same short/long path caution as Confirm-BankTree: locate the bank folder by
  # name and derive each entry below it.
  $marker = [System.IO.Path]::DirectorySeparatorChar + (Split-Path -Leaf $Folder) + [System.IO.Path]::DirectorySeparatorChar
  $files = @(Get-ChildItem -LiteralPath $Folder -Recurse -File | Where-Object { $_.Name -ne 'export.json' })
  if ($files.Count -eq 0) { Stop-WithError 1 "no archive entries found in $Folder" }
  # ZipArchiveMode.Create refuses an existing file; the temp path is reused per bank.
  if (Test-Path -LiteralPath $ZipPath) { Remove-Item -LiteralPath $ZipPath -Force }
  $zip = [System.IO.Compression.ZipFile]::Open($ZipPath, [System.IO.Compression.ZipArchiveMode]::Create)
  try {
    foreach ($file in $files) {
      $index = $file.FullName.LastIndexOf($marker, [StringComparison]::OrdinalIgnoreCase)
      if ($index -lt 0) { Stop-WithError 1 "cannot derive the archive-relative path for $($file.FullName)" }
      $relative = $file.FullName.Substring($index + $marker.Length).Replace('\', '/')
      $entry = $zip.CreateEntry($relative, [System.IO.Compression.CompressionLevel]::Optimal)
      $output = $entry.Open()
      try {
        $input = [System.IO.File]::OpenRead($file.FullName)
        try { $input.CopyTo($output) } finally { $input.Dispose() }
      } finally {
        $output.Dispose()
      }
    }
  } finally {
    $zip.Dispose()
  }
  $read = [System.IO.Compression.ZipFile]::OpenRead($ZipPath)
  try {
    $count = $read.Entries.Count
  } finally {
    $read.Dispose()
  }
  if ($count -ne $files.Count) {
    Stop-WithError 1 "rebuilt archive holds $count entries, expected $($files.Count)"
  }
  return $count
}

function Invoke-Api([string]$Method, [string]$Path, $Body) {
  $parameters = @{
    Method      = $Method
    Uri         = "$ApiUrl$Path"
    TimeoutSec  = 30
    ErrorAction = 'Stop'
  }
  if ($null -ne $Body) {
    $parameters.ContentType = 'application/json'
    $parameters.Body = ($Body | ConvertTo-Json -Depth 6 -Compress)
  }
  try {
    return Invoke-RestMethod @parameters
  } catch {
    Stop-WithError 5 "$Method $Path failed: $($_.Exception.Message)"
  }
}

function Send-ImportArchive([string]$OperationBank, [string]$ZipPath, [string]$ImportMode, [string]$Target, [bool]$HistorySection) {
  $query = "mode=$ImportMode"
  if ($ImportMode -eq 'restore') {
    $query += '&target_bank_id=' + [uri]::EscapeDataString($Target)
    if ($HistorySection) { $query += '&include_history=true' }
  }
  $uri = "$ApiUrl/v1/default/banks/$([uri]::EscapeDataString($OperationBank))/transfer/import?$query"
  $client = [System.Net.Http.HttpClient]::new()
  $stream = [System.IO.File]::OpenRead($ZipPath)
  try {
    $content = [System.Net.Http.MultipartFormDataContent]::new()
    try {
      $fileContent = [System.Net.Http.StreamContent]::new($stream)
      $fileContent.Headers.ContentType = [System.Net.Http.Headers.MediaTypeHeaderValue]::Parse('application/zip')
      $content.Add($fileContent, 'file', [System.IO.Path]::GetFileName($ZipPath))
      $response = $client.PostAsync($uri, $content).GetAwaiter().GetResult()
      $body = $response.Content.ReadAsStringAsync().GetAwaiter().GetResult()
      if (-not $response.IsSuccessStatusCode) {
        Stop-WithError 5 "import submit failed ($([int]$response.StatusCode)): $body"
      }
      return $body | ConvertFrom-Json
    } finally {
      $content.Dispose()
    }
  } finally {
    $stream.Dispose()
    $client.Dispose()
  }
}

function Wait-Operation([string]$OperationBank, [string]$OperationId) {
  $deadline = (Get-Date).AddSeconds(300)
  while ((Get-Date) -lt $deadline) {
    $operation = Invoke-Api 'Get' "/v1/default/banks/$([uri]::EscapeDataString($OperationBank))/operations/$([uri]::EscapeDataString($OperationId))" $null
    $status = [string]$operation.status
    if ($status -eq 'completed') { return $operation }
    if ($status -eq 'failed' -or $status -eq 'cancelled') {
      Stop-WithError 5 "import of bank operation $OperationId $status`: $($operation.error_message)"
    }
    Start-Sleep -Seconds 1
  }
  Stop-WithError 5 "timed out waiting for import operation $OperationId"
}

function Compare-ManifestCounts($Manifest, $Operation, $Expectations) {
  $pairs = @(
    @{ Label = 'documents'; Expected = [int]$Manifest.document_count; Key = 'documents_imported' },
    @{ Label = 'facts'; Expected = [int]$Manifest.fact_count; Key = 'facts_imported' },
    @{ Label = 'observations'; Expected = [int]$Manifest.observation_count; Key = 'observations_imported' },
    @{ Label = 'mental models'; Expected = [int]$Manifest.mental_model_count; Key = 'mental_models_imported' },
    @{ Label = 'knowledge pages'; Expected = [int]$Manifest.knowledge_page_count; Key = 'knowledge_pages_imported' },
    @{ Label = 'directives'; Expected = [int]$Manifest.directive_count; Key = 'directives_imported' },
    @{ Label = 'attachments'; Expected = [int]$Manifest.attachment_count; Key = 'attachments_imported' },
    @{ Label = 'operations'; Expected = [int]$Expectations.FinishedOperations; Key = 'operations_imported' }
  )
  $mismatches = @()
  foreach ($pair in $pairs) {
    $actual = $Operation.result_metadata.($pair.Key)
    if ($null -eq $actual) { $actual = 0 }
    if ([int]$actual -ne [int]$pair.Expected) {
      $mismatches += "  $($pair.Label): expected $($pair.Expected), imported $([int]$actual)"
    }
  }
  if ($mismatches.Count -gt 0) {
    [Console]::Error.WriteLine("restore-hindsight: imported counts differ from the manifest:")
    foreach ($line in $mismatches) { [Console]::Error.WriteLine($line) }
    exit 3
  }
}

function Confirm-HistoryComposition([string]$BankId, $Expectations, $Operation) {
  if (-not $Expectations.IncludesHistory) { return }
  $metadata = $Operation.result_metadata
  $historyProperty = if ($null -ne $metadata) { $metadata.PSObject.Properties['history_rows_imported'] } else { $null }
  if (
    $null -eq $historyProperty -or
    -not (Test-JsonInteger $historyProperty.Value) -or
    [double]$historyProperty.Value -lt 0
  ) {
    [Console]::Error.WriteLine('restore-hindsight: imported history counts differ from the archive:')
    [Console]::Error.WriteLine('  history rows: imported metadata is missing or invalid')
    exit 3
  }
  $checks = @(
    @{ Label = 'audit log'; Suffix = 'audit-logs'; Expected = [int]$Expectations.AuditLogCount },
    @{ Label = 'LLM request history'; Suffix = 'llm-requests'; Expected = [int]$Expectations.LlmRequestCount }
  )
  foreach ($check in $checks) {
    if ($check.Expected -le 0) { continue }
    $items = @()
    $total = $null
    $offset = 0
    $guard = 0
    while ($true) {
      $guard += 1
      if ($guard -gt 1000) {
        Stop-WithError 5 "history pagination exceeded the bound for $($check.Label)"
      }
      $pagePath = "/v1/default/banks/$([uri]::EscapeDataString($BankId))/$($check.Suffix)?limit=100&offset=$offset"
      $page = Invoke-Api 'Get' $pagePath $null
      $itemsProperty = if ($null -ne $page) { $page.PSObject.Properties['items'] } else { $null }
      if ($null -eq $itemsProperty -or -not ($itemsProperty.Value -is [System.Array])) {
        [Console]::Error.WriteLine('restore-hindsight: imported history counts differ from the archive:')
        [Console]::Error.WriteLine("  $($check.Label): response has no item array")
        exit 3
      }
      $pageItems = @($itemsProperty.Value)
      $items += $pageItems
      if ($null -ne $page) {
        $totalProperty = $page.PSObject.Properties['total']
        if (
          $null -ne $totalProperty -and
          (Test-JsonInteger $totalProperty.Value) -and
          [double]$totalProperty.Value -ge 0
        ) {
          $total = [int]$totalProperty.Value
        }
      }
      if ($pageItems.Count -eq 0) { break }
      $offset += $pageItems.Count
      if ($null -ne $total -and $items.Count -ge $total) { break }
    }
    if ($null -eq $total) { $total = $items.Count }
    if ($total -ne $check.Expected -or $items.Count -ne $check.Expected) {
      [Console]::Error.WriteLine('restore-hindsight: imported history counts differ from the archive:')
      [Console]::Error.WriteLine("  $($check.Label): expected $($check.Expected), imported $($items.Count) (total $total)")
      exit 3
    }
  }
}

function Test-Daemon {
  try {
    $health = Invoke-RestMethod -Method Get -Uri "$ApiUrl/health" -TimeoutSec 5 -ErrorAction Stop
    return ([string]$health.status -eq 'healthy')
  } catch {
    return $false
  }
}

function Get-ExistingBanks {
  $ids = @()
  $offset = 0
  while ($true) {
    $listed = Invoke-Api 'Get' "/v1/default/banks?limit=100&offset=$offset" $null
    $page = @($listed.banks)
    foreach ($entry in $page) {
      if ($null -ne $entry) { $ids += [string]$entry.bank_id }
    }
    $total = if ($null -ne $listed.total) { [int]$listed.total } else { $ids.Count }
    if ($page.Count -eq 0 -or $ids.Count -ge $total) { break }
    $offset += $page.Count
  }
  return $ids
}

function Invoke-AdminImport([string]$ZipPath, [string]$Target, [bool]$HistorySection) {
  $admin = Get-Command hindsight-admin -ErrorAction SilentlyContinue
  if (-not $admin) {
    # The temporary archive is deleted on exit, so keep a durable copy for the
    # manual command that follows.
    $kept = Join-Path ([System.IO.Path]::GetTempPath()) ('hindsight-archive-' + [guid]::NewGuid().ToString('N').Substring(0, 8) + '.zip')
    Copy-Item -LiteralPath $ZipPath -Destination $kept -Force
    [Console]::Error.WriteLine('restore-hindsight: the local daemon is not healthy and hindsight-admin is not installed.')
    [Console]::Error.WriteLine("  The rebuilt archive was kept at: $kept")
    [Console]::Error.WriteLine('  Start the plugin-managed Hindsight runtime from Settings -> Hindsight memory, then import offline:')
    [Console]::Error.WriteLine("  hindsight-admin import-bank --archive `"$kept`" --target-bank `"$Target`"")
    exit 4
  }
  Write-Step "daemon unavailable; falling back to hindsight-admin import-bank for $Target"
  $arguments = @('import-bank', '--archive', $ZipPath, '--target-bank', $Target)
  if ($HistorySection) { $arguments += '--include-history' }
  & hindsight-admin @arguments
  if ($LASTEXITCODE -ne 0) { Stop-WithError 5 "hindsight-admin import-bank failed (exit $LASTEXITCODE)" }
}

function New-OperationBankId {
  return 'hindsight-restore-' + [guid]::NewGuid().ToString('N').Substring(0, 8)
}

# ---- main ----

if ($Repo -and $From) { Stop-WithError 1 'use either -From or -Repo, not both' }

$root = Resolve-ExportRoot

try {
  $banks = @(Get-Banks $root)
  if ($Bank) {
    $unknown = @($Bank | Where-Object { $banks.BankId -notcontains $_ })
    if ($unknown.Count -gt 0) {
      Stop-WithError 1 "bank(s) not found in the export tree: $($unknown -join ', ')"
    }
    $banks = @($banks | Where-Object { $Bank -contains $_.BankId })
  }
  if ($banks.Count -eq 0) { Stop-WithError 1 "no exported banks found under $root" }
  if ($TargetBank -and $banks.Count -gt 1) {
    Stop-WithError 1 '-TargetBank is only valid when one bank is selected; pass -Bank'
  }
  if ($script:GenerationMode) {
    Write-Step ("generation {0}: validated; {1} inert operation-history entries (operation-history.json is not sent to Hindsight)" -f $script:GenerationId, $script:GenerationOperationCount)
  }

  $existing = @()
  $daemonAvailable = $false
  if (-not $DryRun) {
    $daemonAvailable = Test-Daemon
    if ($daemonAvailable) { $existing = @(Get-ExistingBanks) }
  }

  $temporary = Join-Path ([System.IO.Path]::GetTempPath()) ("hindsight-restore-" + [guid]::NewGuid().ToString('N') + '.zip')
  $script:ScratchZip = $temporary
  try {
    foreach ($selected in $banks) {
      $verified = Confirm-BankTree $selected.BankId $selected.Folder
      $entries = New-TransferArchive $selected.Folder $temporary
      $target = if ($TargetBank) { $TargetBank } else { $selected.BankId }
      $counts = $verified.Manifest
      $historySection = $IncludeHistory -or $verified.IncludeHistory

      if ($DryRun) {
        if ($ArchiveOut) {
          if (-not (Test-Path -LiteralPath $ArchiveOut -PathType Container)) {
            New-Item -ItemType Directory -Force -Path $ArchiveOut | Out-Null
          }
          $copy = Join-Path $ArchiveOut ((Split-Path -Leaf $selected.Folder) + '.zip')
          Copy-Item -LiteralPath $temporary -Destination $copy -Force
          Write-Step "wrote the rebuilt archive to $copy"
        }
        Write-Step ("would restore bank '{0}' into '{1}' ({2} archive entries, {3} documents, {4} facts, {5} attachments, {6} pages)" -f $selected.BankId, $target, $entries, $counts.document_count, $counts.fact_count, $counts.attachment_count, $counts.knowledge_page_count)
        continue
      }

      if (-not $daemonAvailable) {
        Invoke-AdminImport $temporary $target $historySection
        continue
      }

      if ($Mode -eq 'merge') {
        if ($existing -notcontains $target) {
          Stop-WithError 1 "merge target '$target' does not exist; use -Mode restore to create it"
        }
        $submission = Send-ImportArchive -OperationBank $target -ZipPath $temporary -ImportMode 'merge' -Target $target -HistorySection:$false
        $operation = Wait-Operation $target ([string]$submission.operation_id)
        $metadata = $operation.result_metadata
        Write-Step ("merged bank '{0}': {1} documents imported, {2} skipped" -f $target, $metadata.documents_imported, $metadata.documents_skipped)
        continue
      }

      if ($existing -contains $target) {
        Stop-WithError 2 "target bank '$target' already exists; a restore needs an absent bank. Use -Mode merge to recover documents into it."
      }
      $operationBank = New-OperationBankId
      Invoke-Api 'Put' "/v1/default/banks/$([uri]::EscapeDataString($operationBank))" @{} | Out-Null
      try {
        $submission = Send-ImportArchive -OperationBank $operationBank -ZipPath $temporary -ImportMode 'restore' -Target $target -HistorySection:$historySection
        $operation = Wait-Operation $operationBank ([string]$submission.operation_id)
        if (-not $SkipVerify) {
          Compare-ManifestCounts $counts $operation $verified.Expectations
          Confirm-HistoryComposition $target $verified.Expectations $operation
        }
        Write-Step ("restored bank '{0}' -> '{1}': {2} documents, {3} facts, {4} observations" -f $selected.BankId, $target, $operation.result_metadata.documents_imported, $operation.result_metadata.facts_imported, $operation.result_metadata.observations_imported)
      } finally {
        try { Invoke-Api 'Delete' "/v1/default/banks/$([uri]::EscapeDataString($operationBank))" $null | Out-Null } catch { }
      }
    }
  } finally {
    if (Test-Path -LiteralPath $temporary) { Remove-Item -LiteralPath $temporary -Force -ErrorAction SilentlyContinue }
  }
} finally {
  if ($script:CloneRoot -and (Test-Path -LiteralPath $script:CloneRoot)) {
    Remove-Item -LiteralPath $script:CloneRoot -Recurse -Force -ErrorAction SilentlyContinue
  }
}

Write-Step 'done'
exit 0
