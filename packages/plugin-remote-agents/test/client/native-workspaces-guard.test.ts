import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  checkNativeWorkspacesCompat,
  installedDshVersion,
} from '../../src/client/native-workspaces/compat.js'
import {
  contractFingerprint,
  MINIMUM_DSH_VERSION,
  REQUIRED_CONTRACT,
} from '../../src/client/native-workspaces/contract.js'
import {
  CONTRACT_FINGERPRINT,
  SOURCE_FINGERPRINT,
  UPSTREAM_VERSION,
  VENDOR_MANIFEST,
} from '../../src/client/native-workspaces/pin.js'

const root = new URL('../../src/client/native-workspaces/', import.meta.url)
const repoDsh = JSON.parse(
  readFileSync(new URL('../../../../dsh.json', import.meta.url), 'utf8'),
) as {
  runtime: string
}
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
  it('records the vendored source baseline and matching fingerprints', () => {
    expect(UPSTREAM_VERSION).toBe('0.4.0-rc.2')
    expect(manifest.version).toBe(UPSTREAM_VERSION)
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

  it('accepts the supported contract and fails closed on version or shape mismatch', () => {
    expect(installedDshVersion({ __DSH_BOOT__: { release: { version: '1.2.3' } } })).toBe('1.2.3')
    expect(installedDshVersion({})).toBeUndefined()
    expect(
      checkNativeWorkspacesCompat(compatibleProbe(), { version: MINIMUM_DSH_VERSION }),
    ).toMatchObject({
      compatible: true,
      reasons: [],
      contractFingerprint: CONTRACT_FINGERPRINT,
    })
    for (const version of ['0.4.0-rc.2', '0.4.0-rc.3', '0.4.0', '0.4.1-alpha.1', '0.5.0']) {
      expect(checkNativeWorkspacesCompat(compatibleProbe(), { version }), version).toMatchObject({
        compatible: true,
        reasons: [],
      })
    }
    expect(
      checkNativeWorkspacesCompat(compatibleProbe(), { version: repoDsh.runtime }),
    ).toMatchObject({ compatible: true, reasons: [] })
    for (const version of ['0.4.0-rc.1', '0.3.0', 'not-a-version']) {
      const older = checkNativeWorkspacesCompat(compatibleProbe(), { version })
      expect(older.compatible, version).toBe(false)
      expect(older.reasons, version).toContain(`dsh-version:${version}`)
    }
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
