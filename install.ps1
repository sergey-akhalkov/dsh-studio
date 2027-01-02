#Requires -Version 5.1
<#
.SYNOPSIS
Install the portable dsh-studio into a DeepSeek Harness profile in one command.

.DESCRIPTION
The deepseek-harness setup is one bundle: installing it adds every plugin package,
mounts their composition rows, and applies the owner defaults. This script also
enables the shipped optional bundles the setup expects, because a third-party
bundle cannot select them itself. It uses the same mechanisms as the Plugins page:
shipped optional bundles are appended to `dsh.profile.bundles`, registry bundles
are installed with `dsh plugin`, and the setup bundle is installed with the native
plugin manager. The profile's own `cordis.patch.yml` is never modified unless the explicit
-TelegramMeshBundle option provisions its managed Telegram mesh block.

DeepSeek Harness must be closed while the profile is written. By default the
script closes it, waits, installs, and starts it again; pass -NoStopApp to abort
instead when it is running, or -NoRestart to leave it closed.

The script refuses to install into the `desktop` profile when it runs inside a
shell hosted by the running Harness (the desktop profile is the one the app owns):
closing the app would terminate that shell and the session behind it. Run the
installer from an external PowerShell window instead, or run `pnpm dogfood` to
verify this checkout against a copy of the profile without touching the live one.

Hindsight memory is owned by the installed plugin: the installer only installs
and verifies the DSH profile and setup bundle. Runtime preparation, credentials,
backup settings and cluster initialization happen in the plugin's Hindsight
memory settings.
.PARAMETER Profile
Profile name under `$DshHome/profiles`. Default: desktop.

.PARAMETER DshHome
Harness home directory. Default: $env:DSH_HOME, else $HOME/.dsh.

.PARAMETER DshCli
The `dsh` CLI command or path. Default: `dsh` on PATH, else the Desktop CLI.

.PARAMETER IndexUrl
Market index used to pin the released setup bundle. Ignored when -SetupSpec or a
local checkout is used.

.PARAMETER Repository
Repository used for the tag fallback when the index is unreachable.

.PARAMETER SetupVersion
Install this exact setup version instead of the newest listed one. The version
must be at or above 2.0.0, the first release under the new identity, and it also
selects the release tag fallback.

.PARAMETER SetupSpec
An explicit setup source: a directory, a Git spec, a packed archive (a local
.tgz/.tar.gz or an archive URL), or a registry spec such as name@version or
name@tag. The source is verified before the profile changes; it overrides the
index and local checkout.

.PARAMETER NoStopApp
Abort instead of closing a running DeepSeek Harness. Only relevant for the
desktop profile.

.PARAMETER NoRestart
Do not start DeepSeek Harness again after installing.

.PARAMETER NoDesktopShortcut
Do not create the administrator desktop shortcut on the current user's Desktop.

.PARAMETER DryRun
Print the plan without changing anything.

.EXAMPLE
irm https://raw.githubusercontent.com/sergey-akhalkov/dsh-studio/main/install.ps1 | iex

.EXAMPLE
./install.ps1 -DryRun

.EXAMPLE
./install.ps1 -SetupSpec ../dsh-studio/packages/setup -Profile ci -NoStopApp
#>
[CmdletBinding()]
param(
  [string]$Profile = 'desktop',
  [string]$DshHome = $(
    if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $HOME '.dsh' }
  ),
  [string]$DshCli,
  [string]$IndexUrl = 'https://sergey-akhalkov.github.io/dsh-studio/index.json',
  [string]$Repository = 'https://github.com/sergey-akhalkov/dsh-studio',
  [string]$SetupVersion,
  [string]$SetupSpec,
  [string]$TelegramMeshBundle,
  [string]$TelegramMeshNode,
  [switch]$NoStopApp,
  [switch]$NoRestart,
  [switch]$NoDesktopShortcut,
  [switch]$DryRun
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

# BEGIN REPOSITORY METADATA
# Kept in sync with dsh.json by scripts/validate-repo.ts. A standalone copy of
# this script has no repository to read these from.
$DshEngineRange = '>=0.4.0-rc.2'
$ShippedBundles = @(
  '@deepseek-ai/dsh-experimental-tool-worktree',
  '@deepseek-ai/dsh-experimental-plugin-market-bundle',
  '@deepseek-ai/dsh-experimental-session-search',
  '@deepseek-ai/dsh-experimental-terminal-bundle',
  '@deepseek-ai/dsh-experimental-forge-bundle',
  '@deepseek-ai/dsh-experimental-session-titles-bundle',
  '@deepseek-ai/dsh-experimental-voice-input-bundle'
)
$RegistryBundles = @('@deepseek-ai/dsh-subagent-codex')
# Third-party bundles installed from an explicit pnpm spec. The spec pins a
# commit, so a pin bump reinstalls; the package name comes from the profile
# after the install, never from the spec.
$GitBundles = @(
  'github:alchaincyf/huashu-design#186aea4961e30b8104580717fddaa034828336b8',
  'github:QingYunA/answer-me-with-html#0cb929d89232ab64a70c96620410f026a43b087a',
  'github:chromoany/dsh-notify-me#d3f472ce0d35c4079846c3903223d7136f411237'
)
# END REPOSITORY METADATA

# The documented pipeline form also runs on Windows PowerShell 5.1, which has no
# System.Management.Automation.SemanticVersion and no SemVer comparison, so the
# engine range is compared here with plain regular expressions.
function ConvertTo-DshVersion([string]$Value) {
  $match = [regex]::Match(
    $Value,
    '^(?<major>[0-9]+)\.(?<minor>[0-9]+)\.(?<patch>[0-9]+)(?:-(?<pre>[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+(?<build>[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$'
  )
  if (-not $match.Success) {
    throw "Cannot read DSH version '$Value': expected major.minor.patch, optionally followed by -prerelease and +build."
  }
  $prerelease = @()
  if ($match.Groups['pre'].Success) {
    $prerelease = @($match.Groups['pre'].Value.Split('.'))
  }
  return @{
    major = [long]$match.Groups['major'].Value
    minor = [long]$match.Groups['minor'].Value
    patch = [long]$match.Groups['patch'].Value
    prerelease = $prerelease
  }
}

# Returns -1, 0, or 1. Build metadata never participates, numeric prerelease
# identifiers compare numerically and rank below alphanumeric ones, and a
# release ranks above its prereleases.
function Compare-DshVersion([string]$Left, [string]$Right) {
  $a = ConvertTo-DshVersion $Left
  $b = ConvertTo-DshVersion $Right
  foreach ($key in 'major', 'minor', 'patch') {
    if ($a[$key] -ne $b[$key]) {
      if ($a[$key] -lt $b[$key]) { return -1 }
      return 1
    }
  }
  $aPre = @($a.prerelease)
  $bPre = @($b.prerelease)
  if ($aPre.Count -eq 0 -and $bPre.Count -eq 0) { return 0 }
  if ($aPre.Count -eq 0) { return 1 }
  if ($bPre.Count -eq 0) { return -1 }
  $count = [Math]::Max($aPre.Count, $bPre.Count)
  for ($index = 0; $index -lt $count; $index++) {
    if ($index -ge $aPre.Count) { return -1 }
    if ($index -ge $bPre.Count) { return 1 }
    $leftIdentifier = [string]$aPre[$index]
    $rightIdentifier = [string]$bPre[$index]
    $leftNumeric = $leftIdentifier -match '^[0-9]+$'
    $rightNumeric = $rightIdentifier -match '^[0-9]+$'
    if ($leftNumeric -and $rightNumeric) {
      if ([long]$leftIdentifier -ne [long]$rightIdentifier) {
        if ([long]$leftIdentifier -lt [long]$rightIdentifier) { return -1 }
        return 1
      }
    }
    elseif ($leftNumeric) { return -1 }
    elseif ($rightNumeric) { return 1 }
    else {
      $order = [string]::CompareOrdinal($leftIdentifier, $rightIdentifier)
      if ($order -ne 0) { return [Math]::Sign($order) }
    }
  }
  return 0
}

# True when Version satisfies every whitespace-separated clause of Range
# (`>=`, `>`, `<=`, `<`, `=`), e.g. '>=0.2.1-rc.3 <0.3.0'.
function Test-DshEngineRange([string]$Version, [string]$Range) {
  $text = ([string]$Range).Trim()
  if (-not $text) {
    throw "The installer has no DSH engine range; cannot check DSH version '$Version'."
  }
  foreach ($clause in @($text -split '\s+')) {
    $match = [regex]::Match($clause, '^(>=|>|<=|<|=)(.+)$')
    if (-not $match.Success) {
      throw "Cannot read the DSH engine range '$Range': clause '$clause' is not one of >=, >, <=, <, = followed by a version."
    }
    $operator = $match.Groups[1].Value
    $target = $match.Groups[2].Value
    $null = ConvertTo-DshVersion $target
    $comparison = Compare-DshVersion $Version $target
    $passes = if ($operator -eq '>=') { $comparison -ge 0 }
    elseif ($operator -eq '>') { $comparison -gt 0 }
    elseif ($operator -eq '<=') { $comparison -le 0 }
    elseif ($operator -eq '<') { $comparison -lt 0 }
    else { $comparison -eq 0 }
    if (-not $passes) { return $false }
  }
  return $true
}

$SetupPackage = '@dsh-studio/setup'
$SetupRowsMarker = 'dsh-studio-ponytail'
# The first release under the new identity; 1.x profiles are refused instead of
# migrated (a separate major release owns that one-time step).
$SetupVersionFloor = '2.0.0'
# Verified packed sources are retained inside the profile, keyed by content
# digest, so a saved manifest and lockfile survive staging cleanup.
$SetupArchivesDirectory = '.dsh-studio-archives'
function Write-Step([string]$Message) {
  Write-Host "==> $Message"
}

function Write-Ok([string]$Message) {
  Write-Host "    ok $Message"
}

function Write-Skip([string]$Message) {
  Write-Host "    -- $Message"
}

function Write-Warn([string]$Message) {
  Write-Host "    !! $Message" -ForegroundColor Yellow
}

function Test-HasProperty($Object, [string]$Name) {
  if ($null -eq $Object) { return $false }
  return $null -ne $Object.PSObject.Properties[$Name]
}

function Read-JsonFile([string]$Path) {
  return Get-Content -LiteralPath $Path -Raw | ConvertFrom-Json
}

function Save-JsonFile([string]$Path, $Object) {
  $json = ($Object | ConvertTo-Json -Depth 32) + "`n"
  $utf8 = New-Object System.Text.UTF8Encoding($false)
  # Write a sibling first and swap it in: a process killed between the two steps
  # (for example by an app restart racing the installer) must never leave a
  # partially-written profile manifest behind.
  $temporary = "$Path.tmp-$([guid]::NewGuid().ToString('N'))"
  try {
    [System.IO.File]::WriteAllText($temporary, $json, $utf8)
    if (Test-Path -LiteralPath $Path) {
      [System.IO.File]::Replace($temporary, $Path, $null)
    } else {
      Move-Item -LiteralPath $temporary -Destination $Path
    }
  } catch {
    [System.IO.File]::Copy($temporary, $Path, $true)
    Remove-Item -LiteralPath $temporary -Force -ErrorAction SilentlyContinue
  }
}

# The native Codex provider has no effort option and inherits ~/.codex/config.toml.
# Native Codex settings stay authoritative: only missing top-level keys are added.
function Get-CodexConfigPath {
  if (-not [string]::IsNullOrWhiteSpace($env:CODEX_HOME)) {
    return (Join-Path $env:CODEX_HOME 'config.toml')
  }
  return (Join-Path $HOME '.codex/config.toml')
}

function Get-CodexReasoningEffortUpdate([string]$Text) {
  $targets = @('model_reasoning_effort', 'plan_mode_reasoning_effort')
  $present = @{}
  $length = $Text.Length
  $index = 0
  $state = 'normal'
  $lineStart = 0
  $atLineStart = $true
  $depth = 0
  $tableOffset = -1
  # Top-level region only: skip strings, comments, and arrays/inline tables
  # (possibly multi-line) until the first real table header.
  while ($index -lt $length) {
    $ch = $Text[$index]
    if ($state -eq 'normal') {
      if ($atLineStart -and $depth -eq 0) {
        if ($ch -eq ' ' -or $ch -eq "`t" -or $ch -eq "`r") { $index++; continue }
        if ($ch -eq "`n") { $lineStart = $index + 1; $index++; continue }
        if ($ch -eq '#') { $state = 'comment'; $atLineStart = $false; $index++; continue }
        if ($ch -eq '[') { $tableOffset = $lineStart; break }
        $atLineStart = $false
        $key = $null
        if ($ch -eq '"' -or $ch -eq "'") {
          $quote = $ch
          $j = $index + 1
          $builder = New-Object System.Text.StringBuilder
          $closed = $false
          while ($j -lt $length) {
            $c = $Text[$j]
            if ($c -eq "`n" -or $c -eq "`r") { break }
            if ($quote -eq [char]'"' -and $c -eq [char]'\') {
              if ($j + 1 -lt $length) {
                [void]$builder.Append($Text[$j + 1])
                $j += 2
                continue
              }
            }
            if ($c -eq $quote) { $closed = $true; $j++; break }
            [void]$builder.Append($c)
            $j++
          }
          if ($closed) { $key = $builder.ToString(); $index = $j } else { $index++ }
        } else {
          $j = $index
          while ($j -lt $length -and -not [char]::IsWhiteSpace($Text[$j]) -and $Text[$j] -ne [char]'=') { $j++ }
          $key = $Text.Substring($index, $j - $index)
          $index = $j
        }
        if ($null -ne $key) {
          while ($index -lt $length -and ($Text[$index] -eq ' ' -or $Text[$index] -eq "`t")) { $index++ }
          if ($index -lt $length -and $Text[$index] -eq [char]'=') {
            if ($targets -contains $key) { $present[$key] = $true }
            $index++
          }
        }
        continue
      }
      if ($ch -eq "`n") { $lineStart = $index + 1; $atLineStart = $true; $index++; continue }
      if ($ch -eq '#') { $state = 'comment'; $atLineStart = $false; $index++; continue }
      if ($ch -eq [char]'"') {
        if ($index + 2 -lt $length -and $Text[$index + 1] -eq [char]'"' -and $Text[$index + 2] -eq [char]'"') {
          $state = 'multibasic'; $index += 3; $atLineStart = $false; continue
        }
        $state = 'basic'; $atLineStart = $false; $index++; continue
      }
      if ($ch -eq [char]"'") {
        if ($index + 2 -lt $length -and $Text[$index + 1] -eq [char]"'" -and $Text[$index + 2] -eq [char]"'") {
          $state = 'multiliteral'; $index += 3; $atLineStart = $false; continue
        }
        $state = 'literal'; $atLineStart = $false; $index++; continue
      }
      if ($ch -eq [char]'[' -or $ch -eq [char]'{') { $depth++; $atLineStart = $false; $index++; continue }
      if ($ch -eq [char]']' -or $ch -eq [char]'}') {
        if ($depth -gt 0) { $depth-- }
        $atLineStart = $false; $index++; continue
      }
      if (-not [char]::IsWhiteSpace($ch)) { $atLineStart = $false }
      $index++
      continue
    }
    if ($state -eq 'comment') {
      if ($ch -eq "`n") { $state = 'normal'; $lineStart = $index + 1; $atLineStart = $true }
      $index++
      continue
    }
    if ($state -eq 'basic') {
      if ($ch -eq [char]'\') { $index += 2; continue }
      if ($ch -eq [char]'"') { $state = 'normal' }
      $index++
      continue
    }
    if ($state -eq 'literal') {
      if ($ch -eq [char]"'") { $state = 'normal' }
      $index++
      continue
    }
    if ($state -eq 'multibasic' -or $state -eq 'multiliteral') {
      $quote = if ($state -eq 'multibasic') { [char]'"' } else { [char]"'" }
      if ($state -eq 'multibasic' -and $ch -eq [char]'\') { $index += 2; continue }
      if ($ch -eq $quote) {
        $run = 0
        $j = $index
        while ($j -lt $length -and $Text[$j] -eq $quote) { $run++; $j++ }
        if ($run -ge 3) { $state = 'normal' }
        $index = $j
        continue
      }
      $index++
      continue
    }
  }
  $missing = @()
  foreach ($key in $targets) {
    if (-not $present.ContainsKey($key)) { $missing += $key }
  }
  if ($missing.Count -eq 0) {
    return [pscustomobject]@{ Text = $Text; Keys = @() }
  }
  $newline = if ($Text.Contains("`r`n")) { "`r`n" } else { "`n" }
  $block = (@($missing | ForEach-Object { "$_ = `"max`"" }) -join $newline) + $newline
  if ($tableOffset -ge 0) {
    $newText = $Text.Substring(0, $tableOffset) + $block + $Text.Substring($tableOffset)
  } else {
    $separator = if ($Text.Length -gt 0 -and -not $Text.EndsWith("`n")) { $newline } else { '' }
    $newText = $Text + $separator + $block
  }
  return [pscustomobject]@{
    Text = $newText
    Keys = $missing
  }
}

function Update-CodexReasoningEffortDefaults([string]$Path, [string]$BackupDirectory, [string]$Timestamp) {
  for ($attempt = 0; $attempt -lt 3; $attempt++) {
    $existing = if (Test-Path -LiteralPath $Path) { [System.IO.File]::ReadAllText($Path) } else { '' }
    $update = Get-CodexReasoningEffortUpdate $existing
    if ($update.Keys.Count -eq 0) {
      return [pscustomobject]@{ Keys = @(); BackupPath = $null }
    }
    $backup = $null
    if (Test-Path -LiteralPath $Path) {
      $backup = Join-Path $BackupDirectory "codex.config.toml.$Timestamp.bak"
      Copy-Item -LiteralPath $Path -Destination $backup -Force
    }
    $current = if (Test-Path -LiteralPath $Path) { [System.IO.File]::ReadAllText($Path) } else { '' }
    if ($current -cne $existing) {
      if ($null -ne $backup -and (Test-Path -LiteralPath $backup)) {
        Remove-Item -LiteralPath $backup -Force -ErrorAction SilentlyContinue
      }
      continue
    }
    $directory = Split-Path -Parent $Path
    if (-not (Test-Path -LiteralPath $directory)) {
      New-Item -ItemType Directory -Force -Path $directory | Out-Null
    }
    $utf8 = New-Object System.Text.UTF8Encoding($false)
    $temporary = "$Path.tmp-$([guid]::NewGuid().ToString('N'))"
    $replaced = "$temporary.bak"
    try {
      [System.IO.File]::WriteAllText($temporary, $update.Text, $utf8)
      if (Test-Path -LiteralPath $Path) {
        [System.IO.File]::Replace($temporary, $Path, $replaced)
        if (Test-Path -LiteralPath $replaced) { Remove-Item -LiteralPath $replaced -Force }
      } else {
        Move-Item -LiteralPath $temporary -Destination $Path
      }
    } finally {
      if (Test-Path -LiteralPath $temporary) {
        Remove-Item -LiteralPath $temporary -Force -ErrorAction SilentlyContinue
      }
      if (Test-Path -LiteralPath $replaced) {
        Remove-Item -LiteralPath $replaced -Force -ErrorAction SilentlyContinue
      }
    }
    return [pscustomobject]@{ Keys = $update.Keys; BackupPath = $backup }
  }
  throw "Codex config $Path changed during installation; rerun install.ps1."
}

function ConvertTo-YamlSingleQuoted([string]$Value) {
  if ($Value -match '[\r\n]') { throw 'Telegram mesh profile values must be single-line strings' }
  return "'" + $Value.Replace("'", "''") + "'"
}

function Get-OptionalProperty($Object, [string]$Name) {
  if (Test-HasProperty $Object $Name) { return $Object.$Name }
  return $null
}

# Resolve the machine-local node from an offline cluster bundle produced by
# scripts/telegram-mesh-cluster.ts. This runs before any profile or identity file changes.
function Resolve-TelegramMeshProvision {
  param([string]$BundlePath, [string]$RequestedNode)
  if ([string]::IsNullOrWhiteSpace($BundlePath)) { return $null }
  $root = (Resolve-Path -LiteralPath $BundlePath -ErrorAction Stop).Path
  if (-not (Test-Path -LiteralPath $root -PathType Container)) {
    throw "Telegram mesh bundle '$BundlePath' is not a directory."
  }
  $clusterPath = Join-Path $root 'cluster.json'
  if (-not (Test-Path -LiteralPath $clusterPath -PathType Leaf)) {
    throw "Telegram mesh bundle lacks cluster.json: $root"
  }
  $cluster = Read-JsonFile $clusterPath
  if (-not (Test-HasProperty $cluster 'schema') -or [int]$cluster.schema -ne 1) {
    throw 'Telegram mesh bundle has an unsupported cluster.json schema.'
  }
  if (
    -not (Test-HasProperty $cluster 'telegram') -or
    -not (Test-HasProperty $cluster 'nodes') -or
    -not (Test-HasProperty $cluster 'defaults')
  ) {
    throw 'Telegram mesh bundle cluster.json is incomplete.'
  }
  $token = [string](Get-OptionalProperty $cluster.telegram 'token')
  if ([string]::IsNullOrWhiteSpace($token) -or $token -match '[\r\n]') {
    throw 'Telegram mesh bundle has no usable telegram.token.'
  }
  $ownerId = [int64](Get-OptionalProperty $cluster.telegram 'ownerId')
  $chatId = [int64](Get-OptionalProperty $cluster.telegram 'chatId')
  if ($ownerId -le 0) { throw 'Telegram mesh bundle has invalid telegram.ownerId.' }
  if ($chatId -eq 0) { throw 'Telegram mesh bundle has invalid telegram.chatId.' }
  $listenHost = [string](Get-OptionalProperty $cluster.defaults 'listenHost')
  $listenPort = [int](Get-OptionalProperty $cluster.defaults 'listenPort')
  if ($listenPort -lt 1 -or $listenPort -gt 65535 -or [string]::IsNullOrWhiteSpace($listenHost)) {
    throw 'Telegram mesh bundle has invalid listen defaults.'
  }
  $nodes = @($cluster.nodes)
  if ($nodes.Count -eq 0) { throw 'Telegram mesh bundle lists no nodes.' }
  $node = $null
  if (-not [string]::IsNullOrWhiteSpace($RequestedNode)) {
    foreach ($candidate in $nodes) {
      if ([string]$candidate.id -ieq $RequestedNode) { $node = $candidate; break }
    }
    if ($null -eq $node) { throw "Telegram mesh node '$RequestedNode' is not in the bundle." }
  } else {
    $computerNames = @($env:COMPUTERNAME, [System.Net.Dns]::GetHostName()) |
      Where-Object { -not [string]::IsNullOrWhiteSpace($_) } |
      ForEach-Object { $_.ToLowerInvariant() } |
      Select-Object -Unique
    $foundNodes = @()
    foreach ($candidate in $nodes) {
      $candidateComputer = [string](Get-OptionalProperty $candidate 'computerName')
      foreach ($name in $computerNames) {
        if ([string]$candidate.id -ieq $name -or $candidateComputer -ieq $name) {
          $foundNodes += $candidate
          break
        }
      }
    }
    if ($foundNodes.Count -eq 1) {
      $node = $foundNodes[0]
    } elseif ($foundNodes.Count -eq 0 -and $nodes.Count -eq 1) {
      $node = $nodes[0]
    } elseif ($foundNodes.Count -gt 1) {
      throw "Computer '$env:COMPUTERNAME' matches several mesh nodes; pass -TelegramMeshNode."
    } else {
      $ids = ($nodes | ForEach-Object { [string]$_.id }) -join ', '
      throw "Computer '$env:COMPUTERNAME' matches no mesh node ($ids); set computerName in the template or pass -TelegramMeshNode."
    }
  }
  $nodeId = [string]$node.id
  if ($nodeId -notmatch '^[A-Za-z0-9._-]{1,64}$') { throw "Telegram mesh node id is invalid: $nodeId" }
  $nodeDirectory = Join-Path (Join-Path $root 'nodes') $nodeId
  foreach ($file in @('node.crt', 'node.key')) {
    if (-not (Test-Path -LiteralPath (Join-Path $nodeDirectory $file) -PathType Leaf)) {
      throw "Telegram mesh identity is incomplete for node '$nodeId': missing $file"
    }
  }
  if (-not (Test-Path -LiteralPath (Join-Path $root 'ca.crt') -PathType Leaf)) {
    throw 'Telegram mesh bundle lacks ca.crt.'
  }
  $peers = @($nodes | Where-Object { [string]$_.id -ne $nodeId })
  return [pscustomobject]@{
    Root = $root
    Cluster = $cluster
    Node = $node
    NodeId = $nodeId
    Peers = $peers
  }
}

# Copy only this node's key material and write one managed profile patch block.
function Install-TelegramMeshProfile($Provision) {
  if ($null -eq $Provision) { return $null }
  $nodeId = [string]$Provision.NodeId
  $node = $Provision.Node
  $cluster = $Provision.Cluster
  $meshHome = Join-Path $DshHome 'telegram-mesh'
  $identityDir = Join-Path (Join-Path $meshHome 'identity') $nodeId
  $stateDir = Join-Path (Join-Path $meshHome 'state') $nodeId
  New-Item -ItemType Directory -Force -Path $identityDir | Out-Null
  New-Item -ItemType Directory -Force -Path $stateDir | Out-Null
  Copy-Item -LiteralPath (Join-Path $Provision.Root 'ca.crt') -Destination (Join-Path $identityDir 'ca.crt') -Force
  Copy-Item -LiteralPath (Join-Path (Join-Path $Provision.Root 'nodes') (Join-Path $nodeId 'node.crt')) -Destination (Join-Path $identityDir 'node.crt') -Force
  Copy-Item -LiteralPath (Join-Path (Join-Path $Provision.Root 'nodes') (Join-Path $nodeId 'node.key')) -Destination (Join-Path $identityDir 'node.key') -Force

  $defaults = $cluster.defaults
  $label = if ([string]::IsNullOrWhiteSpace([string](Get-OptionalProperty $node 'label'))) { $nodeId } else { [string]$node.label }
  $lines = @(
    '# BEGIN dsh-studio telegram mesh (managed by install.ps1)'
    '- id: dsh-studio-telegram'
    '  disabled: false'
    '  config:'
    "    token: $(ConvertTo-YamlSingleQuoted ([string]$cluster.telegram.token))"
    "    ownerId: $([int64]$cluster.telegram.ownerId)"
    "    chatId: $([int64]$cluster.telegram.chatId)"
    "    instanceId: $(ConvertTo-YamlSingleQuoted $nodeId)"
  )
  foreach ($key in @('pollTimeoutSec', 'questionTtlMs', 'approvalWaitMs')) {
    $value = Get-OptionalProperty $defaults $key
    if ($null -ne $value) { $lines += "    ${key}: $([int]$value)" }
  }
  $lines += @(
    '    mesh:'
    "      label: $(ConvertTo-YamlSingleQuoted $label)"
    "      listenHost: $(ConvertTo-YamlSingleQuoted ([string]$defaults.listenHost))"
    "      listenPort: $([int]$defaults.listenPort)"
    "      caFile: $(ConvertTo-YamlSingleQuoted (Join-Path $identityDir 'ca.crt'))"
    "      certFile: $(ConvertTo-YamlSingleQuoted (Join-Path $identityDir 'node.crt'))"
    "      keyFile: $(ConvertTo-YamlSingleQuoted (Join-Path $identityDir 'node.key'))"
    "      stateDir: $(ConvertTo-YamlSingleQuoted $stateDir)"
  )
  foreach ($key in @('heartbeatIntervalMs', 'electionTimeoutMs', 'leaseDurationMs', 'handoffDelayMs', 'rpcTimeoutMs')) {
    $value = Get-OptionalProperty $defaults $key
    if ($null -ne $value) { $lines += "      ${key}: $([int]$value)" }
  }
  if (@($Provision.Peers).Count -eq 0) {
    $lines += '      peers: []'
  } else {
    $lines += '      peers:'
    foreach ($peer in @($Provision.Peers)) {
      $peerId = [string]$peer.id
      if ($peerId -notmatch '^[A-Za-z0-9._-]{1,64}$') { throw "Telegram mesh peer id is invalid: $peerId" }
      $lines += "        - id: $(ConvertTo-YamlSingleQuoted $peerId)"
      $lines += "          host: $(ConvertTo-YamlSingleQuoted ([string]$peer.host))"
      $lines += "          port: $([int]$peer.port)"
    }
  }
  $lines += '# END dsh-studio telegram mesh (managed by install.ps1)'
  $block = ($lines -join "`n") + "`n"
  $patchPath = Join-Path (Join-Path $DshHome (Join-Path 'profiles' $Profile)) 'cordis.patch.yml'
  $existing = if (Test-Path -LiteralPath $patchPath) { [System.IO.File]::ReadAllText($patchPath) } else { '' }
  $managed = '(?ms)^# BEGIN dsh-studio telegram mesh \(managed by install\.ps1\)\r?\n.*?^# END dsh-studio telegram mesh \(managed by install\.ps1\)\r?\n?'
  if ([regex]::IsMatch($existing, $managed)) {
    $base = [regex]::Replace($existing, $managed, '')
  } else {
    if ($existing -match '(?m)^\s*-\s+id:\s*[''"]?dsh-studio-telegram[''"]?\s*$') {
      throw 'The profile already configures dsh-studio-telegram manually. Remove that row before using -TelegramMeshBundle.'
    }
    $base = $existing
  }
  $combined = if ([string]::IsNullOrWhiteSpace($base)) { $block } else { $base.TrimEnd() + "`n`n" + $block }
  $utf8 = New-Object System.Text.UTF8Encoding($false)
  $temporary = "$patchPath.tmp-$([guid]::NewGuid().ToString('N'))"
  try {
    [System.IO.File]::WriteAllText($temporary, $combined, $utf8)
    if (Test-Path -LiteralPath $patchPath) {
      [System.IO.File]::Replace($temporary, $patchPath, [NullString]::Value)
    } else {
      Move-Item -LiteralPath $temporary -Destination $patchPath
    }
  } finally {
    Remove-Item -LiteralPath $temporary -Force -ErrorAction SilentlyContinue
  }
  return (Get-FileHash -LiteralPath $patchPath -Algorithm SHA256).Hash
}

function Test-HarnessHosted {
  # Tool shells started by a running Harness export these variables; an external
  # PowerShell window started by the user does not.
  if ($env:DSH_SESSION_ID -or $env:DSH_SHELL) { return $true }
  # Fall back to the process tree: the interactive tools run below a
  # "DeepSeek Harness.exe" runner even when the environment was filtered.
  try {
    $processId = $PID
    for ($depth = 0; $depth -lt 16; $depth++) {
      $process = Get-CimInstance Win32_Process -Filter "ProcessId = $processId" -ErrorAction Stop
      if ($null -eq $process) { break }
      $parentId = [int]$process.ParentProcessId
      if ($parentId -le 0) { break }
      $parent = Get-CimInstance Win32_Process -Filter "ProcessId = $parentId" -ErrorAction Stop
      if ($null -eq $parent) { break }
      $parentPath = [string]$parent.ExecutablePath
      if ($parent.Name -eq 'DeepSeek Harness.exe' -or $parentPath -like '*DeepSeek Harness*') {
        return $true
      }
      $processId = $parentId
    }
  } catch {
    return $false
  }
  return $false
}

function Get-ProfileBundles($Manifest) {
  if (-not (Test-HasProperty $Manifest 'dsh')) { return @() }
  if (-not (Test-HasProperty $Manifest.dsh 'profile')) { return @() }
  if (-not (Test-HasProperty $Manifest.dsh.profile 'bundles')) { return @() }
  return @($Manifest.dsh.profile.bundles)
}

function Set-ProfileBundles($Manifest, [object[]]$Bundles) {
  if (-not (Test-HasProperty $Manifest 'dsh')) { $Manifest | Add-Member -MemberType NoteProperty -Name dsh -Value ([pscustomobject]@{}) }
  if (-not (Test-HasProperty $Manifest.dsh 'profile')) { $Manifest.dsh | Add-Member -MemberType NoteProperty -Name profile -Value ([pscustomobject]@{}) }
  $Manifest.dsh.profile | Add-Member -MemberType NoteProperty -Name bundles -Value @($Bundles) -Force
  return $Manifest
}

function Get-DependencyNameBySpec($Manifest, [string]$Spec) {
  # The package name pnpm installed for one spec: the profile dependency whose
  # recorded value is that spec. The name is not derivable from the spec, because
  # a repository name and a package name can differ.
  if (-not (Test-HasProperty $Manifest 'dependencies')) { return $null }
  foreach ($property in $Manifest.dependencies.PSObject.Properties) {
    if ([string]$property.Value -eq $Spec) { return $property.Name }
  }
  return $null
}

function Get-RegistryBundlePin($Manifest, [string]$Name) {
  if (-not (Test-HasProperty $Manifest 'dependencies')) { return $null }
  if (-not (Test-HasProperty $Manifest.dependencies $Name)) { return $null }
  return [string]$Manifest.dependencies.$Name
}

function Test-RegistryBundlePinCurrent([string]$Name, [string]$Recorded, [string]$Version) {
  # Real profiles record the resolved version; fixtures may record the full spec.
  return $Recorded -eq $Version -or $Recorded -eq "$Name@$Version"
}

function Get-HarnessProcesses {
  $found = @()
  foreach ($process in @(Get-Process -ErrorAction SilentlyContinue)) {
    $path = $null
    try { $path = $process.Path } catch { $path = $null }
    if ($process.ProcessName -eq 'DeepSeek Harness' -or ($path -and $path -like '*DeepSeek Harness*')) {
      $found += $process
    }
  }
  return $found
}

function Get-DshCli {
  if ($DshCli) {
    if (-not (Test-Path -LiteralPath $DshCli) -and -not (Get-Command $DshCli -ErrorAction SilentlyContinue)) {
      throw "The -DshCli value '$DshCli' is not a command or file."
    }
    return $DshCli
  }
  $onPath = Get-Command dsh -ErrorAction SilentlyContinue
  if ($onPath) { return $onPath.Source }
  $desktop = Join-Path $env:LOCALAPPDATA 'Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd'
  if (Test-Path -LiteralPath $desktop) { return $desktop }
  throw "Cannot find the DeepSeek Harness CLI. Install DeepSeek Harness Desktop or pass -DshCli <path to dsh>."
}

function Invoke-DshPlugin([string[]]$Arguments, [int]$TimeoutSeconds = 0) {
  # A .cmd shim re-parses its command line: an unquoted spec containing "&"
  # (git+...#<commit>&path:/packages/setup) would be split by cmd.exe.
  $cli = Get-Command $DshCli -ErrorAction SilentlyContinue
  $cliPath = if ($cli) { $cli.Source } else { $DshCli }
  if ($TimeoutSeconds -le 0) {
    if ($cliPath -match '\.(cmd|bat)$') {
      $Arguments = @($Arguments | ForEach-Object {
        $value = [string]$_
        if ($value -match '[&^]') { '"' + $value + '"' } else { $value }
      })
    }
    # Stream the manager's own output: a slow or stalled package operation must
    # show where it is, not disappear into a buffer until the call returns.
    $output = & $cliPath plugin --profile $Profile @Arguments 2>&1 | Tee-Object -Variable output
    $code = $LASTEXITCODE
    if ($code -ne 0) { throw "dsh plugin --profile $Profile $($Arguments -join ' ') failed with exit code $code" }
    return
  }

  # Optional third-party bundles are fetched from remote Git hosts. Bound that
  # wait so a slow or unreachable host falls back to the documented warning
  # instead of holding the whole installation open forever.
  $stdout = Join-Path ([System.IO.Path]::GetTempPath()) ("dsh-plugin-" + [guid]::NewGuid().ToString('N') + '.out')
  $stderr = "$stdout.err"
  try {
    $parts = @('plugin', '--profile', $Profile) + @($Arguments | ForEach-Object { [string]$_ })
    if ($cliPath -match '\.ps1$') {
      $hostName = if (Test-Path -LiteralPath (Join-Path $PSHOME 'pwsh.exe')) { 'pwsh.exe' } else { 'powershell.exe' }
      $fileName = Join-Path $PSHOME $hostName
      $parts = @('-NoProfile', '-File', $cliPath) + $parts
      $argString = @($parts | ForEach-Object {
        if ($_ -match '[\s"]') { '"' + ($_ -replace '"', '\"') + '"' } else { $_ }
      }) -join ' '
    } elseif ($cliPath -match '\.(cmd|bat)$') {
      $quoted = @($parts | ForEach-Object {
        if ($_ -match '[\s&^]') { '"' + ($_ -replace '"', '\"') + '"' } else { $_ }
      }) -join ' '
      $fileName = $env:ComSpec
      $argString = '/d /s /c ""' + $cliPath + '" ' + $quoted + '"'
    } else {
      $fileName = $cliPath
      $argString = @($parts | ForEach-Object {
        if ($_ -match '[\s"]') { '"' + ($_ -replace '"', '\"') + '"' } else { $_ }
      }) -join ' '
    }
    $process = Start-Process -FilePath $fileName -ArgumentList $argString -PassThru -RedirectStandardOutput $stdout -RedirectStandardError $stderr -WindowStyle Hidden
    if (-not $process.WaitForExit([Math]::Max(1, $TimeoutSeconds) * 1000)) {
      $null = & taskkill /PID $process.Id /T /F 2>&1
      foreach ($capture in @($stdout, $stderr)) {
        if (Test-Path -LiteralPath $capture) {
          Get-Content -LiteralPath $capture -Tail 20 -ErrorAction SilentlyContinue | ForEach-Object { Write-Host $_ }
        }
      }
      throw "dsh plugin --profile $Profile $($Arguments -join ' ') timed out after $TimeoutSeconds seconds"
    }
    $process.WaitForExit()
    foreach ($capture in @($stdout, $stderr)) {
      if (Test-Path -LiteralPath $capture) {
        Get-Content -LiteralPath $capture -ErrorAction SilentlyContinue | ForEach-Object { Write-Host $_ }
      }
    }
    if ($process.ExitCode -ne 0) { throw "dsh plugin --profile $Profile $($Arguments -join ' ') failed with exit code $($process.ExitCode)" }
  } finally {
    Remove-Item -LiteralPath $stdout, $stderr -Force -ErrorAction SilentlyContinue
  }
}

function Test-ShippedBundleAvailable([string]$Name, [string]$Version) {
  # The profile resolves a shipped bundle from the installed DSH runtime, not
  # from the registry, so a DSH release inside the supported range can drop one.
  # Ask the registry for the bundle at the CLI's own version: only a package that
  # version publishes can be selected (a 404 means the release no longer ships it).
  $spec = "$Name@$Version"
  $probe = Invoke-NativeCapture 'npm' @('view', $spec, 'version')
  if ($probe.ExitCode -eq 0) { return $true }
  if ($probe.Output -match 'E404|404 Not Found') { return $false }
  throw "could not check the shipped bundle ${spec}: $($probe.Output.Trim())"
}

function Get-LatestReleaseTag {
  # The index is the preferred pin, but the release tags are the fallback when
  # Pages has no published index yet.
  $output = @(& git ls-remote --tags --refs $Repository 2>$null)
  if ($LASTEXITCODE -ne 0) { throw "git ls-remote $Repository failed with exit code $LASTEXITCODE" }
  $versions = @(
    foreach ($line in $output) {
      if ([string]$line -match 'refs/tags/v(\d+\.\d+\.\d+)$') { [version]$Matches[1] }
    }
  )
  if ($versions.Count -eq 0) { return $null }
  return (($versions | Sort-Object -Descending) | Select-Object -First 1).ToString()
}

function Get-InstallerRerunCommand {
  if ($PSScriptRoot) {
    return "& '$PSScriptRoot\install.ps1' -Profile '$Profile'"
  }
  return 'irm https://raw.githubusercontent.com/sergey-akhalkov/dsh-studio/main/install.ps1 | iex'
}

# A 1.x profile is a different package identity: the installer refuses it and
# leaves the migration to the documented owner procedure.
function Get-LegacySetupBundles($Manifest) {
  $names = @()
  # A legacy copy hides in any dependency field, not only `dependencies`:
  # optional and development dependencies still make it a 1.x identity.
  foreach ($field in @('dependencies', 'optionalDependencies', 'devDependencies')) {
    if (-not (Test-HasProperty $Manifest $field)) { continue }
    foreach ($property in $Manifest.$field.PSObject.Properties) {
      if ($property.Name -eq '@dsh-setup/setup' -or $property.Name -like '@dsh-setup/plugin-*') {
        $names += [string]$property.Name
      }
    }
  }
  foreach ($name in @(Get-ProfileBundles $Manifest)) {
    if ([string]$name -eq '@dsh-setup/setup' -or [string]$name -like '@dsh-setup/plugin-*') {
      $names += [string]$name
    }
  }
  $names | Sort-Object -Unique
}

function Assert-SetupVersionFloor([string]$Version, [string]$SourceLabel) {
  if ((Compare-DshVersion $Version $SetupVersionFloor) -lt 0) {
    throw "Refusing the setup $SourceLabel version '$Version': the first $SetupPackage release is $SetupVersionFloor; use $SetupVersionFloor or newer."
  }
}

# The one check every resolved source passes before the profile is touched: the
# manifest is the current package at the version the run resolved.
function Assert-SetupManifest($Manifest, [string]$SourceLabel, [string]$ExpectedVersion) {
  if (-not (Test-HasProperty $Manifest 'name')) {
    throw "Refusing the setup source '$SourceLabel': its package manifest has no package name; expected '$SetupPackage'."
  }
  if ([string]$Manifest.name -cne $SetupPackage) {
    throw "Refusing the setup source '$SourceLabel': its package manifest declares '$([string]$Manifest.name)' instead of '$SetupPackage'."
  }
  if (-not (Test-HasProperty $Manifest 'version') -or -not [string]$Manifest.version) {
    throw "Refusing the setup source '$SourceLabel': its package manifest has no version."
  }
  $version = [string]$Manifest.version
  $null = ConvertTo-DshVersion $version
  Assert-SetupVersionFloor $version $SourceLabel
  if ($ExpectedVersion -and $version -cne $ExpectedVersion) {
    throw "Refusing the setup source '$SourceLabel': its package manifest declares version '$version', but $ExpectedVersion was resolved."
  }
  return $version
}

function New-SetupStagingDirectory {
  $directory = Join-Path ([System.IO.Path]::GetTempPath()) ("dsh-studio-verify-" + [guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Force -Path $directory | Out-Null
  return $directory
}

function Get-SetupBytesDigest([byte[]]$Bytes) {
  $sha = [System.Security.Cryptography.SHA256]::Create()
  try {
    $digest = $sha.ComputeHash($Bytes)
    return ([System.BitConverter]::ToString($digest) -replace '-', '').ToLowerInvariant()
  } finally {
    $sha.Dispose()
  }
}

# Read a packed source's manifest from its exact bytes, in a staging location
# outside the target profile.
function Read-SetupArchive([byte[]]$Bytes, [string]$SourceLabel, [string]$ExpectedVersion) {
  $staging = New-SetupStagingDirectory
  try {
    $archive = Join-Path $staging 'setup.tgz'
    [System.IO.File]::WriteAllBytes($archive, $Bytes)
    $extracted = Join-Path $staging 'extracted'
    New-Item -ItemType Directory -Force -Path $extracted | Out-Null
    $output = @(& tar -xzf $archive -C $extracted 2>&1)
    if ($LASTEXITCODE -ne 0) {
      throw "Refusing the setup archive '$SourceLabel': it cannot be extracted: $($output -join ' ')"
    }
    $manifestPath = Join-Path $extracted 'package/package.json'
    if (-not (Test-Path -LiteralPath $manifestPath)) {
      throw "Refusing the setup archive '$SourceLabel': it has no package/package.json."
    }
    $manifest = Read-JsonFile $manifestPath
    return (Assert-SetupManifest $manifest $SourceLabel $ExpectedVersion)
  } finally {
    Remove-Item -LiteralPath $staging -Recurse -Force -ErrorAction SilentlyContinue
  }
}

function Get-SetupArchiveBytes([string]$Location, [string]$SourceLabel) {
  if ($Location -match '^https?://') {
    $staging = New-SetupStagingDirectory
    try {
      $download = Join-Path $staging 'download.tgz'
      try {
        Invoke-WebRequest -Uri $Location -OutFile $download -UseBasicParsing -TimeoutSec 120 | Out-Null
      } catch {
        throw "Refusing the setup archive '$SourceLabel': cannot download ${Location}: $($_.Exception.Message)"
      }
      return , [System.IO.File]::ReadAllBytes($download)
    } finally {
      Remove-Item -LiteralPath $staging -Recurse -Force -ErrorAction SilentlyContinue
    }
  }
  if (-not (Test-Path -LiteralPath $Location -PathType Leaf)) {
    throw "Refusing the setup archive '$SourceLabel': $Location does not exist."
  }
  return , [System.IO.File]::ReadAllBytes((Resolve-Path -LiteralPath $Location).Path)
}

# An HTTP source is classified by its response, not its URL suffix: a bare URL
# can serve an extensionless tarball or be a Git repository. A non-gzip response
# (or a failed probe, such as a private Git URL) falls through to the Git path.
function Get-PackedSetupBytes([string]$Location) {
  try {
    $bytes = Get-SetupArchiveBytes $Location "archive '$Location'"
  } catch {
    return $null
  }
  # .tgz and .tar.gz are both gzip streams.
  if ($bytes.Length -ge 2 -and $bytes[0] -eq 0x1f -and $bytes[1] -eq 0x8b) { return , $bytes }
  return $null
}

# Retain one immutable file per content digest; two builds of one version each
# keep their own file so every saved lockfile stays resolvable.
function Save-SetupArchive([byte[]]$Bytes, [string]$Version, [string]$Digest, [string]$ProfileDirectory) {
  $directory = Join-Path $ProfileDirectory $SetupArchivesDirectory
  $fileName = "setup-$Version-$Digest.tgz"
  $file = Join-Path $directory $fileName
  if (Test-Path -LiteralPath $file) {
    $retainedDigest = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($retainedDigest -ne $Digest) {
      throw "Refusing the retained setup archive '$file': its content no longer matches its digest. Remove it and rerun."
    }
    return $fileName
  }
  New-Item -ItemType Directory -Force -Path $directory | Out-Null
  [System.IO.File]::WriteAllBytes($file, $Bytes)
  return $fileName
}

function Resolve-PackedSetupArchive(
  [string]$Location,
  [string]$SourceLabel,
  [string]$ExpectedVersion,
  [string]$ProfileDirectory,
  [bool]$Retain,
  [byte[]]$Bytes = $null
) {
  if ($null -ne $Bytes) {
    $bytes = $Bytes
  } else {
    $bytes = Get-SetupArchiveBytes $Location $SourceLabel
  }
  $digest = Get-SetupBytesDigest $bytes
  $version = Read-SetupArchive $bytes $SourceLabel $ExpectedVersion
  $fileName = "setup-$version-$digest.tgz"
  # A retained archive is an input on reruns, so its digest is checked in both
  # modes; only creating the directory and writing bytes is normal-run work.
  $retainedFile = Join-Path (Join-Path $ProfileDirectory $SetupArchivesDirectory) $fileName
  if (Test-Path -LiteralPath $retainedFile) {
    $retainedDigest = (Get-FileHash -LiteralPath $retainedFile -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($retainedDigest -ne $digest) {
      throw "Refusing the retained setup archive '$retainedFile': its content no longer matches its digest. Remove it and rerun."
    }
  }
  if ($Retain) {
    $fileName = Save-SetupArchive $bytes $version $digest $ProfileDirectory
  }
  return @{
    Spec = "file:$SetupArchivesDirectory/$fileName"
    Version = $version
  }
}

# Resolve a Git source at its exact commit, stage it outside the profile, and
# read the manifest from the staged checkout.
function Resolve-GitSetupSource([string]$ReferenceSpec, [string]$SourceLabel, [string]$ExpectedVersion, [string]$ProfileDirectory, [bool]$Retain) {
  $text = $ReferenceSpec
  if ($text.StartsWith('git+')) { $text = $text.Substring(4) }
  $hashIndex = $text.IndexOf('#')
  $base = $text
  $fragment = ''
  if ($hashIndex -ge 0) {
    $base = $text.Substring(0, $hashIndex)
    $fragment = $text.Substring($hashIndex + 1)
  }
  $reference = 'HEAD'
  $path = ''
  if ($fragment) {
    $referenceSet = $false
    foreach ($part in @($fragment -split '&')) {
      if (-not $part) { continue }
      $pathMatch = [regex]::Match([string]$part, '^path:(.+)$')
      if ($pathMatch.Success) {
        $path = $pathMatch.Groups[1].Value.TrimStart('/')
      } elseif (-not $referenceSet) {
        $reference = [string]$part
        $referenceSet = $true
      }
    }
  }
  $url = $base
  $shorthand = $false
  if ($url -match '^github:') { $url = 'https://github.com/' + $url.Substring(7); $shorthand = $true }
  elseif ($url -match '^gitlab:') { $url = 'https://gitlab.com/' + $url.Substring(7); $shorthand = $true }
  elseif ($url -match '^bitbucket:') { $url = 'https://bitbucket.org/' + $url.Substring(10); $shorthand = $true }
  elseif ($url -match '^git@([^:]+):(.+)$') { $url = "ssh://git@$($Matches[1])/$($Matches[2])" }
  if ($shorthand -and -not $url.EndsWith('.git')) { $url = "$url.git" }

  $staging = New-SetupStagingDirectory
  try {
    $clone = Join-Path $staging 'repository'
    # Resolve and materialize only the setup directory. A full clone fetches
    # every branch and tag and can take many minutes over a remote link. Local
    # repositories are fast and reject the filter with a warning that Windows
    # PowerShell turns into an error, so only fetch remote URLs this way.
    $partial = $url -match '^(https?|ssh)://'
    $commit = $null
    if ($partial) {
      $output = @(& git init --quiet $clone 2>&1)
      if ($LASTEXITCODE -ne 0) { throw "Refusing the setup Git source '$SourceLabel': cannot initialize a staging repository: $($output -join ' ')" }
      $output = @(& git -C $clone remote add origin $url 2>&1)
      if ($LASTEXITCODE -ne 0) { throw "Refusing the setup Git source '$SourceLabel': cannot use $($url): $($output -join ' ')" }
      $output = @(& git -C $clone fetch --quiet --filter=blob:none --depth 1 origin $reference 2>&1)
      if ($LASTEXITCODE -eq 0) {
        $resolved = @(& git -C $clone rev-parse --verify --quiet 'FETCH_HEAD^{commit}' 2>&1)
        if ($LASTEXITCODE -eq 0) {
          foreach ($line in $resolved) {
            $value = ([string]$line).Trim()
            if ($value -match '^[0-9a-f]{40}$') { $commit = $value }
          }
        }
      }
    }
    if (-not $commit) {
      # Older Git servers may not support filtered fetches; keep their fallback.
      $partial = $false
      if (Test-Path -LiteralPath $clone) { Remove-Item -LiteralPath $clone -Recurse -Force -ErrorAction SilentlyContinue }
      $output = @(& git clone --quiet --no-checkout $url $clone 2>&1)
      if ($LASTEXITCODE -ne 0) { throw "Refusing the setup Git source '$SourceLabel': cannot fetch $($url): $($output -join ' ')" }
      $resolved = @(& git -C $clone rev-parse --verify --quiet "$reference^{commit}" 2>&1)
      if ($LASTEXITCODE -ne 0) {
        $resolved = @(& git -C $clone rev-parse --verify "origin/$reference^{commit}" 2>&1)
      }
      if ($LASTEXITCODE -ne 0) { throw "Refusing the setup Git source '$SourceLabel': cannot resolve '$reference': $($resolved -join ' ')" }
      foreach ($line in $resolved) {
        $value = ([string]$line).Trim()
        if ($value -match '^[0-9a-f]{40}$') { $commit = $value }
      }
      if ($commit) {
        $output = @(& git -C $clone checkout --quiet $commit 2>&1)
        if ($LASTEXITCODE -ne 0) { throw "Refusing the setup Git source '$SourceLabel': cannot check out $($commit): $($output -join ' ')" }
      }
    }
    if (-not $commit) { throw "Refusing the setup Git source '$SourceLabel': '$reference' resolved no commit SHA." }
    $candidates = @()
    if ($path) { $candidates += $path } else { $candidates += ''; $candidates += 'packages/setup' }
    $selectedPath = $null
    $manifestText = $null
    foreach ($candidate in $candidates) {
      $manifestRelative = if ($candidate) { "$candidate/package.json" } else { 'package.json' }
      if ($partial) {
        $output = @(& git -C $clone show ("{0}:{1}" -f $commit, $manifestRelative) 2>&1)
        if ($LASTEXITCODE -eq 0) { $manifestText = ($output -join "`n"); $selectedPath = $candidate; break }
      } else {
        $candidateDirectory = if ($candidate) { Join-Path $clone $candidate } else { $clone }
        if (Test-Path -LiteralPath (Join-Path $candidateDirectory 'package.json')) { $selectedPath = $candidate; break }
      }
    }
    if ($null -eq $selectedPath -and $partial) {
      # Some dumb HTTP servers accept the filtered request but cannot serve
      # the missing blobs lazily. Retry those with a full clone.
      $partial = $false
      if (Test-Path -LiteralPath $clone) { Remove-Item -LiteralPath $clone -Recurse -Force -ErrorAction SilentlyContinue }
      $output = @(& git clone --quiet --no-checkout $url $clone 2>&1)
      if ($LASTEXITCODE -ne 0) { throw "Refusing the setup Git source '$SourceLabel': cannot fetch $($url): $($output -join ' ')" }
      $resolved = @(& git -C $clone rev-parse --verify --quiet "$reference^{commit}" 2>&1)
      if ($LASTEXITCODE -ne 0) { $resolved = @(& git -C $clone rev-parse --verify "origin/$reference^{commit}" 2>&1) }
      if ($LASTEXITCODE -ne 0) { throw "Refusing the setup Git source '$SourceLabel': cannot resolve '$reference': $($resolved -join ' ')" }
      $commit = $null
      foreach ($line in $resolved) {
        $value = ([string]$line).Trim()
        if ($value -match '^[0-9a-f]{40}$') { $commit = $value }
      }
      if (-not $commit) { throw "Refusing the setup Git source '$SourceLabel': '$reference' resolved no commit SHA." }
      $output = @(& git -C $clone checkout --quiet $commit 2>&1)
      if ($LASTEXITCODE -ne 0) { throw "Refusing the setup Git source '$SourceLabel': cannot check out $($commit): $($output -join ' ')" }
      foreach ($candidate in $candidates) {
        $candidateDirectory = if ($candidate) { Join-Path $clone $candidate } else { $clone }
        if (Test-Path -LiteralPath (Join-Path $candidateDirectory 'package.json')) { $selectedPath = $candidate; break }
      }
    }
    if ($null -eq $selectedPath) { throw "Refusing the setup Git source '$SourceLabel': no package.json at '$path'." }
    $path = $selectedPath
    if ($partial -and $path) {
      $output = @(& git -C $clone sparse-checkout init --cone 2>&1)
      if ($LASTEXITCODE -eq 0) { $output = @(& git -C $clone sparse-checkout set $path 2>&1) }
      if ($LASTEXITCODE -eq 0) { $output = @(& git -C $clone checkout --quiet $commit 2>&1) }
      if ($LASTEXITCODE -ne 0) { throw "Refusing the setup Git source '$SourceLabel': cannot check out '$path' at $($commit): $($output -join ' ')" }
    } elseif ($partial) {
      $output = @(& git -C $clone checkout --quiet $commit 2>&1)
      if ($LASTEXITCODE -ne 0) { throw "Refusing the setup Git source '$SourceLabel': cannot check out $($commit): $($output -join ' ')" }
    } else {
      $output = @(& git -C $clone checkout --quiet $commit 2>&1)
      if ($LASTEXITCODE -ne 0) { throw "Refusing the setup Git source '$SourceLabel': cannot check out $($commit): $($output -join ' ')" }
    }
    $setupDirectory = if ($path) { Join-Path $clone $path } else { $clone }
    if ($null -ne $manifestText) {
      $manifestFile = Join-Path $staging 'setup-package.json'
      [System.IO.File]::WriteAllText($manifestFile, $manifestText)
      $manifest = Read-JsonFile $manifestFile
    } else {
      $manifest = Read-JsonFile (Join-Path $setupDirectory 'package.json')
    }
    $null = Assert-SetupManifest $manifest $SourceLabel $ExpectedVersion
    # Hand the CLI a local packed archive instead of asking pnpm to fetch the
    # whole repository again; the vendored plugin files travel in this archive.
    $packRoot = Join-Path $staging 'pack'
    New-Item -ItemType Directory -Force -Path $packRoot | Out-Null
    $packageDirectory = Join-Path $packRoot 'package'
    if ($path) {
      Move-Item -LiteralPath $setupDirectory -Destination $packageDirectory -Force
    } else {
      Copy-Item -LiteralPath $setupDirectory -Destination $packageDirectory -Recurse -Force
    }
    $archive = Join-Path $staging 'setup.tgz'
    $output = @(& tar -czf $archive -C $packRoot package 2>&1)
    if ($LASTEXITCODE -ne 0) { throw "Refusing the setup Git source '$SourceLabel': its package could not be packed: $($output -join ' ')" }
    $bytes = [System.IO.File]::ReadAllBytes($archive)
    return (Resolve-PackedSetupArchive -Location $archive -SourceLabel $SourceLabel -ExpectedVersion $ExpectedVersion -ProfileDirectory $ProfileDirectory -Retain $Retain -Bytes $bytes)
  } finally {
    Remove-Item -LiteralPath $staging -Recurse -Force -ErrorAction SilentlyContinue
  }
}

function Resolve-RegistrySetupSpec(
  [string]$Spec,
  [string]$ProfileDirectory,
  [bool]$Retain
) {
  $match = [regex]::Match($Spec, '^(?<name>(?:@[^/@\s]+/)?[^@/\s]+)(?:@(?<version>[^\s]+))?$')
  if (-not $match.Success) {
    throw "Refusing the -SetupSpec value '$Spec': pass a directory, a Git spec, a packed .tgz archive or URL, or a registry name@version."
  }
  $name = [string]$match.Groups['name'].Value
  if ($name -cne $SetupPackage) {
    throw "Refusing the setup registry spec '$Spec': expected '$SetupPackage'."
  }
  $version = ''
  if ($match.Groups['version'].Success) { $version = [string]$match.Groups['version'].Value }
  $requestedVersion = $SetupVersion
  $registry = [string]$env:npm_config_registry
  if (-not $registry) { $registry = 'https://registry.npmjs.org' }
  $metadataUrl = "$($registry.TrimEnd('/'))/$([uri]::EscapeDataString($name))"
  try {
    $metadata = Invoke-RestMethod -Uri $metadataUrl -Headers @{ Accept = 'application/json' } -TimeoutSec 30
  } catch {
    throw "Refusing the setup registry spec '$Spec': cannot read ${metadataUrl}: $($_.Exception.Message)"
  }
  # A supplied tag is a name, not a published version: resolve it through
  # dist-tags before comparing an explicit version pin or looking up the tarball.
  if ($version) {
    if (Test-HasProperty $metadata 'dist-tags') {
      foreach ($tag in $metadata.'dist-tags'.PSObject.Properties) {
        if ($tag.Name -ceq $version) { $version = [string]$tag.Value; break }
      }
    }
  } elseif (Test-HasProperty $metadata 'dist-tags') {
    $version = [string]$metadata.'dist-tags'.latest
  }
  if (-not $version) {
    throw "Refusing the setup registry spec '$Spec': the registry has no latest version; pass name@version."
  }
  if ($requestedVersion -and $version -cne $requestedVersion) {
    throw "Refusing the setup registry spec '$Spec': it resolves $name@$version, but -SetupVersion $requestedVersion was requested. Pin the same version or drop -SetupVersion."
  }
  $entry = $null
  if (Test-HasProperty $metadata 'versions') {
    foreach ($candidate in @($metadata.versions.PSObject.Properties)) {
      if ($candidate.Name -ceq $version) {
        $entry = $candidate.Value
        break
      }
    }
  }
  if ($null -eq $entry) {
    throw "Refusing the setup registry spec '$Spec': $name@$version is not published."
  }
  if (
    -not (Test-HasProperty $entry 'dist') -or
    -not (Test-HasProperty $entry.dist 'tarball') -or
    -not [string]$entry.dist.tarball
  ) {
    throw "Refusing the setup registry spec '$Spec': $name@$version has no tarball URL."
  }
  return (Resolve-PackedSetupArchive ([string]$entry.dist.tarball) "registry $name@$version" $version $ProfileDirectory $Retain)
}

function Resolve-ExplicitSetupSpec([string]$Spec, [string]$ProfileDirectory, [bool]$Retain) {
  if (Test-Path -LiteralPath $Spec -PathType Container) {
    $directory = (Resolve-Path -LiteralPath $Spec).Path
    $manifestPath = Join-Path $directory 'package.json'
    if (-not (Test-Path -LiteralPath $manifestPath)) {
      throw "Refusing the setup directory '$Spec': it has no package.json."
    }
    $version = Assert-SetupManifest (Read-JsonFile $manifestPath) "directory '$Spec'" $SetupVersion
    return @{ Spec = $directory; Version = $version }
  }
  if (Test-Path -LiteralPath $Spec -PathType Leaf) {
    if ($Spec -match '\.(tgz|tar\.gz)$') {
      return (Resolve-PackedSetupArchive (Resolve-Path -LiteralPath $Spec).Path "archive '$Spec'" $SetupVersion $ProfileDirectory $Retain)
    }
    throw "Refusing the -SetupSpec file '$Spec': it is not a supported packed archive (.tgz or .tar.gz)."
  }
  if ($Spec -match '\.(tgz|tar\.gz)(\?|$)') {
    return (Resolve-PackedSetupArchive $Spec "archive '$Spec'" $SetupVersion $ProfileDirectory $Retain)
  }
  if ($Spec -match '^https?://') {
    $downloaded = Get-PackedSetupBytes $Spec
    if ($null -ne $downloaded) {
      return (Resolve-PackedSetupArchive $Spec "archive '$Spec'" $SetupVersion $ProfileDirectory $Retain $downloaded)
    }
  }
  if ($Spec -match '^(git\+|github:|gitlab:|bitbucket:|git@|ssh://|file://)') {
    return (Resolve-GitSetupSource $Spec "explicit spec '$Spec'" $SetupVersion $ProfileDirectory $Retain)
  }
  if ($Spec -match '^https?://') {
    return (Resolve-GitSetupSource $Spec "explicit spec '$Spec'" $SetupVersion $ProfileDirectory $Retain)
  }
  return (Resolve-RegistrySetupSpec $Spec $ProfileDirectory $Retain)
}

function Resolve-SetupSource([string]$ProfileDirectory, [bool]$Retain) {
  if ($SetupVersion) { Assert-SetupVersionFloor $SetupVersion '-SetupVersion' }
  if ($SetupSpec) { return (Resolve-ExplicitSetupSpec $SetupSpec $ProfileDirectory $Retain) }

  # A pipeline run has no script path; the caller's working directory must not
  # silently become the installation source.
  if ($PSScriptRoot) {
    $localSetup = Join-Path $PSScriptRoot 'packages/setup'
    $localManifestPath = Join-Path $localSetup 'package.json'
    if (Test-Path -LiteralPath $localManifestPath) {
      $localVersion = Assert-SetupManifest (Read-JsonFile $localManifestPath) 'local checkout' ''
      $localPrerelease = @((ConvertTo-DshVersion $localVersion).prerelease).Count -gt 0
      if (-not $localPrerelease -and -not $SetupVersion) {
        Write-Ok "using the setup bundle from this checkout: $localSetup"
        return @{ Spec = (Resolve-Path -LiteralPath $localSetup).Path; Version = $localVersion }
      }
      if ($localPrerelease -and $SetupVersion -and ([string]$SetupVersion -ceq [string]$localVersion)) {
        Write-Ok "using the setup bundle from this checkout: $localSetup"
        return @{ Spec = (Resolve-Path -LiteralPath $localSetup).Path; Version = $localVersion }
      }
      if ($localPrerelease -and -not $SetupVersion) {
        throw "Refusing to install prerelease setup version '$localVersion' from a local checkout without explicit selection; pass -SetupVersion $localVersion or -SetupSpec '$localSetup'."
      }
    }
  }

  Write-Step "Looking up the setup release"
  $index = $null
  try {
    $index = Invoke-RestMethod -Uri $IndexUrl -Headers @{ Accept = 'application/json' } -TimeoutSec 30
  } catch {
    Write-Warn "cannot read ${IndexUrl}: $($_.Exception.Message)"
  }

  if ($null -ne $index) {
    $entry = @($index.plugins) | Where-Object { $_.name -ceq $SetupPackage } | Select-Object -First 1
    if ($null -ne $entry) {
      $versions = @($entry.versions)
      if ($SetupVersion) {
        $versions = @($versions | Where-Object { $_.version -ceq $SetupVersion })
      } else {
        $versions = @($versions | Where-Object {
          try {
            @((ConvertTo-DshVersion ([string]$_.version)).prerelease).Count -eq 0
          } catch {
            $false
          }
        })
      }
      $selected = $null
      foreach ($candidate in $versions) {
        if ($null -eq $selected) { $selected = $candidate; continue }
        $candidateProperty = $candidate.PSObject.Properties['publishTimestamp']
        $selectedProperty = $selected.PSObject.Properties['publishTimestamp']
        $candidateHasStamp = $null -ne $candidateProperty -and $null -ne $candidateProperty.Value
        $selectedHasStamp = $null -ne $selectedProperty -and $null -ne $selectedProperty.Value
        if (-not $candidateHasStamp -and -not $selectedHasStamp) { continue }
        if ($candidateHasStamp -and -not $selectedHasStamp) { $selected = $candidate; continue }
        if (-not $candidateHasStamp -and $selectedHasStamp) { continue }
        $candidateStamp = [long]$candidateProperty.Value
        $selectedStamp = [long]$selectedProperty.Value
        if (
          $candidateStamp -gt $selectedStamp -or
          ($candidateStamp -eq $selectedStamp -and
            (Compare-DshVersion ([string]$candidate.version) ([string]$selected.version)) -gt 0)
        ) {
          $selected = $candidate
        }
      }
      if ($null -ne $selected) {
        $selectedVersion = [string]$selected.version
        Assert-SetupVersionFloor $selectedVersion "index entry '$SetupPackage'"
        $source = $selected.source
        if ($null -eq $source) {
          throw "The setup entry for $selectedVersion has no source; pass -SetupSpec."
        }
        if ($source.type -ne 'git') { throw "The setup entry is not a git source; pass -SetupSpec." }
        $commit = [string]$source.commit
        if ($commit -notmatch '^[0-9a-f]{40}$') { throw "The setup entry commit is not a 40-hex-digit SHA." }
        $url = [string]$source.url
        if (-not $url) { throw "The setup entry has no repository URL; pass -SetupSpec." }
        $subdirectory = [string]$source.path
        if (-not $subdirectory) { $subdirectory = 'packages/setup' }
        $spec = "git+$url#$commit&path:/$($subdirectory.TrimStart('/'))"
        $resolved = Resolve-GitSetupSource $spec "index entry '$SetupPackage' $selectedVersion" $selectedVersion $ProfileDirectory $Retain
        Write-Ok "index lists setup $selectedVersion at commit $($commit.Substring(0, 12))"
        return $resolved
      }
    }
  }

  if ($SetupVersion) {
    Write-Warn "falling back to the release tag v$SetupVersion instead of the index"
    return (Resolve-GitSetupSource "git+$Repository#v$SetupVersion&path:/packages/setup" "release tag v$SetupVersion" $SetupVersion $ProfileDirectory $Retain)
  }

  $latest = $null
  try {
    $latest = Get-LatestReleaseTag
  } catch {
    Write-Warn "cannot list the release tags: $($_.Exception.Message)"
  }
  if ($latest) {
    Assert-SetupVersionFloor ([string]$latest) "release tag v$latest"
    Write-Warn "using the latest release tag v$latest instead of the index"
    return (Resolve-GitSetupSource "git+$Repository#v$latest&path:/packages/setup" "release tag v$latest" ([string]$latest) $ProfileDirectory $Retain)
  }

  throw "Cannot resolve the setup release: $IndexUrl is unreachable and no release tag could be read from $Repository; pass -SetupVersion or -SetupSpec."
}

function Get-InstalledSetupManifest([string]$ProfileDirectory) {
  $manifest = Join-Path $ProfileDirectory 'node_modules/@dsh-studio/setup/package.json'
  if (Test-Path -LiteralPath $manifest) { return (Read-JsonFile $manifest) }
  return $null
}

function Test-PatchUnchanged([string]$Path, [string]$Hash) {
  $after = (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash
  return $after -eq $Hash
}

function Resolve-DesktopAppPath([string]$KnownPath) {
  if (
    $KnownPath -and
    (Test-Path -LiteralPath $KnownPath) -and
    ((Split-Path -Leaf $KnownPath) -ieq 'DeepSeek Harness.exe')
  ) {
    return $KnownPath
  }
  $startMenu = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\DeepSeek Harness.lnk'
  if (Test-Path -LiteralPath $startMenu) {
    try {
      $target = (New-Object -ComObject WScript.Shell).CreateShortcut($startMenu).TargetPath
      if ($target -and (Test-Path -LiteralPath $target)) { return $target }
    } catch {
      Write-Warn "cannot read the Start Menu shortcut: $($_.Exception.Message)"
    }
  }
  $fallback = Join-Path $env:LOCALAPPDATA 'Programs\DeepSeek Harness\DeepSeek Harness.exe'
  if (Test-Path -LiteralPath $fallback) { return $fallback }
  return $null
}

function New-AdminDesktopShortcut([string]$Executable) {
  $desktop = [Environment]::GetFolderPath('Desktop')
  $link = Join-Path $desktop 'DeepSeek Harness (Administrator).lnk'
  $shell = New-Object -ComObject WScript.Shell
  $shortcut = $shell.CreateShortcut($link)
  $shortcut.TargetPath = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
  $escapedExecutable = $Executable.Replace("'", "''")
  $shortcut.Arguments = '-NoProfile -WindowStyle Hidden -Command "Start-Process -FilePath ''{0}'' -Verb RunAs"' -f $escapedExecutable
  $shortcut.WorkingDirectory = Split-Path -Parent $Executable
  $shortcut.IconLocation = "$Executable,0"
  $shortcut.Save()
  return $link
}

function Invoke-NativeCapture([string]$FilePath, [string[]]$Arguments) {
  $previous = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    $output = & $FilePath @Arguments 2>&1 | Out-String
    $exitCode = $LASTEXITCODE
  }
  finally {
    $ErrorActionPreference = $previous
  }
  return [pscustomobject]@{ Output = $output; ExitCode = $exitCode }
}

$DshHome = [System.IO.Path]::GetFullPath($DshHome)
$env:DSH_HOME = $DshHome

$stoppedApp = $false
$appPath = $null
$backupPath = $null
$patchBackupPath = $null
$cordisBackupPath = $null
$codexBackupPath = $null

try {
  Write-Step "Reading the DeepSeek Harness installation"

  # The CLI reads the harness home from DSH_HOME; the parameter is an explicit
  # override for installations and tests that keep profiles elsewhere.
  $DshHome = [System.IO.Path]::GetFullPath($DshHome)
  $env:DSH_HOME = $DshHome

  $DshCli = Get-DshCli
  $versionOutput = & $DshCli --version 2>&1 | Select-Object -Last 1
  $dshVersion = ([string]$versionOutput).Trim()
  if (-not $dshVersion) { throw "The DSH CLI did not report a version: $DshCli --version" }
  Write-Ok "CLI $DshCli"
  Write-Ok "DSH $dshVersion"
  if (-not (Test-DshEngineRange $dshVersion $DshEngineRange)) {
    throw "DSH $dshVersion is not supported by this installer (requires $DshEngineRange). Update DeepSeek Harness or use an older release's install.ps1."
  }

  $profileDirectory = Join-Path $DshHome (Join-Path 'profiles' $Profile)
  $profileManifestPath = Join-Path $profileDirectory 'package.json'
  if (-not (Test-Path -LiteralPath $profileManifestPath)) {
    if ($Profile -eq 'desktop') {
      throw "The desktop profile does not exist in $profileDirectory. Start DeepSeek Harness once, quit it, then run this installer."
    }
    throw "Profile '$Profile' does not exist in $profileDirectory. Create it first, then run this installer."
  }
  $manifest = Read-JsonFile $profileManifestPath
  # Legacy detection takes precedence whenever any 1.x bundle remains, even in a
  # mixed profile: the refusal is the one-time cross-scope migration, and it
  # installs or removes nothing.
  $legacyBundles = @(Get-LegacySetupBundles $manifest)
  if ($legacyBundles.Count -gt 0) {
    $names = $legacyBundles -join ', '
    # The Desktop CLI is not always on PATH: print the resolved path so the
    # removal command pastes and runs as-is.
    $removals = @($legacyBundles | ForEach-Object { "& '$DshCli' plugin --profile $Profile remove $_" }) -join '; '
    throw "Refusing the legacy dsh-setup profile ($names). This installer does not migrate the legacy identity and changed no file. Remove each legacy bundle first: $removals. Then rerun: $(Get-InstallerRerunCommand). Install either the full $SetupPackage or the matching @dsh-studio/plugin-* bundle, never both."
  }
  if ($Profile -eq 'desktop' -and -not $DryRun -and (Test-HarnessHosted)) {
    throw "Refusing to install into the 'desktop' profile from a shell run by DeepSeek Harness: closing the app would terminate this session. Run install.ps1 from an external PowerShell window, or run 'pnpm dogfood' to verify this checkout against a copy of the profile without touching the live profile."
  }
  $patchPath = Join-Path $profileDirectory 'cordis.patch.yml'
  $patchHash = if (Test-Path -LiteralPath $patchPath) { (Get-FileHash -LiteralPath $patchPath -Algorithm SHA256).Hash } else { $null }
  $expectedPatchHash = $patchHash
  $meshProvision = Resolve-TelegramMeshProvision -BundlePath $TelegramMeshBundle -RequestedNode $TelegramMeshNode

  # Resolve and verify the setup source outside the target profile before the
  # plan reports or any file changes; a dry run reports the same refusals.
  $resolvedSetup = Resolve-SetupSource -ProfileDirectory $profileDirectory -Retain:(-not $DryRun)
  $setupSpec = [string]$resolvedSetup.Spec
  $SetupVersion = [string]$resolvedSetup.Version
  $codexConfigPath = Get-CodexConfigPath
  $codexConfigText = if (Test-Path -LiteralPath $codexConfigPath) {
    [System.IO.File]::ReadAllText($codexConfigPath)
  } else {
    ''
  }
  $codexUpdate = Get-CodexReasoningEffortUpdate $codexConfigText
  Write-Step "Plan"
  Write-Host "    profile: $profileDirectory"
  Write-Host "    setup:   $setupSpec"
  Write-Host "    version: $SetupVersion"
  if ($null -ne $meshProvision) {
    Write-Host "    telegram mesh: install node '$($meshProvision.NodeId)' with $(@($meshProvision.Peers).Count) peer(s)"
  }
  $existingBundles = @(Get-ProfileBundles $manifest)
  foreach ($name in $ShippedBundles) {
    if ($existingBundles -contains $name) { Write-Host "    keep     $name" }
    else { Write-Host "    enable   $name" }
  }
  foreach ($name in $RegistryBundles) {
    $recorded = Get-RegistryBundlePin $manifest $name
    if ($existingBundles -contains $name -and (Test-RegistryBundlePinCurrent $name $recorded $dshVersion)) {
      Write-Host "    keep     $name"
    }
    elseif ($null -ne $recorded) {
      Write-Host "    update   $name $recorded -> $dshVersion"
    }
    else {
      Write-Host "    enable   $name"
    }
  }
  foreach ($spec in $GitBundles) {
    $gitName = Get-DependencyNameBySpec $manifest $spec
    if ($null -ne $gitName -and $existingBundles -contains $gitName) { Write-Host "    keep     $spec" }
    else { Write-Host "    enable   $spec" }
  }
  if ($NoDesktopShortcut) { Write-Host '    shortcut: skip' }
  else { Write-Host '    shortcut: create DeepSeek Harness (Administrator).lnk on the Desktop' }
  if ($codexUpdate.Keys.Count -gt 0) {
    Write-Host "    codex:   set $($codexUpdate.Keys -join ', ') = max in $codexConfigPath"
  } else {
    Write-Host "    codex:   keep reasoning effort in $codexConfigPath"
  }
  if ($DryRun) {
    Write-Step "Dry run: no changes were made"
    return
  }

  # Back up the profile's own files before anything is stopped or changed: the
  # run stays reviewable even if a later step fails, and the patch is the
  # user-owned file the installer must never modify.
  $timestamp = Get-Date -Format 'yyyyMMdd-HHmmss'
  $backupDirectory = Join-Path $DshHome '.dsh-studio-backups'
  New-Item -ItemType Directory -Force -Path $backupDirectory | Out-Null
  $backupPath = Join-Path $backupDirectory "package.json.$timestamp.$Profile.bak"
  Copy-Item -LiteralPath $profileManifestPath -Destination $backupPath -Force
  Write-Skip "backup: $backupPath"
  $cordisPath = Join-Path $profileDirectory 'cordis.yml'
  if (Test-Path -LiteralPath $patchPath) {
    $patchBackupPath = Join-Path $backupDirectory "cordis.patch.yml.$timestamp.$Profile.bak"
    Copy-Item -LiteralPath $patchPath -Destination $patchBackupPath -Force
    Write-Skip "backup: $patchBackupPath"
  }
  if (Test-Path -LiteralPath $cordisPath) {
    $cordisBackupPath = Join-Path $backupDirectory "cordis.yml.$timestamp.$Profile.bak"
    Copy-Item -LiteralPath $cordisPath -Destination $cordisBackupPath -Force
    Write-Skip "backup: $cordisBackupPath"
  }

  if ($Profile -eq 'desktop') {
    $processes = @(Get-HarnessProcesses)
    if ($processes.Count -gt 0) {
      if ($NoStopApp) {
        throw "DeepSeek Harness is running. Quit it and run the installer again, or omit -NoStopApp to let the installer close and restart it."
      }
      $appPath = $null
      foreach ($process in $processes) {
        try {
          if ($process.Path) { $appPath = $process.Path; break }
        } catch {
          $appPath = $null
        }
      }
      Write-Step "Closing DeepSeek Harness"
      foreach ($process in $processes) {
        try {
          if ($process.MainWindowHandle -ne 0 -and -not $process.CloseMainWindow()) {
            Write-Skip "window of process $($process.Id) did not accept a close request"
          }
        } catch {
          Write-Skip "cannot request a close of process $($process.Id)"
        }
      }
      $deadline = (Get-Date).AddSeconds(20)
      while (@(Get-HarnessProcesses).Count -gt 0 -and (Get-Date) -lt $deadline) {
        Start-Sleep -Milliseconds 500
      }
      $remaining = @(Get-HarnessProcesses)
      if ($remaining.Count -gt 0) {
        Write-Warn "closing the remaining $($remaining.Count) process(es) forcibly"
        foreach ($process in $remaining) { Stop-Process -Id $process.Id -Force -ErrorAction SilentlyContinue }
        Start-Sleep -Seconds 2
      }
      if (@(Get-HarnessProcesses).Count -gt 0) { throw "Could not close DeepSeek Harness. Quit it manually and run the installer again." }
      $stoppedApp = $true
      Write-Ok "DeepSeek Harness is closed"
    }
  }

  Write-Step "Enabling the bundles the setup expects"

  foreach ($name in $RegistryBundles) {
    $manifest = Read-JsonFile $profileManifestPath
    $selected = (@(Get-ProfileBundles $manifest)) -contains $name
    $recorded = Get-RegistryBundlePin $manifest $name
    if ($selected -and (Test-RegistryBundlePinCurrent $name $recorded $dshVersion)) {
      Write-Ok "already installed: $name@$dshVersion"
      continue
    }
    $wasRecorded = $null -ne $recorded
    try {
      Invoke-DshPlugin @('add', "$name@$dshVersion")
    } catch {
      Write-Warn "optional bundle $name could not be installed: $($_.Exception.Message)"
      continue
    }
    # The CLI can install the dependency without selecting its bundle. Read
    # the profile back and append the bundle so a fresh install really enables
    # it and a second run changes nothing.
    $manifest = Read-JsonFile $profileManifestPath
    $recorded = Get-RegistryBundlePin $manifest $name
    if (-not (Test-RegistryBundlePinCurrent $name $recorded $dshVersion)) {
      Write-Warn "optional bundle $name is not recorded at $dshVersion; selection skipped"
      continue
    }
    $bundles = @(Get-ProfileBundles $manifest)
    if ($bundles -notcontains $name) {
      $manifest = Set-ProfileBundles $manifest (@($bundles) + $name)
      Save-JsonFile $profileManifestPath $manifest
    }
    if ($wasRecorded) { Write-Ok "updated and enabled: $name@$dshVersion" }
    else { Write-Ok "installed and enabled: $name@$dshVersion" }
  }

  foreach ($spec in $GitBundles) {
    $manifest = Read-JsonFile $profileManifestPath
    $bundles = @(Get-ProfileBundles $manifest)
    $installedName = Get-DependencyNameBySpec $manifest $spec
    if ($null -ne $installedName -and $bundles -contains $installedName) {
      Write-Ok "already installed: $installedName"
      continue
    }
    try {
      Write-Host "    installing optional bundle $spec (waiting up to 120 seconds)"
      Invoke-DshPlugin @('add', $spec) 120
    } catch {
      # A third-party bundle that cannot be fetched must not fail the setup
      # install: the profile is complete without it and a rerun retries it.
      Write-Warn "optional bundle $spec could not be installed: $($_.Exception.Message)"
      continue
    }
    # The CLI can install the dependency without selecting its bundle, and the
    # package name is only known from what the profile recorded, so both are
    # read back here; the setup bundle is moved last later.
    $manifest = Read-JsonFile $profileManifestPath
    $installedName = Get-DependencyNameBySpec $manifest $spec
    if ($null -eq $installedName) {
      Write-Warn "optional bundle $spec was installed but the profile does not record that spec; selection skipped"
      continue
    }
    $bundles = @(Get-ProfileBundles $manifest)
    if ($bundles -notcontains $installedName) {
      $manifest = Set-ProfileBundles $manifest (@($bundles) + $installedName)
      Save-JsonFile $profileManifestPath $manifest
    }
    Write-Ok "installed and enabled: $installedName"
  }

  $manifest = Read-JsonFile $profileManifestPath
  $bundles = @(Get-ProfileBundles $manifest)
  $skippedShipped = @()
  $availableShipped = @()
  $added = @()
  $removed = @()
  foreach ($name in $ShippedBundles) {
    # The profile template can select a shipped bundle this DSH version no
    # longer ships. Probing each shipped bundle keeps the selection honest: a
    # dropped one is pruned (the CLI would ignore it anyway) and a missing
    # available one is appended, so a second installer run changes nothing.
    if (-not (Test-ShippedBundleAvailable $name $dshVersion)) {
      $skippedShipped += $name
      if ($bundles -contains $name) { $removed += $name }
      continue
    }
    $availableShipped += $name
    if ($bundles -notcontains $name) { $added += $name }
  }
  if ($removed.Count -gt 0) {
    $bundles = @($bundles | Where-Object { $removed -notcontains $_ })
  }
  foreach ($name in $added) { $bundles += $name }
  if ($added.Count -gt 0 -or $removed.Count -gt 0) {
    $manifest = Set-ProfileBundles $manifest $bundles
    Save-JsonFile $profileManifestPath $manifest
    Write-Ok "shipped bundles: added $($added.Count), removed $($removed.Count)"
  } else {
    Write-Ok "shipped bundles already enabled"
  }
  foreach ($name in $skippedShipped) {
    Write-Warn "this DSH version does not provide $name; skipping it"
  }

  Write-Step "Installing the setup bundle"
  Invoke-DshPlugin @('add', $setupSpec)
  Write-Ok "installed: $SetupPackage"

  # The CLI can install the dependency without selecting its bundle, and an
  # existing entry is not moved by `dsh plugin add`. Ensure it is selected last
  # so the setup defaults outrank the profile's own bundles.
  $manifest = Read-JsonFile $profileManifestPath
  $bundles = @(Get-ProfileBundles $manifest)
  if ($bundles -notcontains $SetupPackage -or $bundles[$bundles.Count - 1] -ne $SetupPackage) {
    $reordered = @($bundles | Where-Object { $_ -ne $SetupPackage })
    $reordered += $SetupPackage
    $manifest = Set-ProfileBundles $manifest $reordered
    Save-JsonFile $profileManifestPath $manifest
    Write-Ok 'selected the setup bundle last so its defaults win'
  }

  # The setup install can recompose the profile (dropping a not-yet-installed
  # selection). Re-assert the intended selection afterwards without reordering
  # the owner's own bundles: keep the current order, drop an unavailable shipped
  # bundle, append a missing available one, and keep the setup last.
  $manifest = Read-JsonFile $profileManifestPath
  $bundles = @(Get-ProfileBundles $manifest)
  $desired = @()
  foreach ($name in $bundles) {
    if ($name -eq $SetupPackage) { continue }
    if ($ShippedBundles -contains $name -and $skippedShipped -contains $name) { continue }
    $desired += $name
  }
  foreach ($name in $availableShipped) {
    if ($desired -notcontains $name) { $desired += $name }
  }
  $desired += $SetupPackage
  if ((@($bundles) -join '|') -ne (@($desired) -join '|')) {
    $manifest = Set-ProfileBundles $manifest $desired
    Save-JsonFile $profileManifestPath $manifest
    Write-Ok 'reasserted the shipped bundle selection'
  }

  if ($null -ne $meshProvision) {
    Write-Step 'Provisioning Telegram mesh node'
    $expectedPatchHash = Install-TelegramMeshProfile $meshProvision
    Write-Ok "telegram mesh node '$($meshProvision.NodeId)': TLS identity installed and profile configured"
  }

  $codexResult = Update-CodexReasoningEffortDefaults $codexConfigPath $backupDirectory $timestamp
  if ($codexResult.Keys.Count -gt 0) {
    if ($codexResult.BackupPath) {
      $codexBackupPath = $codexResult.BackupPath
      Write-Skip "backup: $codexBackupPath"
    }
    Write-Ok "codex reasoning effort max: $($codexResult.Keys -join ', ') in $codexConfigPath"
  } else {
    Write-Ok "codex reasoning effort already set in $codexConfigPath"
  }

  if ($NoDesktopShortcut) {
    Write-Skip 'desktop administrator shortcut skipped'
  } else {
    Write-Step "Creating the administrator desktop shortcut"
    try {
      $desktopApp = Resolve-DesktopAppPath $appPath
      if ($null -eq $desktopApp) {
        Write-Warn 'DeepSeek Harness Desktop was not found; the administrator shortcut was not created'
      } else {
        $shortcutPath = New-AdminDesktopShortcut $desktopApp
        Write-Ok "administrator shortcut: $shortcutPath"
      }
    } catch {
      Write-Warn "could not create the administrator shortcut: $($_.Exception.Message)"
    }
  }

  Write-Step "Verifying the installed profile"
  $manifest = Read-JsonFile $profileManifestPath
  $bundles = @(Get-ProfileBundles $manifest)
  $problems = @()

  if (-not ((Test-HasProperty $manifest 'dependencies') -and (Test-HasProperty $manifest.dependencies $SetupPackage))) {
    $problems += "$SetupPackage is missing from the profile dependencies"
  }
  if ($bundles -notcontains $SetupPackage) {
    $problems += "$SetupPackage is missing from dsh.profile.bundles"
  }
  if ($bundles.Count -gt 0 -and $bundles[$bundles.Count - 1] -ne $SetupPackage) {
    $problems += "the setup bundle is not last in dsh.profile.bundles, so its defaults could lose precedence"
  }
  foreach ($name in @($ShippedBundles + $RegistryBundles)) {
    # A bundle this DSH version does not provide was skipped above; it must not
    # be reported as missing from the selection.
    if ($skippedShipped -contains $name) { continue }
    if ($bundles -notcontains $name) { $problems += "bundle $name is not selected" }
  }
  foreach ($spec in $GitBundles) {
    # A third-party bundle that could not be fetched warns and leaves the
    # installation complete; only an installed one must be selected.
    $installedName = Get-DependencyNameBySpec $manifest $spec
    if ($null -eq $installedName) { continue }
    if ($bundles -notcontains $installedName) { $problems += "bundle $installedName is not selected" }
  }
  $installedSetup = Get-InstalledSetupManifest $profileDirectory
  $installedVersion = $null
  if ($null -eq $installedSetup) {
    $problems += "the installed setup package was not found under the profile's node_modules"
  } else {
    $installedVersion = [string]$installedSetup.version
    if ([string]$installedSetup.name -cne $SetupPackage) {
      $problems += "the installed package is '$([string]$installedSetup.name)', not $SetupPackage"
    }
    if ($installedVersion -cne $SetupVersion) {
      $problems += "installed setup version $installedVersion is not the resolved $SetupVersion"
    }
  }
  if ($null -ne $expectedPatchHash -and -not (Test-PatchUnchanged $patchPath $expectedPatchHash)) {
    $problems += "the profile's cordis.patch.yml changed unexpectedly during installation"
  }

  if ($Profile -ne 'desktop') {
    $dump = & $DshCli --profile $Profile --dump-config 2>&1
    $code = $LASTEXITCODE
    if ($code -ne 0) {
      $problems += "DSH cannot compose profile '$Profile' (exit code $code); see the output above"
      foreach ($line in @($dump)) { Write-Host "    $line" }
    } elseif (-not (@($dump) -match [regex]::Escape($SetupRowsMarker))) {
      $problems += "the composed profile lacks the setup row marker '$SetupRowsMarker'"
    } else {
      Write-Ok "the composed profile loads with the setup rows"
    }
  } else {
    Write-Skip "the desktop profile cannot be dumped by the CLI; composition is covered by CI"
  }

  if ($problems.Count -gt 0) {
    $backupSummary = @()
    if ($backupPath) { $backupSummary += "manifest: $backupPath" }
    if ($patchBackupPath) { $backupSummary += "patch: $patchBackupPath" }
    if ($cordisBackupPath) { $backupSummary += "root: $cordisBackupPath" }
    if ($codexBackupPath) { $backupSummary += "codex: $codexBackupPath" }
    foreach ($problem in $problems) { Write-Warn $problem }
    throw "$($problems.Count) verification problem(s). Backups: $($backupSummary -join '; ')"
  }
  if ($installedVersion) { Write-Ok "setup version $installedVersion in $Profile" }
  if ($backupPath) { Write-Ok "profile backups: $backupDirectory" }
  Write-Host ''
  Write-Host "Profile: setup $installedVersion installed in '$Profile'."
  Write-Host ''
  Write-Host "Installed. Start DeepSeek Harness and the setup bundle is active."
} catch {
  Write-Host ''
  Write-Host "FAILED: $($_.Exception.Message)" -ForegroundColor Red
  if ($backupPath) { Write-Host "The profile manifest backup is at $backupPath" }
  if ($patchBackupPath) { Write-Host "The profile patch backup is at $patchBackupPath" }
  if ($cordisBackupPath) { Write-Host "The profile root backup is at $cordisBackupPath" }
  if ($codexBackupPath) { Write-Host "The Codex config backup is at $codexBackupPath" }
  # The script also runs through Invoke-Expression: a terminating error keeps the
  # caller's window alive and still reports a non-zero exit for `pwsh -File`.
  throw
} finally {
  if ($stoppedApp -and -not $NoRestart) {
    $launch = $appPath
    if (-not $launch) {
      $launch = Join-Path $env:LOCALAPPDATA 'Programs\DeepSeek Harness\DeepSeek Harness.exe'
    }
    if (Test-Path -LiteralPath $launch) {
      Write-Step "Starting DeepSeek Harness"
      Start-Process -FilePath $launch | Out-Null
    } else {
      Write-Warn "DeepSeek Harness was closed; start it manually (executable not found: $launch)"
    }
  }
}
