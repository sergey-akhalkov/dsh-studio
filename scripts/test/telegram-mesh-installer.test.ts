import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { hostname, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import {
  provisionCluster,
  verifyClusterBundle,
} from '../../packages/plugin-telegram/src/host/mesh/pki.ts'

const rootDir = resolve(import.meta.dirname, '../..')
const installScript = join(rootDir, 'install.ps1')

function commandAvailable(command: string, args: string[]): boolean {
  const result = spawnSync(command, args, { stdio: 'ignore', windowsHide: true })
  return result.status === 0
}

const available =
  process.platform === 'win32' &&
  commandAvailable('pwsh', ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.Major']) &&
  commandAvailable('openssl', ['version'])

const cleanup: string[] = []
afterEach(() => {
  for (const directory of cleanup.splice(0)) rmSync(directory, { recursive: true, force: true })
})

describe.skipIf(!available)('automatic Telegram mesh installer provisioning', () => {
  it('selects this computer, installs its mTLS identity and writes one managed profile block', () => {
    const directory = mkdtempSync(join(tmpdir(), 'dsh-mesh-installer-'))
    cleanup.push(directory)
    const bundle = join(directory, 'bundle')
    const cluster = provisionCluster(
      {
        schema: 1,
        clusterId: 'installer-test',
        telegram: { token: "123456:TEST'TOKEN", ownerId: 7, chatId: -1001 },
        defaults: { listenHost: '0.0.0.0', listenPort: 43170, pollTimeoutSec: 5 },
        nodes: [
          {
            id: 'desk',
            host: '192.168.1.10',
            computerName: process.env.COMPUTERNAME ?? hostname(),
            label: 'Desk PC',
          },
          { id: 'laptop', host: 'laptop.lan', ip: '192.168.1.11', computerName: 'NOT-THIS-PC' },
          {
            id: 'studio',
            host: 'studio.lan',
            ip: '192.168.1.12',
            computerName: 'ALSO-NOT-THIS-PC',
          },
        ],
      },
      bundle,
    )
    expect(verifyClusterBundle(bundle).nodes).toEqual(['desk', 'laptop', 'studio'])
    const home = join(directory, 'home')
    mkdirSync(join(home, 'profiles', 'ci'), { recursive: true })
    const harness = [
      '$ErrorActionPreference = "Stop"',
      '$ast = [System.Management.Automation.Language.Parser]::ParseFile($env:MESH_INSTALL_PS1, [ref]$null, [ref]$null)',
      '$wanted = @("Test-HasProperty", "Read-JsonFile", "ConvertTo-YamlSingleQuoted", "Get-OptionalProperty", "Resolve-TelegramMeshProvision", "Install-TelegramMeshProfile")',
      'foreach ($f in $ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] }, $true)) { if ($wanted -contains $f.Name) { . ([scriptblock]::Create($f.Extent.Text)) } }',
      '$DshHome = $env:MESH_HOME',
      '$Profile = "ci"',
      '$prov = Resolve-TelegramMeshProvision -BundlePath $env:MESH_BUNDLE',
      'if ($prov.NodeId -ne "desk") { throw "selected wrong node: $($prov.NodeId)" }',
      '$h1 = Install-TelegramMeshProfile $prov',
      '$h2 = Install-TelegramMeshProfile $prov',
      'if ($h1 -ne $h2) { throw "provisioning is not idempotent" }',
      '$patch = Join-Path $DshHome "profiles/ci/cordis.patch.yml"',
      '$text = [System.IO.File]::ReadAllText($patch)',
      '$result = [pscustomobject]@{ NodeId = $prov.NodeId; Hash = $h2; PeerCount = @($prov.Peers).Count; ManagedBlocks = ([regex]::Matches($text, "# BEGIN dsh-studio telegram mesh")).Count; Patch = $patch }',
      '$result | ConvertTo-Json -Compress',
    ].join('\n')
    const output = execFileSync('pwsh', ['-NoProfile', '-Command', harness], {
      encoding: 'utf8',
      windowsHide: true,
      env: {
        ...process.env,
        MESH_INSTALL_PS1: installScript,
        MESH_HOME: home,
        MESH_BUNDLE: bundle,
      },
    })
    const line = output.trim().split(/\r?\n/).at(-1)
    expect(line).toBeDefined()
    const result = JSON.parse(line ?? '{}') as {
      NodeId: string
      Hash: string
      PeerCount: number
      ManagedBlocks: number
      Patch: string
    }
    expect(result.NodeId).toBe('desk')
    expect(result.PeerCount).toBe(2)
    expect(result.ManagedBlocks).toBe(1)
    const patch = parse(readFileSync(result.Patch, 'utf8')) as Record<string, unknown>[]
    expect(patch).toHaveLength(1)
    expect(patch[0]?.id).toBe('dsh-studio-telegram')
    expect(patch[0]?.disabled).toBe(false)
    const config = patch[0]?.config as Record<string, unknown>
    expect(config).toMatchObject({
      token: "123456:TEST'TOKEN",
      ownerId: 7,
      chatId: -1001,
      instanceId: 'desk',
      pollTimeoutSec: 5,
    })
    const mesh = config.mesh as {
      label: string
      listenHost: string
      listenPort: number
      caFile: string
      certFile: string
      keyFile: string
      stateDir: string
      peers: { id: string; host: string; port: number }[]
    }
    expect(mesh).toMatchObject({
      label: 'Desk PC',
      listenHost: '0.0.0.0',
      listenPort: 43170,
      peers: [
        { id: 'laptop', host: 'laptop.lan', port: 43170 },
        { id: 'studio', host: 'studio.lan', port: 43170 },
      ],
    })
    const desk = cluster.nodes.find((node) => node.id === 'desk')
    expect(desk?.port).toBe(43170)
    expect(readFileSync(mesh.certFile)).toEqual(
      readFileSync(join(bundle, 'nodes', 'desk', 'node.crt')),
    )
    expect(readFileSync(mesh.keyFile)).toEqual(
      readFileSync(join(bundle, 'nodes', 'desk', 'node.key')),
    )
    expect(readFileSync(mesh.caFile)).toEqual(readFileSync(join(bundle, 'ca.crt')))
    expect(mesh.stateDir).toBe(join(home, 'telegram-mesh', 'state', 'desk'))
  })
})
