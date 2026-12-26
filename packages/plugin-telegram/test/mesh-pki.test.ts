import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  normalizeClusterTemplate,
  type ProvisionedCluster,
  provisionCluster,
  selectLocalNode,
  verifyClusterBundle,
} from '../src/host/mesh/pki.js'

function opensslAvailable(): boolean {
  try {
    execFileSync('openssl', ['version'], { stdio: 'ignore', windowsHide: true })
    return true
  } catch {
    return false
  }
}

function template() {
  return {
    schema: 1,
    clusterId: 'home-lab',
    telegram: { token: '123456:TEST-TOKEN_DO_NOT_USE', ownerId: 7, chatId: -1001 },
    defaults: { listenHost: '0.0.0.0', listenPort: 43170, pollTimeoutSec: 5 },
    nodes: [
      { id: 'desk', host: '192.168.1.10', computerName: 'DESKTOP-AAA', label: 'Desk PC' },
      {
        id: 'laptop',
        host: 'laptop.lan',
        ip: '192.168.1.11',
        computerName: 'LAPTOP-BBB',
        label: 'Laptop',
      },
      { id: 'studio', host: 'studio.lan', computerName: 'STUDIO-CCC', label: 'Studio' },
    ],
  }
}

const cleanup: string[] = []
afterEach(() => {
  for (const directory of cleanup.splice(0)) rmSync(directory, { recursive: true, force: true })
})

describe.skipIf(!opensslAvailable())('telegram mesh PKI bundle', () => {
  it('generates a private CA, per-node CN/SAN certificates and verifies every key pair', () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-mesh-pki-test-'))
    cleanup.push(root)
    const out = join(root, 'bundle')
    const cluster = provisionCluster(template(), out)
    expect(cluster.nodes.map((node) => node.id)).toEqual(['desk', 'laptop', 'studio'])
    expect(cluster.telegram).toEqual(template().telegram)
    expect(verifyClusterBundle(out)).toEqual({
      clusterId: 'home-lab',
      nodes: ['desk', 'laptop', 'studio'],
    })
    const certificate = readFileSync(join(out, 'nodes', 'laptop', 'node.crt'), 'utf8')
    expect(certificate).toContain('BEGIN CERTIFICATE')
    expect(() => readFileSync(join(out, 'ca.key'))).toThrow()
    expect(readFileSync(join(out, 'cluster.json'), 'utf8')).not.toContain('BEGIN PRIVATE KEY')
    const desk = execFileSync(
      'openssl',
      [
        'x509',
        '-in',
        join(out, 'nodes', 'desk', 'node.crt'),
        '-noout',
        '-subject',
        '-ext',
        'subjectAltName',
      ],
      { encoding: 'utf8', windowsHide: true },
    )
    expect(desk).toContain('CN=desk')
    expect(desk).toContain('IP Address:192.168.1.10')
    const laptop = execFileSync(
      'openssl',
      ['x509', '-in', join(out, 'nodes', 'laptop', 'node.crt'), '-noout', '-ext', 'subjectAltName'],
      { encoding: 'utf8', windowsHide: true },
    )
    expect(laptop).toContain('DNS:laptop.lan')
    expect(laptop).toContain('IP Address:192.168.1.11')
  })

  it('rejects replacing an existing non-empty bundle and tampered key material', () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-mesh-pki-test-'))
    cleanup.push(root)
    const out = join(root, 'bundle')
    provisionCluster(template(), out)
    expect(() => provisionCluster(template(), out)).toThrow('must be new or empty')
    const laptopKey = join(out, 'nodes', 'laptop', 'node.key')
    const originalKey = readFileSync(laptopKey)
    writeFileSync(laptopKey, readFileSync(join(out, 'nodes', 'desk', 'node.key')))
    expect(() => verifyClusterBundle(out)).toThrow('private key does not match')
    writeFileSync(laptopKey, originalKey)
    writeFileSync(
      join(out, 'nodes', 'desk', 'node.crt'),
      readFileSync(join(out, 'nodes', 'laptop', 'node.crt')),
    )
    expect(() => verifyClusterBundle(out)).toThrow('certificate CN')
  })

  it('validates templates and selects the local node by computer name or explicit id', () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-mesh-pki-select-'))
    cleanup.push(root)
    const cluster = provisionCluster(template(), join(root, 'bundle')) as ProvisionedCluster
    expect(selectLocalNode(cluster, 'LAPTOP-BBB').id).toBe('laptop')
    expect(selectLocalNode(cluster, 'unknown', 'studio').id).toBe('studio')
    expect(() => selectLocalNode(cluster, 'unknown')).toThrow('matches no mesh node')
    expect(() => normalizeClusterTemplate({ ...template(), nodes: [] })).toThrow(
      'at least one machine',
    )
    expect(() =>
      normalizeClusterTemplate({
        ...template(),
        nodes: [
          { id: 'desk', host: 'desk.lan' },
          { id: 'desk', host: 'other.lan' },
        ],
      }),
    ).toThrow('duplicate node id')
    expect(() =>
      normalizeClusterTemplate({
        ...template(),
        nodes: [{ id: 'desk', host: 'https://desk.lan' }],
      }),
    ).toThrow('must not contain a scheme')
  })
})
