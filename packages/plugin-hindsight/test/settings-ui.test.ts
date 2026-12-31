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

import { captureFocusRestorer, openHindsightOwnerPage } from '../src/client/browser.ts'
import {
  activate,
  apply,
  CLIENT_ROUTES,
  CSS,
  credentialsComplete,
  type HindsightHostApi,
  HindsightSettingsPage,
  HindsightSettingsView,
  settingsDraftFromSaved,
  validateSettingsDraft,
} from '../src/client/index.tsx'
import { EN, NS, RU, registerLocale } from '../src/client/locale.ts'
import { createHindsightSettingsStore, type HindsightSettingsStore } from '../src/client/store.ts'
import { makeWorkflowHarness, VALID_SETTINGS } from './settings-harness.js'
import { createWorkflowClientApi } from './workflow-client-api.js'

const tempDirs: string[] = []

afterEach(() => {
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true })
  vi.unstubAllGlobals()
})

function tempDir(): string {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-hindsight-ui-'))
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
    'props' in value &&
    typeof (value as Element).props === 'object'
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

function actionsFor(store: HindsightSettingsStore) {
  return {
    retry: () => void store.refresh(),
    openWizard: (mode: 'setup' | 'edit') => store.openWizard(mode),
    editDraft: (field: 'repository' | 'branch' | 'scheduleMinutes', value: string | number) =>
      store.editDraft(field, value),
    nextStep: () => void store.nextWizardStep(),
    backStep: () => store.backWizardStep(),
    cancelWizard: () => store.closeWizard(),
    saveOrBegin: () => void store.saveLocalOrBegin(),
    retryOwner: () => void store.retryOwner(),
    cancelOwner: () => store.setOwnerDismissed(),
    cancelOwnerApproval: () => void store.cancelOwnerApproval(),
    openCredentials: () => store.openCredentialDialog(),
    closeCredentials: () => void store.closeCredentialDialog(),
    beginCredentialEdit: (kind: 'llm' | 'git') => store.beginCredentialEdit(kind),
    cancelCredentialEdit: () => store.cancelCredentialEdit(),
    setCredentialValue: (value: string) => store.setCredentialValue(value),
    submitCredential: () => void store.submitCredential(),
    runRecovery: (action: 'backup-local' | 'check-remote' | 'retry-restore') =>
      void store.runRecovery(action),
  }
}

function render(store: HindsightSettingsStore) {
  const tree = expand(
    HindsightSettingsView({ state: store.getSnapshot(), actions: actionsFor(store) }),
  )
  const button = (label: string): Element => {
    const found = findAll(
      tree,
      (element) => element.type === 'button' && textOf(element) === label,
    )[0]
    if (found === undefined) {
      throw new Error(`button not found: ${label}; text=${textOf(tree)}`)
    }
    return found
  }
  const maybeButton = (label: string): Element | undefined =>
    findAll(tree, (element) => element.type === 'button' && textOf(element) === label)[0]
  const input = (id: string): Element | undefined =>
    findAll(
      tree,
      (element) =>
        (element.type === 'input' || element.type === 'select') && element.props.id === id,
    )[0]
  return {
    tree,
    button,
    maybeButton,
    input,
    text: () => textOf(tree),
    buttons: () => findAll(tree, (element) => element.type === 'button'),
    all: (predicate: (element: Element) => boolean) => findAll(tree, predicate),
  }
}

function makeUiHarness(
  options: {
    standalone?: boolean
    owner?: boolean
    openPage?: (url: string) => { opened: boolean; reason?: string }
  } = {},
) {
  const h = makeWorkflowHarness(tempDir(), {
    standalone: options.standalone === true,
    owner: options.owner ?? true,
  })
  const api = createWorkflowClientApi(h.workflow)
  const openedUrls: string[] = []
  const store = createHindsightSettingsStore(api, {
    pollIntervalMs: 0,
    openPage:
      options.openPage ??
      ((url) => {
        openedUrls.push(url)
        return { opened: true }
      }),
  })
  return { ...h, api, store, openedUrls }
}

describe('Hindsight Settings client section', () => {
  it('registers the localized hindsight-memory section independently of Remote Agents', () => {
    const registered: Array<{ options: Record<string, unknown>; component: unknown }> = []
    const localeRegistrations: Array<{
      ns: string
      locale: string
      dictionary: Record<string, string>
    }> = []
    const disposers: Array<() => void> = []
    const slots = {
      inject(_key: string, callback: () => () => void) {
        const dispose = callback()
        disposers.push(dispose)
        return dispose
      },
      register(options: Record<string, unknown>, component: unknown) {
        registered.push({ options, component })
        return () => undefined
      },
    }
    const locale = {
      register(ns: string, localeName: string, dictionary: Record<string, string>) {
        localeRegistrations.push({ ns, locale: localeName, dictionary })
        return () => undefined
      },
    }
    const ctx = {
      get(name: string) {
        if (name === 'slots') return slots
        if (name === 'locale') return locale
        return undefined
      },
      effect(callback: () => (() => void) | undefined) {
        const dispose = callback()
        if (typeof dispose === 'function') disposers.push(dispose)
        return dispose
      },
    }
    const h = makeWorkflowHarness(tempDir())
    const store = activate(ctx, {
      api: createWorkflowClientApi(h.workflow),
      storeOptions: { pollIntervalMs: 0, openPage: () => ({ opened: true }) },
    })
    expect(store).toBeDefined()
    const section = registered.find(
      (entry) =>
        entry.options.id === 'hindsight-memory' && entry.options.name === 'settings.section',
    )
    if (section === undefined) throw new Error('missing Hindsight settings section registration')
    expect(section.options).toMatchObject({
      name: 'settings.section',
      id: 'hindsight-memory',
      order: 220,
      locale: NS,
    })
    expect((section.options.label as () => string)()).toBe('Hindsight memory')
    expect(registered.some((entry) => entry.options.name === 'settings.section.icon')).toBe(true)
    expect(localeRegistrations.map((entry) => entry.locale).sort()).toEqual(['en', 'ru'])
    expect(localeRegistrations.every((entry) => entry.ns === NS)).toBe(true)
    expect(EN['Hindsight memory']).toBe('Hindsight memory')
    expect(RU['Hindsight memory']).toBe('Память Hindsight')
    expect(typeof HindsightSettingsPage).toBe('function')
    expect(typeof apply).toBe('function')
    for (const dispose of disposers) dispose()
    void registerLocale
  })

  it('validates every repository form and rejects credential-bearing or local values while preserving the draft', () => {
    expect(
      validateSettingsDraft({
        repository: 'https://github.com/acme/memory.git',
        branch: 'main',
        scheduleMinutes: 5,
      }),
    ).toEqual({})
    for (const url of [
      'https://github.com/acme/memory.git',
      'ssh://git@github.com/acme/memory.git',
      'git@github.com:acme/memory.git',
    ]) {
      expect(
        validateSettingsDraft({ repository: url, branch: 'feature/memory', scheduleMinutes: 15 }),
      ).toEqual({})
    }
    for (const url of [
      '',
      'http://github.com/acme/memory.git',
      'file:///' + ['C', ':', '/memory.git'].join(''),
      ['C', ':', '\\', 'memory'].join(''),
      'ssh://git:password@github.com/acme/memory.git',
      'https://owner:password@github.com/acme/memory.git?token=query-token#fragment',
      'https://github.com/acme/memory.git?token=query-token',
      'https://github.com/acme/memory.git#fragment',
    ]) {
      const errors = validateSettingsDraft({ repository: url, branch: 'main', scheduleMinutes: 5 })
      expect(errors.repository, url).toBeDefined()
    }
    expect(
      validateSettingsDraft({
        repository: 'git@github.com:acme/memory.git',
        branch: 'bad branch',
        scheduleMinutes: 5,
      }).branch,
    ).toBeDefined()
    expect(
      validateSettingsDraft({
        repository: 'git@github.com:acme/memory.git',
        branch: 'main',
        scheduleMinutes: 30,
      }).schedule,
    ).toBeDefined()
    expect(
      credentialsComplete({
        llm: { configured: true, writable: true },
        git: { configured: false, writable: true },
      }),
    ).toBe(false)
    const saved = settingsDraftFromSaved({
      ...VALID_SETTINGS,
      schemaVersion: 1,
      enabled: true,
      remote: { url: 'https://github.com/acme/memory.git', branch: 'main' },
    } as never)
    expect(saved).toEqual({
      repository: 'https://github.com/acme/memory.git',
      branch: 'main',
      scheduleMinutes: 15,
    })
  })

  it('renders loading, unavailable, first-run, ready, outage, restore-blocked, standalone and read-only states', async () => {
    const loadingApi = {
      ...createWorkflowClientApi(makeWorkflowHarness(tempDir()).workflow),
      getStatus: () => new Promise<never>(() => undefined),
    }
    const loadingStore = createHindsightSettingsStore(loadingApi, {
      pollIntervalMs: 0,
      openPage: () => ({ opened: true }),
    })
    loadingStore.start()
    const loading = render(loadingStore)
    expect(loading.text()).toContain('Checking memory status…')
    expect(loading.text()).not.toContain('Cluster memory is ready')

    const failingStore = createHindsightSettingsStore(
      {
        ...loadingApi,
        getStatus: async () => {
          throw new Error('host unreachable')
        },
      },
      { pollIntervalMs: 0, openPage: () => ({ opened: true }) },
    )
    await failingStore.refresh()
    const unavailable = render(failingStore)
    expect(unavailable.text()).toContain('Memory status is unavailable')
    expect(unavailable.maybeButton('Retry')).toBeDefined()

    const h = makeUiHarness()
    await h.store.refresh()
    const ready = render(h.store)
    expect(ready.text()).toContain('Cluster memory is ready')
    expect(ready.text()).toContain('Full backup contents')
    expect(ready.text()).toContain('Two-voter failover note')
    expect(ready.maybeButton('Back up now')).toBeDefined()
    expect(ready.maybeButton('Reconfigure')).toBeDefined()
    expect(ready.maybeButton('Open credentials')).toBeDefined()

    if (h.cluster !== undefined) h.cluster.entry = undefined
    await h.store.refresh()
    const firstRun = render(h.store)
    expect(firstRun.text()).toContain('Not set up')
    expect(firstRun.text()).toContain('Set up cluster memory')
    expect(firstRun.text()).toContain('Existing memory on other PCs is not merged automatically.')
    firstRun.button('Set up cluster memory').props.onClick as () => void
    await (firstRun.button('Set up cluster memory').props.onClick as () => void)()
    expect(h.store.getSnapshot().wizardOpen).toBe(true)
    expect(h.store.getSnapshot().step).toBe('repository')
    h.store.closeWizard()
    if (h.cluster !== undefined) {
      h.cluster.entry = {
        namespace: 'hindsight-memory',
        schemaVersion: 1,
        value: VALID_SETTINGS,
        revision: 1,
        updatedAt: 1000,
        updatedBy: 'pc-1',
        proofId: 'initial-proof',
      }
    }

    h.statusSource.snapshot = {
      state: 'outage',
      ready: false,
      backupDelayed: true,
      unpushedCount: 2,
    }
    await h.store.refresh()
    const outage = render(h.store)
    expect(outage.text()).toContain('Backup delayed')
    expect(outage.text()).toContain('Check remote now')
    expect(outage.text()).toContain('Back up locally now')

    h.statusSource.snapshot = {
      state: 'restore-blocked',
      ready: false,
      stateReason: 'missing snapshot',
    }
    await h.store.refresh()
    const blocked = render(h.store)
    expect(blocked.text()).toContain('Restore blocked')
    expect(blocked.text()).toContain('No empty database was opened.')
    expect(blocked.maybeButton('Retry restore')).toBeDefined()
    expect(blocked.maybeButton('Review settings')).toBeDefined()

    h.authority.owner = false
    h.statusSource.snapshot = { state: 'ready', ready: true, health: 'healthy' }
    await h.store.refresh()
    const readOnly = render(h.store)
    expect(readOnly.text()).toContain('Read-only')
    expect(readOnly.text()).toContain('Only the owner can change cluster memory settings.')
    expect(readOnly.button('Back up now').props.disabled as boolean).toBe(true)
    expect(readOnly.button('Reconfigure').props.disabled as boolean).toBe(true)

    const standalone = makeUiHarness({ standalone: true })
    await standalone.store.refresh()
    const standaloneView = render(standalone.store)
    expect(standaloneView.text()).toContain('Local memory is ready')
    expect(standaloneView.text()).toContain('without a backup remote')
    expect(standaloneView.text()).not.toContain('Set up cluster memory')
  })

  it('keeps invalid repository values on step one, blocks Continue without credentials and separates Back from Cancel', async () => {
    const h = makeUiHarness()
    if (h.cluster !== undefined) h.cluster.entry = undefined
    await h.store.refresh()
    h.store.openWizard('setup')
    await h.store.refreshCredentials()
    render(h.store)
    const store = h.store
    store.editDraft('repository', 'http://github.com/acme/memory.git?token=query-token')
    store.editDraft('branch', 'bad branch')
    let view = render(store)
    expect(view.input('hs-repository')?.props.value).toBe(
      'http://github.com/acme/memory.git?token=query-token',
    )
    await (view.button('Continue').props.onClick as () => Promise<void> | void)()
    // Wait for nextWizardStep validation to settle.
    await Promise.resolve()
    view = render(store)
    expect(store.getSnapshot().step).toBe('repository')
    expect(view.text()).toContain('Repository URL must be a valid')
    expect(view.text()).toContain('Branch name is invalid.')
    expect(view.input('hs-repository')?.props.value).toBe(
      'http://github.com/acme/memory.git?token=query-token',
    )
    expect(h.broker.beginCalls).toHaveLength(0)

    store.editDraft('repository', 'git@github.com:acme/memory.git')
    store.editDraft('branch', 'cluster-memory')
    store.editDraft('scheduleMinutes', '60')
    await store.nextWizardStep()
    expect(store.getSnapshot().step).toBe('credentials')
    view = render(store)
    expect(view.button('Continue').props.disabled as boolean).toBe(true)
    expect(view.text()).toContain('Continue is disabled until both credentials are configured.')

    h.credentials.values.set('llm', 'stored-llm')
    h.credentials.values.set('git', 'stored-git')
    await store.refreshCredentials()
    view = render(store)
    expect(view.button('Continue').props.disabled as boolean).toBe(false)
    await (view.button('Continue').props.onClick as () => Promise<void> | void)()
    await Promise.resolve()
    expect(store.getSnapshot().step).toBe('summary')
    view = render(store)
    expect(view.text()).toContain('Initialize memory')
    expect(view.text()).toContain('git@github.com:acme/memory.git')
    expect(view.text()).toContain('Every 60 minutes')
    view.button('Back').props.onClick as () => void
    ;(view.button('Back').props.onClick as () => void)()
    expect(store.getSnapshot().step).toBe('credentials')
    expect(store.getSnapshot().draft.branch).toBe('cluster-memory')
    ;(render(store).button('Back').props.onClick as () => void)()
    expect(store.getSnapshot().step).toBe('repository')
    expect(store.getSnapshot().draft.branch).toBe('cluster-memory')
    ;(render(store).button('Cancel').props.onClick as () => void)()
    expect(store.getSnapshot().wizardOpen).toBe(false)
    expect(store.getSnapshot().draft.repository).toBe('')
    expect(store.getSnapshot().draft.branch).toBe('main')
    store.openWizard('setup')
    expect(store.getSnapshot().draft.repository).toBe('')
    expect(store.getSnapshot().draft.branch).toBe('main')
  })

  it('handles masked write-only credentials, owner waiting/approval, denial/expiry/cancel and burned proof failures', async () => {
    const h = makeUiHarness()
    await h.store.refresh()
    h.store.openCredentialDialog()
    await h.store.refreshCredentials()
    let view = render(h.store)
    expect(view.text()).toContain('DeepSeek API key')
    expect(view.text()).toContain('Git access')
    expect(
      view.all((element) => element.type === 'dialog' || element.props.role === 'dialog'),
    ).toHaveLength(1)
    // Missing row uses Save, opens an empty masked input.
    const saveButtons = view.buttons().filter((button) => textOf(button) === 'Save')
    expect(saveButtons).toHaveLength(2)
    if (saveButtons[0] === undefined) throw new Error('missing Save button')
    ;(saveButtons[0].props.onClick as () => void)()
    view = render(h.store)
    const credentialInput = view.input('hs-credential-llm')
    expect(credentialInput?.props).toMatchObject({
      type: 'password',
      autoComplete: 'new-password',
      value: '',
    })
    const errorId = credentialInput?.props['aria-describedby']
    expect(errorId).toBeUndefined()
    // Blank submit stays in the dialog, shows inline error and does not create an owner request.
    h.store.setCredentialValue('   ')
    await h.store.submitCredential()
    view = render(h.store)
    expect(view.text()).toContain('Credential value is required.')
    expect(view.input('hs-credential-llm')?.props.value).toBe('   ')
    expect(view.input('hs-credential-llm')?.props['aria-describedby']).toBe(
      'hs-credential-error-llm',
    )
    expect(h.broker.beginCalls).toHaveLength(0)

    // Enter submits a valid value; owner confirmation waits before any store write.
    h.store.setCredentialValue('sentinel-ui-secret')
    view = render(h.store)
    const keyDown = view.input('hs-credential-llm')?.props.onKeyDown as (event: {
      key: string
      preventDefault: () => void
    }) => void
    const preventDefault = vi.fn()
    keyDown({ key: 'Enter', preventDefault })
    expect(preventDefault).toHaveBeenCalled()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(h.credentials.values.has('llm')).toBe(false)
    expect(h.broker.beginCalls).toHaveLength(1)
    expect(h.broker.beginCalls[0]).toMatchObject({
      action: 'hindsight.credential.write',
      credentialKind: 'llm',
      credentialMode: 'set',
      revision: 1,
    })
    expect(JSON.stringify(h.broker.beginCalls)).not.toContain('sentinel-ui-secret')
    expect(h.openedUrls).toHaveLength(1)
    view = render(h.store)
    expect(view.text()).toContain('Owner confirmation')
    expect(view.text()).toContain('Waiting for owner approval…')
    expect(view.text()).toContain('This request expires after two minutes.')
    expect(view.text()).not.toContain('sentinel-ui-secret')
    expect(view.input('hs-credential-llm')?.props.value).toBe('sentinel-ui-secret')
    const ownerDialog = view.all((element) => element.props.role === 'dialog')[0]
    expect(ownerDialog?.props).toMatchObject({ 'aria-modal': 'true' })

    // Cancel returns to the credential dialog, clears the secret draft and makes no write.
    await h.store.cancelOwnerApproval()
    view = render(h.store)
    expect(h.store.getSnapshot().owner).toBeUndefined()
    expect(h.store.getSnapshot().credentialValue).toBe('')
    expect(h.store.getSnapshot().credentialEditKind).toBeUndefined()
    expect(h.credentials.values.has('llm')).toBe(false)
    expect(view.text()).toContain('Owner confirmation was cancelled. Nothing was changed.')

    // Owner denial leaves status unchanged and clears the secret draft.
    h.store.beginCredentialEdit('llm')
    h.store.setCredentialValue('sentinel-ui-secret')
    await h.store.submitCredential()
    const deniedOwner = h.store.getSnapshot().owner
    if (deniedOwner === undefined) throw new Error('missing owner')
    h.broker.deny(deniedOwner.requestId)
    await h.store.refreshOwner()
    expect(h.store.getSnapshot().credentialValue).toBe('')
    expect(h.store.getSnapshot().credentialError?.message).toContain('Owner denied')
    expect(h.credentials.values.has('llm')).toBe(false)

    // Start a fresh ceremony, approve it and verify only the masked input is cleared after success.
    h.store.beginCredentialEdit('llm')
    h.store.setCredentialValue('sentinel-ui-secret')
    await h.store.submitCredential()
    const approvedOwner = h.store.getSnapshot().owner
    if (approvedOwner === undefined) throw new Error('missing owner')
    h.broker.approve(approvedOwner.requestId)
    await h.store.refreshOwner()
    expect(h.credentials.values.get('llm')).toBe('sentinel-ui-secret')
    expect(h.store.getSnapshot().credentialValue).toBe('')
    expect(h.store.getSnapshot().owner).toBeUndefined()
    view = render(h.store)
    expect(view.text()).toContain('The credential was saved.')
    expect(view.text()).not.toContain('sentinel-ui-secret')

    // Expiry clears the credential draft and offers Try again without any write.
    h.store.beginCredentialEdit('git')
    h.store.setCredentialValue('sentinel-ui-git-secret')
    await h.store.submitCredential()
    const expiringOwner = h.store.getSnapshot().owner
    if (expiringOwner === undefined) throw new Error('missing owner')
    h.broker.expire(expiringOwner.requestId)
    await h.store.refreshOwner()
    expect(h.store.getSnapshot().credentialValue).toBe('')
    expect(h.store.getSnapshot().owner?.state).toBe('expired')
    expect(h.credentials.values.has('git')).toBe(false)
    view = render(h.store)
    expect(view.text()).toContain(
      'Owner confirmation expired. Start a new confirmation to try again.',
    )
    expect(view.maybeButton('Try again')).toBeDefined()

    // Store failure after approval burns the proof and keeps the masked draft only in the open dialog.
    h.credentials.failWrite = true
    h.store.beginCredentialEdit('git')
    h.store.setCredentialValue('sentinel-ui-git-secret')
    await h.store.submitCredential()
    const failingOwner = h.store.getSnapshot().owner
    if (failingOwner === undefined) throw new Error('missing owner')
    h.broker.approve(failingOwner.requestId)
    await h.store.refreshOwner()
    expect(h.broker.records.get(failingOwner.requestId)?.consumed).toBe(true)
    expect(h.credentials.values.has('git')).toBe(false)
    expect(h.store.getSnapshot().credentialValue).toBe('sentinel-ui-git-secret')
    view = render(h.store)
    expect(view.text()).toContain('The credential store could not save the value')
    expect(view.input('hs-credential-git')?.props.value).toBe('sentinel-ui-git-secret')
    await h.store.closeCredentialDialog()
    expect(h.store.getSnapshot().credentialValue).toBe('')
    expect(h.store.getSnapshot().credentialDialogOpen).toBe(false)
  })

  it('runs recovery actions with busy duplicate suppression and keeps local backup non-durable', async () => {
    const h = makeUiHarness()
    h.statusSource.snapshot = {
      state: 'outage',
      ready: false,
      backupDelayed: true,
      unpushedCount: 2,
      health: 'unavailable',
    }
    await h.store.refresh()
    let release!: () => void
    h.statusSource.backupGate = new Promise<void>((resolve) => {
      release = resolve
    })
    let view = render(h.store)
    await (view.button('Back up locally now').props.onClick as () => Promise<void> | void)()
    await Promise.resolve()
    view = render(h.store)
    expect(view.text()).toContain('Local backup is queued…')
    expect(view.button('Local backup is queued…').props.disabled as boolean).toBe(true)
    expect(view.button('Check remote now').props.disabled as boolean).toBe(true)
    await h.store.runRecovery('backup-local')
    expect(h.statusSource.backupCalls).toBe(1)
    release()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(h.store.getSnapshot().recoveryBusy).toBeUndefined()
    view = render(h.store)
    expect(view.text()).toContain('Backup delayed')
    expect(view.text()).toContain(
      'Local backup queued. It will publish when the remote is available.',
    )
    expect(view.text()).not.toContain('Cluster memory is ready')
    await h.store.runRecovery('check-remote')
    expect(h.statusSource.checkCalls).toBe(1)
  })

  it('states the owner boundary for cluster credentials and renders a wizard error once', async () => {
    const cluster = makeUiHarness()
    await cluster.store.refresh()
    cluster.store.openCredentialDialog()
    let view = render(cluster.store)
    expect(view.text()).toContain(
      'Saving or replacing a cluster credential requires owner approval.',
    )
    expect(view.text()).not.toContain('Standalone local settings do not require owner approval.')
    await cluster.store.closeCredentialDialog()

    const standalone = makeUiHarness({ standalone: true })
    await standalone.store.refresh()
    standalone.store.openCredentialDialog()
    view = render(standalone.store)
    expect(view.text()).toContain('Standalone local settings do not require owner approval.')
    expect(view.text()).not.toContain(
      'Saving or replacing a cluster credential requires owner approval.',
    )

    const base = cluster.store.getSnapshot()
    const message = 'Settings could not be saved. Your draft was kept.'
    const tree = expand(
      HindsightSettingsView({
        state: {
          ...base,
          wizardOpen: true,
          wizardError: { code: 'failed', message },
          notice: { kind: 'error', text: message },
        },
      }),
    )
    expect(textOf(tree).split(message)).toHaveLength(2)
  })

  it('has accessible dialogs, labels, live regions, keyboard/focus helpers, narrow layout and reduced motion contracts', () => {
    for (const focusClass of [
      ':focus-visible',
      '@media (max-width: 720px)',
      'flex-direction: column',
      'width: 100%',
      '@media (prefers-reduced-motion: reduce)',
      '.hs-spinner { animation: none',
      '--dsw-alias-',
      '.hs-sr',
    ]) {
      expect(CSS).toContain(focusClass)
    }
    const focus = vi.fn()
    const restorer = captureFocusRestorer({ activeElement: { focus } } as unknown as Document)
    restorer.restore()
    expect(focus).toHaveBeenCalledTimes(1)
    const windowImpl = { open: vi.fn(() => null) }
    expect(openHindsightOwnerPage('https://example.test/owner', windowImpl)).toMatchObject({
      opened: false,
    })
    expect(windowImpl.open).toHaveBeenCalledWith(
      'https://example.test/owner',
      '_blank',
      'noopener,noreferrer',
    )

    const h = makeUiHarness()
    const tree = expand(HindsightSettingsView({ state: h.store.getSnapshot() }))
    const live = findAll(
      tree,
      (element) => element.props.role === 'status' && element.props['aria-live'] === 'polite',
    )
    expect(live.length).toBeGreaterThan(0)
    expect(CLIENT_ROUTES.status.startsWith('/plugins/dsh-studio-hindsight/')).toBe(true)
    // Page wrapper is exported and uses real focus restoration around dialog controls.
    expect(typeof HindsightSettingsPage).toBe('function')
    expect((h.api as HindsightHostApi).getStatus).toBeTypeOf('function')
  })
})
