import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  HindsightWorkflowError,
  hindsightSettingsProofHash,
  validateHindsightSettings,
} from '../lib/index.js'
import { makeWorkflowHarness, VALID_SETTINGS } from './settings-harness.js'

const tempDirs: string[] = []

afterEach(() => {
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true })
})

function tempDir(): string {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-hindsight-workflow-'))
  tempDirs.push(directory)
  return directory
}

const passwordUrl =
  'https://owner:sentinel-workflow-password@github.com/acme/memory.git?token=sentinel-workflow-query'
const secretValue = 'sentinel-workflow-credential-value'

describe('Hindsight settings workflow', () => {
  it('reports Host-verified states, first-run, outage/restore blocks and read-only non-owners', async () => {
    const h = makeWorkflowHarness(tempDir())
    const ready = await h.workflow.getStatus()
    expect(ready).toMatchObject({
      state: 'ready',
      ready: true,
      readOnly: false,
      policy: 'cluster',
      settingsRevision: 1,
      settingsInitialized: true,
      writer: { nodeId: 'pc-1', generation: 2, ownershipMode: 'normal' },
      runtimeVersion: '1.4.1',
      apiVersion: '1.4.1',
      unpushedCount: 0,
      backupDelayed: false,
      credentials: {
        llm: { configured: false, writable: true },
        git: { configured: false, writable: true },
      },
    })
    expect(ready.fullBackupContents.length).toBeGreaterThan(3)
    expect(ready.failoverNote).toContain('two voters')

    h.statusSource.snapshot = { state: 'loading' }
    expect(await h.workflow.getStatus()).toMatchObject({ state: 'loading', ready: false })
    h.statusSource.snapshot = { state: 'ready', ready: false, health: 'unhealthy' }
    expect(await h.workflow.getStatus()).toMatchObject({ state: 'unavailable', ready: false })
    h.statusSource.snapshot = {
      state: 'outage',
      ready: false,
      backupDelayed: true,
      unpushedCount: 3,
    }
    expect(await h.workflow.getStatus()).toMatchObject({
      state: 'outage',
      ready: false,
      backupDelayed: true,
      unpushedCount: 3,
    })
    h.statusSource.snapshot = { state: 'restore-blocked', ready: false }
    expect(await h.workflow.getStatus()).toMatchObject({ state: 'restore-blocked', ready: false })

    if (h.cluster !== undefined) h.cluster.entry = undefined
    h.statusSource.snapshot = { state: 'ready', ready: true, health: 'healthy' }
    expect(await h.workflow.getStatus()).toMatchObject({
      state: 'first-run',
      ready: false,
      settingsInitialized: false,
    })

    h.authority.owner = false
    const readOnly = await h.workflow.getStatus()
    expect(readOnly.readOnly).toBe(true)
    expect(readOnly.readOnlyReason).toContain('owner')
    await expect(
      h.workflow.beginOwnerApproval({
        operation: 'settings.save',
        settings: VALID_SETTINGS,
        expectedRevision: 1,
      }),
    ).rejects.toMatchObject({ code: 'forbidden', status: 403 })
    await expect(h.workflow.runRecovery('backup-local')).rejects.toMatchObject({
      code: 'forbidden',
      status: 403,
    })

    const standalone = makeWorkflowHarness(tempDir(), { standalone: true, owner: false })
    expect(await standalone.workflow.getStatus()).toMatchObject({
      state: 'standalone',
      ready: true,
      policy: 'standalone',
      readOnly: false,
    })
  })

  it('saves standalone settings and credentials locally without cluster owner ceremony', async () => {
    const h = makeWorkflowHarness(tempDir(), { standalone: true })
    const saved = await h.workflow.saveStandaloneSettings({
      settings: {
        ...VALID_SETTINGS,
        remote: { url: null, branch: null },
        backup: { scheduleMinutes: 5 },
      },
      expectedRevision: 0,
    })
    expect(saved).toMatchObject({
      revision: 1,
      initialized: true,
      settings: { remote: { url: null, branch: null }, backup: { scheduleMinutes: 5 } },
    })
    await expect(
      h.workflow.saveStandaloneSettings({
        settings: { ...VALID_SETTINGS, remote: { url: passwordUrl, branch: 'main' } },
        expectedRevision: 1,
      }),
    ).rejects.toMatchObject({ code: 'invalid-request', status: 400 })
    await expect(
      h.workflow.saveStandaloneSettings({
        settings: { ...VALID_SETTINGS, remote: { url: null, branch: null } },
        expectedRevision: 0,
      }),
    ).rejects.toMatchObject({ code: 'conflict', status: 409 })
    const written = await h.workflow.writeStandaloneCredential('llm', secretValue)
    expect(written).toMatchObject({ kind: 'llm', status: { configured: true } })
    expect(JSON.stringify(written)).not.toContain(secretValue)
    expect(h.credentials.values.get('llm')).toBe(secretValue)
    await expect(h.workflow.writeStandaloneCredential('llm', '   ')).rejects.toMatchObject({
      code: 'invalid-request',
      status: 400,
    })
    await expect(
      h.workflow.beginOwnerApproval({
        operation: 'credential.write',
        credentialKind: 'llm',
        credentialMode: 'replace',
      }),
    ).rejects.toMatchObject({ code: 'owner-approval-not-required', status: 400 })
    expect(h.broker.beginCalls).toHaveLength(0)
  })

  it('requires owner confirmation for cluster settings, validates URLs before any request and rejects stale revisions', async () => {
    const logs: string[] = []
    const h = makeWorkflowHarness(tempDir(), { log: (line) => logs.push(line) })
    await expect(
      h.workflow.beginOwnerApproval({
        operation: 'settings.save',
        settings: { ...VALID_SETTINGS, remote: { url: passwordUrl, branch: 'main' } },
        expectedRevision: 1,
      }),
    ).rejects.toMatchObject({ code: 'invalid-request', status: 400 })
    expect(h.broker.beginCalls).toHaveLength(0)
    expect(h.cluster?.writes).toHaveLength(0)
    expect(logs.join('\n')).not.toContain('sentinel-workflow-password')
    expect(logs.join('\n')).not.toContain('sentinel-workflow-query')

    const proposed = { ...VALID_SETTINGS, enabled: false }
    const handle = await h.workflow.beginOwnerApproval({
      operation: 'settings.save',
      settings: proposed,
      expectedRevision: 1,
    })
    expect(handle).toMatchObject({
      operation: 'settings.save',
      action: 'hindsight.settings.update',
      targetNode: 'pc-1',
      summary: {
        operation: 'settings.save',
        repository: VALID_SETTINGS.remote.url,
        branch: VALID_SETTINGS.remote.branch,
        scheduleMinutes: 15,
      },
    })
    expect(JSON.stringify(handle)).not.toContain('proof')
    expect(h.broker.beginCalls).toHaveLength(1)
    const validatedProposed = validateHindsightSettings(proposed)
    if (!validatedProposed.ok) throw new Error('invalid proposed fixture')
    expect(h.broker.beginCalls[0]).toMatchObject({
      action: 'hindsight.settings.update',
      targetNode: 'pc-1',
      revision: 1,
      payloadHash: hindsightSettingsProofHash('home', validatedProposed.settings, 1, 'pc-1'),
    })
    expect(h.broker.beginCalls[0]?.nonce).toBeTruthy()
    expect(h.cluster?.writes).toHaveLength(0)

    await expect(h.workflow.consumeOwnerApproval(handle.requestId)).rejects.toMatchObject({
      code: 'owner-approval-pending',
      status: 409,
    })
    expect(h.cluster?.writes).toHaveLength(0)

    h.broker.approve(handle.requestId)
    const consumed = await h.workflow.consumeOwnerApproval(handle.requestId)
    expect(consumed).toMatchObject({
      operation: 'settings.save',
      status: 'saved',
      revision: 2,
      settings: { enabled: false },
    })
    expect(h.cluster?.writes).toHaveLength(1)
    expect(h.broker.records.get(handle.requestId)?.consumed).toBe(true)
    await expect(h.workflow.consumeOwnerApproval(handle.requestId)).rejects.toMatchObject({
      code: 'not-found',
      status: 404,
    })
    expect(h.cluster?.writes).toHaveLength(1)

    await expect(
      h.workflow.beginOwnerApproval({
        operation: 'settings.save',
        settings: VALID_SETTINGS,
        expectedRevision: 1,
      }),
    ).rejects.toMatchObject({
      code: 'conflict',
      status: 409,
      details: expect.objectContaining({ revision: 2 }),
    })
    expect(h.broker.beginCalls).toHaveLength(1)
  })

  it('keeps cancel, deny, expiry and unavailable owner/browser states mutation-free', async () => {
    const h = makeWorkflowHarness(tempDir())
    const begin = () =>
      h.workflow.beginOwnerApproval({
        operation: 'settings.save',
        settings: { ...VALID_SETTINGS, enabled: false },
        expectedRevision: 1,
      })

    const cancelled = await begin()
    const cancelledStatus = await h.workflow.cancelOwner(cancelled.requestId)
    expect(cancelledStatus).toMatchObject({ state: 'cancelled' })
    await expect(h.workflow.consumeOwnerApproval(cancelled.requestId)).rejects.toMatchObject({
      code: 'not-found',
    })

    const denied = await begin()
    h.broker.deny(denied.requestId)
    await expect(h.workflow.consumeOwnerApproval(denied.requestId)).rejects.toMatchObject({
      code: 'owner-denied',
      status: 403,
    })

    const expired = await begin()
    h.broker.expire(expired.requestId)
    await expect(h.workflow.consumeOwnerApproval(expired.requestId)).rejects.toMatchObject({
      code: 'owner-approval-expired',
      status: 410,
    })

    const browser = await begin()
    h.broker.browserCode = 'missing-browser'
    await expect(h.workflow.browserUnavailableOwner(browser.requestId)).rejects.toMatchObject({
      code: 'missing-browser',
      status: 503,
    })
    h.broker.browserCode = undefined
    const unavailableBrowser = await begin()
    const failed = await h.workflow.browserUnavailableOwner(
      unavailableBrowser.requestId,
      'no browser',
    )
    expect(failed).toMatchObject({
      state: 'failed',
      error: { code: 'missing-browser', message: 'no browser' },
    })
    expect(h.broker.records.get(unavailableBrowser.requestId)?.consumed).toBe(false)

    h.broker.unavailableCode = 'owner-proof-required'
    await expect(begin()).rejects.toMatchObject({
      code: 'owner-proof-required',
      status: 409,
      message: expect.stringContaining('Enroll an owner device'),
    })
    h.broker.unavailableCode = 'owner-verification-unavailable'
    await expect(begin()).rejects.toMatchObject({
      code: 'owner-verification-unavailable',
      status: 503,
    })
    expect(h.cluster?.writes).toHaveLength(0)
  })

  it('keeps credential secrets out of owner requests, proofs, responses and logs and burns proofs after store failure', async () => {
    const logs: string[] = []
    const h = makeWorkflowHarness(tempDir(), { log: (line) => logs.push(line) })
    await expect(
      h.workflow.beginOwnerApproval({
        operation: 'credential.write',
        credentialKind: 'llm',
        credentialMode: 'replace',
        revision: 1,
        value: secretValue,
      }),
    ).rejects.toMatchObject({ code: 'invalid-request', status: 400 })
    expect(h.broker.beginCalls).toHaveLength(0)

    const handle = await h.workflow.beginOwnerApproval({
      operation: 'credential.write',
      credentialKind: 'llm',
      credentialMode: 'replace',
      revision: 1,
    })
    expect(handle.summary).toMatchObject({
      operation: 'credential.write',
      targetNode: 'pc-1',
      revision: 1,
      credentialKind: 'llm',
      credentialMode: 'replace',
    })
    expect(JSON.stringify(handle)).not.toContain(secretValue)
    expect(JSON.stringify(h.broker.beginCalls)).not.toContain(secretValue)
    expect(JSON.stringify(h.broker.records.get(handle.requestId)?.proof ?? null)).not.toContain(
      secretValue,
    )
    expect(h.credentials.values.has('llm')).toBe(false)

    h.broker.approve(handle.requestId)
    const consumed = await h.workflow.consumeOwnerApproval(handle.requestId, { value: secretValue })
    expect(consumed).toMatchObject({
      operation: 'credential.write',
      status: 'saved',
      credentialKind: 'llm',
      credentialMode: 'replace',
    })
    expect(h.credentials.values.get('llm')).toBe(secretValue)
    expect(JSON.stringify(consumed)).not.toContain(secretValue)
    expect(h.broker.records.get(handle.requestId)?.consumed).toBe(true)
    await expect(
      h.workflow.consumeOwnerApproval(handle.requestId, { value: secretValue }),
    ).rejects.toMatchObject({ code: 'not-found', status: 404 })
    expect(h.credentials.writes).toEqual(['llm'])
    expect(logs.join('\n')).not.toContain(secretValue)

    h.credentials.failWrite = true
    const failedHandle = await h.workflow.beginOwnerApproval({
      operation: 'credential.write',
      credentialKind: 'git',
      credentialMode: 'set',
      revision: 1,
    })
    h.broker.approve(failedHandle.requestId)
    await expect(
      h.workflow.consumeOwnerApproval(failedHandle.requestId, { value: secretValue }),
    ).rejects.toMatchObject({ code: 'credential-store-failed', status: 503 })
    expect(h.broker.records.get(failedHandle.requestId)?.consumed).toBe(true)
    expect(h.credentials.values.has('git')).toBe(false)
    await expect(
      h.workflow.consumeOwnerApproval(failedHandle.requestId, { value: secretValue }),
    ).rejects.toMatchObject({ code: 'not-found' })
    expect(logs.join('\n')).not.toContain(secretValue)

    h.credentials.failWrite = false
    const retryHandle = await h.workflow.beginOwnerApproval({
      operation: 'credential.write',
      credentialKind: 'git',
      credentialMode: 'replace',
      revision: 1,
    })
    h.broker.approve(retryHandle.requestId)
    await expect(
      h.workflow.consumeOwnerApproval(retryHandle.requestId, {
        value: secretValue,
        expectedCredentialKind: 'llm',
      }),
    ).rejects.toMatchObject({ code: 'operation-mismatch', status: 409 })
    expect(h.broker.records.get(retryHandle.requestId)?.consumed).toBe(false)
    await expect(
      h.workflow.consumeOwnerApproval(retryHandle.requestId, {
        value: secretValue,
        expectedCredentialKind: 'git',
      }),
    ).resolves.toMatchObject({ status: 'saved', credentialKind: 'git' })
    expect(h.credentials.values.get('git')).toBe(secretValue)
  })

  it('initializes explicitly only after approval, restores existing generations and leaves memory closed on failure', async () => {
    const h = makeWorkflowHarness(tempDir())
    const handle = await h.workflow.beginOwnerApproval({
      operation: 'initialize',
      settings: VALID_SETTINGS,
      expectedRevision: 1,
    })
    expect(handle).toMatchObject({
      operation: 'initialize',
      action: 'hindsight.initialize',
      summary: {
        operation: 'initialize',
        repository: VALID_SETTINGS.remote.url,
        branch: VALID_SETTINGS.remote.branch,
      },
    })
    expect(handle.summary.note).toContain('Memory stays closed')
    expect(h.initializeCalls).toHaveLength(0)
    expect(h.cluster?.writes).toHaveLength(0)
    h.broker.approve(handle.requestId)
    const restored = await h.workflow.consumeOwnerApproval(handle.requestId)
    expect(restored).toMatchObject({
      operation: 'initialize',
      status: 'ready',
      created: false,
      restored: true,
      generationId: 'snap-existing',
    })
    expect(h.initializeCalls).toHaveLength(1)
    expect(h.broker.records.get(handle.requestId)?.consumed).toBe(true)
    expect(JSON.stringify(h.broker.beginCalls)).not.toContain('sentinel-workflow-password')

    h.setInitializeResult({
      status: 'blocked',
      code: 'remote-unavailable' as never,
      reason: 'remote is unavailable; no empty database was opened',
      created: false,
      restored: false,
    })
    const revisionAfterFirstSave = h.settingsStore.get().revision
    expect(revisionAfterFirstSave).toBe(2)
    expect(h.cluster?.writes).toHaveLength(1)
    expect(h.cluster?.writes[0]).toMatchObject({
      namespace: 'hindsight-memory',
      expectedRevision: 1,
      value: VALID_SETTINGS,
    })
    const failing = await h.workflow.beginOwnerApproval({
      operation: 'initialize',
      settings: VALID_SETTINGS,
      expectedRevision: revisionAfterFirstSave,
    })
    h.broker.approve(failing.requestId)
    await expect(h.workflow.consumeOwnerApproval(failing.requestId)).rejects.toMatchObject({
      code: 'remote-unavailable',
      status: 503,
    })
    expect(h.broker.records.get(failing.requestId)?.consumed).toBe(true)
    await expect(h.workflow.consumeOwnerApproval(failing.requestId)).rejects.toMatchObject({
      code: 'not-found',
    })
    expect(h.initializeCalls).toHaveLength(2)
    expect(h.cluster?.writes).toHaveLength(2)

    await expect(
      h.workflow.beginOwnerApproval({
        operation: 'initialize',
        settings: { ...VALID_SETTINGS, remote: { url: passwordUrl, branch: 'main' } },
        expectedRevision: revisionAfterFirstSave,
      }),
    ).rejects.toMatchObject({ code: 'invalid-request' })
    expect(h.broker.beginCalls).toHaveLength(2)
  })

  it('suppresses duplicate recovery actions while busy and keeps local backup status non-durable', async () => {
    const h = makeWorkflowHarness(tempDir())
    let release!: () => void
    h.statusSource.backupGate = new Promise<void>((resolve) => {
      release = resolve
    })
    const first = h.workflow.runRecovery('backup-local')
    await Promise.resolve()
    await expect(h.workflow.runRecovery('backup-local')).rejects.toMatchObject({
      code: 'busy',
      status: 409,
    })
    release()
    expect(await first).toEqual({ ok: true, queued: true, remoteDurable: false })
    expect(h.statusSource.backupCalls).toBe(1)
    h.statusSource.snapshot = {
      state: 'outage',
      ready: false,
      backupDelayed: true,
      unpushedCount: 1,
    }
    expect(await h.workflow.getStatus()).toMatchObject({
      state: 'outage',
      ready: false,
      backupDelayed: true,
      unpushedCount: 1,
    })
    expect(await h.workflow.runRecovery('check-remote')).toEqual({ ok: true })
    expect(await h.workflow.runRecovery('retry-restore')).toEqual({ ok: true })
    expect(h.statusSource.checkCalls).toBe(1)
    expect(h.statusSource.restoreCalls).toBe(1)

    const verified = await h.workflow
      .verifyRepository({ url: passwordUrl, branch: 'main' })
      .catch((error: unknown) => error)
    expect(verified).toBeInstanceOf(HindsightWorkflowError)
    expect((verified as Error).message).not.toContain('sentinel-workflow-password')
    expect((verified as Error).message).not.toContain('sentinel-workflow-query')
    expect(
      await h.workflow.verifyRepository({ url: VALID_SETTINGS.remote.url, branch: 'main' }),
    ).toEqual({
      ok: true,
    })
    h.statusSource.verifyResult = { ok: false, reason: 'Authentication required' }
    expect(
      await h.workflow.verifyRepository({ url: VALID_SETTINGS.remote.url, branch: 'main' }),
    ).toEqual({
      ok: false,
      reason: 'Authentication required',
    })
    void vi
  })
})
