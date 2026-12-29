import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  checkNativeWorkspacesCompat,
  installedDshVersion,
} from '../../src/client/native-workspaces/compat.js'
import {
  contractFingerprint,
  PINNED_DSH_VERSION,
  REQUIRED_CONTRACT,
} from '../../src/client/native-workspaces/contract.js'
import {
  CONTRACT_FINGERPRINT,
  SOURCE_FINGERPRINT,
  UPSTREAM_VERSION,
  VENDOR_MANIFEST,
} from '../../src/client/native-workspaces/pin.js'

const root = new URL('../../src/client/native-workspaces/', import.meta.url)
const manifest = JSON.parse(readFileSync(new URL(VENDOR_MANIFEST, root), 'utf8')) as {
  package: string
  version: string
  files: Record<string, { upstreamSha256: string; vendoredSha256: string; bytes: number }>
}

const observable = (snapshot: unknown = []) => ({
  getSnapshot: () => snapshot,
  subscribe: () => () => undefined,
})
const compatibleProbe = () => ({
  slots: {
    inject: () => undefined,
    register: () => undefined,
    entries: () => [],
    subscribe: () => () => undefined,
  },
  workspaces: {
    list: observable({
      items: [
        { workspaceId: 'w', defaultEnvironmentId: 'e', path: '/p', title: 't', sessionIds: [] },
      ],
      pinnedSessionIds: [],
      archivedSessionIds: [],
    }),
    environments: observable([]),
    checkResources: () => true,
  },
  sessions: {
    list: observable({}),
    searchStream: () => undefined,
    searchResultLimit: 20,
    using: () => undefined,
  },
  uiWorkspace: { openSession: () => undefined, startSession: () => undefined },
  shortcuts: { catalog: observable([]) },
  contextMenus: { opener: observable(null) },
  remote: { $host: observable({ home: '' }) },
})

describe('native Workspaces version and contract guard', () => {
  it('pins the vendored source to DSH 0.4.0-rc.1 with matching fingerprints', () => {
    expect(UPSTREAM_VERSION).toBe('0.4.0-rc.1')
    expect(manifest.version).toBe(PINNED_DSH_VERSION)
    const manifestBytes = readFileSync(new URL(VENDOR_MANIFEST, root))
    expect(createHash('sha256').update(manifestBytes).digest('hex')).toBe(SOURCE_FINGERPRINT)
    expect(contractFingerprint(REQUIRED_CONTRACT)).toBe(CONTRACT_FINGERPRINT)
    for (const [relative, record] of Object.entries(manifest.files)) {
      const bytes = readFileSync(new URL(`stock/${relative}`, root))
      expect(createHash('sha256').update(bytes).digest('hex'), relative).toBe(record.vendoredSha256)
      const withoutBanner = /\.(ts|tsx)$/.test(relative)
        ? bytes.subarray('// @ts-nocheck\n'.length)
        : bytes
      expect(record.upstreamSha256, `${relative} provenance`).toMatch(/^[0-9a-f]{64}$/)
      expect(record.bytes).toBe(withoutBanner.length)
    }
    expect(Object.keys(manifest.files)).toEqual(
      expect.arrayContaining([
        'rows/WorkspaceBrowser.tsx',
        'rows/Rows.tsx',
        'rows/Rows.module.css',
        'rows/WorkspaceBrowser.module.css',
        'tree.ts',
        'stores.ts',
      ]),
    )
  })

  it('accepts the pinned contract and fails closed on version or shape mismatch', () => {
    expect(installedDshVersion({ __DSH_BOOT__: { release: { version: '0.4.0-rc.1' } } })).toBe(
      '0.4.0-rc.1',
    )
    expect(installedDshVersion({})).toBeUndefined()
    expect(
      checkNativeWorkspacesCompat(compatibleProbe(), { version: PINNED_DSH_VERSION }),
    ).toMatchObject({
      compatible: true,
      reasons: [],
      contractFingerprint: CONTRACT_FINGERPRINT,
    })
    const wrongVersion = checkNativeWorkspacesCompat(compatibleProbe(), { version: '0.5.0' })
    expect(wrongVersion.compatible).toBe(false)
    expect(wrongVersion.reasons).toContain('dsh-version:0.5.0')
    const unknownVersion = checkNativeWorkspacesCompat(compatibleProbe())
    expect(unknownVersion.compatible).toBe(false)
    expect(unknownVersion.reasons).toContain('dsh-version:unknown')

    const broken = compatibleProbe()
    delete (broken as Record<string, unknown>).slots
    const missingSlots = checkNativeWorkspacesCompat(broken)
    expect(missingSlots.compatible).toBe(false)
    expect(missingSlots.reasons).toContain('missing:slots')

    const badWorkspaces = compatibleProbe()
    ;(badWorkspaces.workspaces.list as { getSnapshot: () => unknown }).getSnapshot = () => ({
      items: [],
      pinnedSessionIds: [],
    })
    const missingField = checkNativeWorkspacesCompat(badWorkspaces)
    expect(missingField.compatible).toBe(false)
    expect(missingField.reasons).toContain('workspaces.list.archivedSessionIds')
  })
})
