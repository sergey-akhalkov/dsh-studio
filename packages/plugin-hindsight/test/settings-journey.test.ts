import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('react', () => ({
  useEffect() {},
  useRef(initial: unknown) {
    return { current: initial }
  },
  useSyncExternalStore(_subscribe: unknown, getSnapshot: () => unknown) {
    return getSnapshot()
  },
}))

vi.mock('react/jsx-runtime', () => ({
  jsx: (type: unknown, props: unknown) => ({ type, props }),
  jsxs: (type: unknown, props: unknown) => ({ type, props }),
  Fragment: Symbol('Fragment'),
}))
vi.mock('react/jsx-dev-runtime', () => ({
  jsxDEV: (type: unknown, props: unknown) => ({ type, props }),
  Fragment: Symbol('Fragment'),
}))

import { HindsightSettingsView } from '../src/client/index.tsx'
import { createHindsightSettingsStore } from '../src/client/store.ts'
import { makeWorkflowHarness, VALID_SETTINGS } from './settings-harness.js'
import { createWorkflowClientApi } from './workflow-client-api.js'

const tempDirs: string[] = []

afterEach(() => {
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true })
})

function tempDir(): string {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-hindsight-journey-'))
  tempDirs.push(directory)
  return directory
}

interface Element {
  readonly type: unknown
  readonly props: Record<string, unknown>
}

function isElement(value: unknown): value is Element {
  return (
    typeof value === 'object' &&
    value !== null &&
    'type' in value &&
    typeof (value as { props?: unknown }).props === 'object'
  )
}

function expand(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(expand)
  if (!isElement(node)) return node
  if (typeof node.type === 'function') {
    return expand((node.type as (props: unknown) => unknown)(node.props))
  }
  return { ...node, props: { ...node.props, children: expand(node.props.children) } }
}

function findAll(node: unknown, predicate: (element: Element) => boolean): Element[] {
  if (Array.isArray(node)) return node.flatMap((child) => findAll(child, predicate))
  if (!isElement(node)) return []
  const matches = predicate(node) ? [node] : []
  return [...matches, ...findAll(node.props.children, predicate)]
}

function textOf(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (!isElement(node)) return ''
  if (node.type === 'style' || node.type === 'input' || node.type === 'select') return ''
  return textOf(node.props.children)
}

function viewFor(store: ReturnType<typeof createHindsightSettingsStore>) {
  const tree = expand(HindsightSettingsView({ state: store.getSnapshot() }))
  return {
    tree,
    text: () => textOf(tree),
    buttons: () => findAll(tree, (element) => element.type === 'button'),
    button: (label: string) => {
      const button = findAll(
        tree,
        (element) => element.type === 'button' && textOf(element) === label,
      )[0]
      if (button === undefined) throw new Error(`button not found: ${label}`)
      return button
    },
    input: (id: string) =>
      findAll(tree, (element) => element.type === 'input' && element.props.id === id)[0],
  }
}

function setup(standalone = false) {
  const root = tempDir()
  const h = makeWorkflowHarness(root, {
    standalone,
    log: () => undefined,
  })
  if (!standalone && h.cluster !== undefined) h.cluster.entry = undefined
  const api = createWorkflowClientApi(h.workflow)
  const opened: string[] = []
  const store = createHindsightSettingsStore(api, {
    pollIntervalMs: 0,
    openPage: (url) => {
      opened.push(url)
      return { opened: true }
    },
  })
  return { root, h, api, store, opened }
}

describe('integrated Hindsight settings journey', () => {
  it('completes first-run validation, credentials, owner confirmation, initialization, reconfigure, outage and restore recovery', async () => {
    const { h, store, api, opened } = setup()
    await store.refresh()
    expect(store.getSnapshot().status?.state).toBe('first-run')
    store.openWizard('setup')
    await store.refreshCredentials()
    let view = viewFor(store)
    expect(view.text()).toContain('Repository')
    expect(store.getSnapshot().savedDraft.repository).toBe('')
    expect(store.getSnapshot().draft.repository).toBe('')
    expect(store.getSnapshot().draft.branch).toBe('main')

    // Strict Client validation: a credential-bearing URL never creates an owner request.
    const passwordUrl =
      'https://owner:sentinel-journey-password@github.com/acme/memory.git?token=sentinel-journey-query'
    store.editDraft('repository', passwordUrl)
    store.editDraft('branch', 'main')
    await store.nextWizardStep()
    expect(store.getSnapshot().step).toBe('repository')
    expect(store.getSnapshot().draft.repository).toBe(passwordUrl)
    expect(viewFor(store).text()).toContain('Repository URL must be a valid')
    expect(h.broker.beginCalls).toHaveLength(0)
    expect(JSON.stringify(h.broker.beginCalls)).not.toContain('sentinel-journey-password')
    await expect(
      h.workflow.beginOwnerApproval({
        operation: 'initialize',
        settings: { ...VALID_SETTINGS, remote: { url: passwordUrl, branch: 'main' } },
        expectedRevision: 0,
      }),
    ).rejects.toMatchObject({ code: 'invalid-request' })
    expect(h.broker.beginCalls).toHaveLength(0)

    // Valid draft advances to missing credentials and preserves values.
    store.editDraft('repository', 'git@github.com:acme/memory.git')
    store.editDraft('branch', 'main')
    store.editDraft('scheduleMinutes', 15)
    await store.nextWizardStep()
    expect(store.getSnapshot().step).toBe('credentials')
    expect(store.getSnapshot().draft).toEqual({
      repository: 'git@github.com:acme/memory.git',
      branch: 'main',
      scheduleMinutes: 15,
    })
    view = viewFor(store)
    expect(view.text()).toContain('Continue is disabled until both credentials are configured.')
    expect(view.button('Continue').props.disabled as boolean).toBe(true)

    // Write-only credential Save waits for owner; cancel is mutation-free.
    store.openCredentialDialog()
    await store.refreshCredentials()
    store.beginCredentialEdit('llm')
    store.setCredentialValue('sentinel-journey-llm')
    await store.submitCredential()
    expect(store.getSnapshot().owner?.state).toBe('waiting')
    expect(h.credentials.values.has('llm')).toBe(false)
    expect(h.broker.beginCalls.at(-1)).toMatchObject({
      action: 'hindsight.credential.write',
      credentialKind: 'llm',
      credentialMode: 'set',
      revision: 0,
    })
    expect(JSON.stringify(h.broker.beginCalls)).not.toContain('sentinel-journey-llm')
    expect(store.getSnapshot().credentialValue).toBe('sentinel-journey-llm')
    expect(opened).toHaveLength(1)
    view = viewFor(store)
    expect(view.text()).toContain('Owner confirmation')
    expect(view.text()).toContain('Waiting for owner approval…')
    expect(view.text()).not.toContain('sentinel-journey-llm')
    await store.cancelOwnerApproval()
    expect(store.getSnapshot().owner).toBeUndefined()
    expect(store.getSnapshot().credentialValue).toBe('')
    expect(h.credentials.values.has('llm')).toBe(false)
    expect(store.getSnapshot().step).toBe('credentials')
    expect(store.getSnapshot().draft.repository).toBe('git@github.com:acme/memory.git')

    // Denial and expiry both leave credentials unchanged and clear the re-entered secret draft.
    for (const outcome of ['deny', 'expire'] as const) {
      store.beginCredentialEdit('llm')
      store.setCredentialValue('sentinel-journey-llm')
      await store.submitCredential()
      const owner = store.getSnapshot().owner
      if (owner === undefined) throw new Error('missing owner')
      if (outcome === 'deny') h.broker.deny(owner.requestId)
      else h.broker.expire(owner.requestId)
      await store.refreshOwner()
      expect(store.getSnapshot().owner?.state).toBe(outcome === 'deny' ? 'denied' : 'expired')
      expect(store.getSnapshot().credentialValue).toBe('')
      expect(h.credentials.values.has('llm')).toBe(false)
      expect(store.getSnapshot().draft.repository).toBe('git@github.com:acme/memory.git')
      view = viewFor(store)
      expect(view.text()).toContain(
        outcome === 'deny'
          ? 'Owner denied this request. Nothing was changed.'
          : 'Owner confirmation expired. Start a new confirmation to try again.',
      )
    }

    // Approve a busy credential save; duplicate polling is ignored while applying, then success.
    let releaseWrite!: () => void
    h.credentials.writeGate = new Promise<void>((resolve) => {
      releaseWrite = resolve
    })
    store.beginCredentialEdit('llm')
    store.setCredentialValue('sentinel-journey-llm')
    await store.submitCredential()
    const llmOwner = store.getSnapshot().owner
    if (llmOwner === undefined) throw new Error('missing owner')
    const llmAttempts = h.credentials.writes.length
    h.broker.approve(llmOwner.requestId)
    const applying = store.refreshOwner()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(store.getSnapshot().owner?.state).toBe('applying')
    view = viewFor(store)
    expect(view.text()).toContain('Approved')
    expect(view.text()).toContain('Owner confirmed. Starting memory…')
    expect(view.text()).toContain('First start can take several minutes')
    expect(view.text()).not.toContain('This request expires after two minutes.')
    expect(view.text()).not.toContain('Open verification page')
    expect(view.button('Cancel approval').props.disabled as boolean).toBe(true)
    await store.refreshOwner()
    expect(h.credentials.writes.length).toBe(llmAttempts + 1)
    releaseWrite()
    await applying
    h.credentials.writeGate = undefined
    expect(store.getSnapshot().owner).toBeUndefined()
    expect(store.getSnapshot().credentialValue).toBe('')
    expect(h.credentials.values.get('llm')).toBe('sentinel-journey-llm')
    expect(viewFor(store).text()).not.toContain('sentinel-journey-llm')
    expect(viewFor(store).text()).toContain('The credential was saved.')

    // Write the missing Git credential, then Replace the existing LLM key with a fresh masked input.
    store.beginCredentialEdit('git')
    expect(store.getSnapshot().credentialEditMode).toBe('set')
    store.setCredentialValue('sentinel-journey-git')
    await store.submitCredential()
    const gitOwner = store.getSnapshot().owner
    if (gitOwner === undefined) throw new Error('missing git owner')
    h.broker.approve(gitOwner.requestId)
    await store.refreshOwner()
    expect(h.credentials.values.get('git')).toBe('sentinel-journey-git')
    store.beginCredentialEdit('llm')
    expect(store.getSnapshot().credentialEditMode).toBe('replace')
    expect(store.getSnapshot().credentialValue).toBe('')
    view = viewFor(store)
    expect(view.input('hs-credential-llm')?.props.value).toBe('')
    store.setCredentialValue('sentinel-journey-llm-2')
    await store.submitCredential()
    const replaceOwner = store.getSnapshot().owner
    if (replaceOwner === undefined) throw new Error('missing replace owner')
    expect(h.broker.beginCalls.at(-1)).toMatchObject({ credentialMode: 'replace' })
    h.broker.approve(replaceOwner.requestId)
    await store.refreshOwner()
    expect(h.credentials.values.get('llm')).toBe('sentinel-journey-llm-2')
    await store.closeCredentialDialog()
    expect(store.getSnapshot().credentialDialogOpen).toBe(false)
    expect(store.getSnapshot().step).toBe('credentials')

    // Continue to summary, fail initialization after approval: draft stays, proof cannot replay, memory remains closed.
    expect(await store.nextWizardStep()).toBe(true)
    expect(store.getSnapshot().step).toBe('summary')
    h.setInitializeResult({
      status: 'blocked',
      code: 'remote-unavailable' as never,
      reason: 'remote unavailable; no empty database was opened',
      created: false,
      restored: false,
    })
    await store.saveLocalOrBegin()
    const failedInitOwner = store.getSnapshot().owner
    if (failedInitOwner === undefined) throw new Error('missing init owner')
    expect(h.initializeCalls).toHaveLength(0)
    h.broker.approve(failedInitOwner.requestId)
    await store.refreshOwner()
    expect(h.initializeCalls).toHaveLength(1)
    expect(h.broker.records.get(failedInitOwner.requestId)?.consumed).toBe(true)
    expect(store.getSnapshot().wizardOpen).toBe(true)
    expect(store.getSnapshot().step).toBe('summary')
    expect(store.getSnapshot().draft.repository).toBe('git@github.com:acme/memory.git')
    expect(store.getSnapshot().status?.state).toBe('first-run')
    expect(store.getSnapshot().status?.ready).toBe(false)
    await expect(store.refreshOwner()).resolves.toBeUndefined()
    expect(h.initializeCalls).toHaveLength(1)
    await expect(
      api.consumeOwner(failedInitOwner.requestId, { operation: 'initialize' }),
    ).rejects.toMatchObject({ code: 'not-found' })
    view = viewFor(store)
    expect(view.text()).toContain('Memory was not initialized')
    expect(view.text()).toContain('git@github.com:acme/memory.git')

    // Existing generation restores after a fresh approved confirmation.
    h.setInitializeResult({
      status: 'ready',
      created: false,
      restored: true,
      generationId: 'snap-existing',
    })
    await store.saveLocalOrBegin()
    const restoreOwner = store.getSnapshot().owner
    if (restoreOwner === undefined) throw new Error('missing restore owner')
    expect(restoreOwner.requestId).not.toBe(failedInitOwner.requestId)
    h.broker.approve(restoreOwner.requestId)
    h.statusSource.snapshot = {
      state: 'ready',
      ready: true,
      health: 'healthy',
      writer: { nodeId: 'pc-1', generation: 1, ownershipMode: 'normal' },
      unpushedCount: 0,
    }
    await store.refreshOwner()
    expect(h.cluster?.writes).toHaveLength(2)
    expect(h.cluster?.entry).toMatchObject({
      revision: 2,
      value: {
        ...VALID_SETTINGS,
        remote: { url: 'git@github.com:acme/memory.git', branch: 'main' },
        backup: { scheduleMinutes: 15 },
      },
    })
    expect(store.getSnapshot().wizardOpen).toBe(false)
    expect(store.getSnapshot().status?.state).toBe('ready')
    expect(store.getSnapshot().status?.ready).toBe(true)
    expect(store.getSnapshot().notice?.text).toContain('Memory initialized and verified')
    expect(viewFor(store).text()).toContain('Cluster memory is ready')

    // Reconfigure: Back retains edits, Cancel restores saved values, approved Save keeps memory available.
    store.openWizard('edit')
    expect(store.getSnapshot().savedDraft).toEqual({
      repository: 'git@github.com:acme/memory.git',
      branch: 'main',
      scheduleMinutes: 15,
    })
    store.editDraft('branch', 'draft-branch')
    store.editDraft('scheduleMinutes', 60)
    await store.nextWizardStep()
    expect(store.getSnapshot().step).toBe('credentials')
    store.backWizardStep()
    expect(store.getSnapshot().draft.branch).toBe('draft-branch')
    expect(store.getSnapshot().draft.scheduleMinutes).toBe(60)
    store.backWizardStep()
    view = viewFor(store)
    ;(view.button('Cancel').props.onClick as () => void)()
    await store.closeWizard()
    expect(store.getSnapshot().wizardOpen).toBe(false)
    expect(store.getSnapshot().draft.branch).toBe('main')
    expect(store.getSnapshot().draft.scheduleMinutes).toBe(15)
    store.openWizard('edit')
    expect(store.getSnapshot().draft.branch).toBe('main')
    store.editDraft('branch', 'release-memory')
    await store.nextWizardStep()
    await store.nextWizardStep()
    expect(store.getSnapshot().step).toBe('summary')
    const revisionBefore = store.getSnapshot().status?.settingsRevision ?? 1
    await store.saveLocalOrBegin()
    const saveOwner = store.getSnapshot().owner
    if (saveOwner === undefined) throw new Error('missing save owner')
    h.broker.approve(saveOwner.requestId)
    await store.refreshOwner()
    expect(store.getSnapshot().wizardOpen).toBe(false)
    expect(store.getSnapshot().status?.state).toBe('ready')
    expect(store.getSnapshot().status?.ready).toBe(true)
    const savedView = await api.getStatus()
    expect(savedView.settingsRevision).toBe(revisionBefore + 1)
    expect(savedView.settings.remote.branch).toBe('release-memory')
    expect(h.cluster?.writes).toHaveLength(3)
    expect(viewFor(store).text()).toContain('Settings saved.')

    // Outage recovery: local backup queues without claiming remote durability; Check remote recovers.
    h.statusSource.snapshot = {
      state: 'outage',
      ready: false,
      backupDelayed: true,
      unpushedCount: 2,
      health: 'unavailable',
    }
    await store.refresh()
    expect(store.getSnapshot().status?.state).toBe('outage')
    await store.runRecovery('backup-local')
    expect(store.getSnapshot().notice?.text).toContain('queued')
    expect(store.getSnapshot().status?.state).toBe('outage')
    expect(store.getSnapshot().status?.ready).toBe(false)
    h.statusSource.checkRemote = async () => {
      h.statusSource.snapshot = { state: 'ready', ready: true, health: 'healthy', unpushedCount: 0 }
      return { ok: true }
    }
    await store.runRecovery('check-remote')
    expect(store.getSnapshot().notice?.text).toContain('Remote check completed')
    expect(store.getSnapshot().status?.state).toBe('ready')

    // Restore retry failure stays blocked; success recovers Ready only after Host verification.
    h.statusSource.snapshot = {
      state: 'restore-blocked',
      ready: false,
      stateReason: 'missing snapshot',
    }
    await store.refresh()
    h.statusSource.restoreResult = {
      ok: false,
      code: 'restore-failed',
      message: 'restore still failing',
    }
    await store.runRecovery('retry-restore')
    expect(store.getSnapshot().notice?.kind).toBe('error')
    expect(store.getSnapshot().status?.state).toBe('restore-blocked')
    expect(store.getSnapshot().status?.ready).toBe(false)
    h.statusSource.retryRestore = async () => {
      h.statusSource.snapshot = { state: 'ready', ready: true, health: 'healthy' }
      return { ok: true }
    }
    await store.runRecovery('retry-restore')
    expect(store.getSnapshot().notice?.text).toContain('Restore retry completed')
    expect(store.getSnapshot().status?.state).toBe('ready')

    // Non-owner becomes read-only: status visible, no mutations or owner requests.
    const beginsBefore = h.broker.beginCalls.length
    const writesBefore = h.cluster?.writes.length ?? 0
    h.authority.owner = false
    await store.refresh()
    expect(store.getSnapshot().status?.readOnly).toBe(true)
    store.openWizard('edit')
    expect(store.getSnapshot().wizardOpen).toBe(false)
    await store.runRecovery('backup-local')
    expect(h.broker.beginCalls).toHaveLength(beginsBefore)
    expect(h.cluster?.writes.length).toBe(writesBefore)
    expect(viewFor(store).text()).toContain('Read-only')
  })

  it('supports standalone local credentials and settings without a remote or cluster owner ceremony', async () => {
    const { h, store, api } = setup(true)
    await store.refresh()
    expect(store.getSnapshot().status).toMatchObject({
      state: 'standalone',
      ready: true,
      policy: 'standalone',
      readOnly: false,
    })
    store.openCredentialDialog()
    await store.refreshCredentials()
    store.beginCredentialEdit('llm')
    store.setCredentialValue('sentinel-standalone-llm')
    await store.submitCredential()
    expect(h.broker.beginCalls).toHaveLength(0)
    expect(h.credentials.values.get('llm')).toBe('sentinel-standalone-llm')
    expect(store.getSnapshot().credentialValue).toBe('')
    expect(store.getSnapshot().notice?.text).toContain('The credential was saved')
    store.beginCredentialEdit('git')
    store.setCredentialValue('sentinel-standalone-git')
    await store.submitCredential()
    expect(h.broker.beginCalls).toHaveLength(0)
    expect(h.credentials.values.get('git')).toBe('sentinel-standalone-git')
    expect(viewFor(store).text()).not.toContain('sentinel-standalone-llm')
    const saved = await api.saveStandaloneSettings({
      settings: {
        ...VALID_SETTINGS,
        remote: { url: null, branch: null },
        backup: { scheduleMinutes: 5 },
      } as never,
      expectedRevision: 0,
    })
    expect(saved).toMatchObject({
      revision: 1,
      initialized: true,
      settings: { remote: { url: null, branch: null }, backup: { scheduleMinutes: 5 } },
    })
    expect(h.broker.beginCalls).toHaveLength(0)
  })
})
