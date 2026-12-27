/**
 * Dependencies Client half: one session-scoped right-sidebar tab. The client
 * registration starts the once-per-run check; the tab body shares it and hands
 * one `/openspec-explore` prompt to the live session. No pin is written and
 * nothing is installed from here.
 */

import type { ReactNode } from 'react'
import { useSyncExternalStore } from 'react'
import { validVersionText } from '../host/version.ts'
import {
  type ComposerHandoff,
  createHandoff,
  createHandoffSource,
  type HandoffSource,
} from './handoff.ts'
import { DependenciesView, type Translate } from './page.tsx'
import { createDependenciesStore, type DependenciesStore, type SnapshotRequest } from './store.ts'

/** Client services the tab needs; a host without the right-sidebar stays inert. */
export const inject = ['sidebarRightTabs', 'slots', 'locale']

/** The panel id shared by the tab type and its body slot. */
export const DEPENDENCIES_ID = '@dsh-studio/plugin-dependencies/panel'

/** The tab kind and root address the guide, the command, and `canOpen` use. */
export const DEPENDENCIES_KIND = 'dependencies'
export const ROOT_ADDRESS = 'sidebar://dependencies'

/** Document-relative list route; relative so the Web and desktop shells agree. */
const LIST_PATH = 'api/plugins/dsh-studio-dependencies/list'

const NS = 'dsh-studio-dependencies'

/** The English dictionary; exported so the locale test can assert the keys. */
export const EN: Record<string, string> = {
  title: 'Dependencies',
  purpose: 'Every third-party upstream this setup pins, and the newest release upstream publishes.',
  'guide.title': 'Dependencies',
  'guide.description':
    'Upstream pins, the newest release, and the Environment that runs this setup.',
  'meta.noCheck': 'No check has run in this application run.',
  'meta.checked': 'Checked {time}',
  'meta.updateOne': '1 update',
  'meta.updates': '{count} updates',
  'meta.uncheckedOne': "1 couldn't be checked",
  'meta.unchecked': "{count} couldn't be checked",
  'meta.previous': 'Previous successful check: {time}',
  'action.check': 'Check now',
  'action.checking': 'Checking…',
  'action.retry': 'Retry check',
  'table.selectAll': 'Select all updates',
  'table.name': 'Dependency',
  'table.usedBy': 'Used by',
  'table.current': 'Current',
  'table.latest': 'Latest',
  'group.updatesReady': 'Updates available',
  'group.upToDate': 'Up to date',
  'group.needsAttention': 'Needs attention',
  'group.couldNotCheck': 'Could not check',
  'state.current': 'Current',
  'state.update': 'Update',
  'state.decision': 'Needs decision',
  'state.unpinned': 'Not pinned',
  'state.installed': 'Installed',
  'state.notInstalled': 'Not installed',
  'state.needsAttention': 'Needs attention',
  'state.couldNotCheck': "Couldn't check",
  'state.loading': 'Checking the declared source for each row.',
  'state.loadingNext': 'The first check runs automatically; no action is needed.',
  'state.rechecking':
    'Checking now. The rows below are from the last completed check; each row updates as the check finishes.',
  'state.partialOne': 'Could not check 1 row. Retry when its source is reachable.',
  'state.partial': 'Could not check {count} rows. Retry when their sources are reachable.',
  'state.error': 'The dependency check could not run.',
  'state.empty': 'No dependencies are recorded in this bundle.',
  'state.emptyNext':
    'The inventory is validated at release time; if this is unexpected, reinstall the bundle.',
  'state.degraded':
    'Every source could not be reached. The affected rows are unknown; retry the check.',
  'state.attemptFailed':
    'The latest attempt did not complete; affected rows report could not check.',
  'row.select': 'Select {name} for the update prompt',
  'row.latestUnavailable': 'Unavailable',
  'row.pre': 'Pre',
  'row.preTitle': 'The newest release is a prerelease because no stable release exists.',
  'row.assess': 'Ask about the newer release',
  'presence.installed': 'installed',
  'presence.installedAt': 'installed at {path}',
  'presence.notInstalled': 'not installed',
  'presence.unknown': 'could not check',
  'reason.range': 'reported in the Environment, not updated here',
  'reason.presence': 'reported in the Environment, not selected',
  'reason.current': 'it has no target',
  'reason.decision': 'a decision is required before it can be selected',
  'reason.unknown': 'the row could not be checked',
  'reason.unpinned': 'no version is pinned',
  'reason.notInstalled': 'the command is not installed',
  'reason.needsAttention': 'the running runtime is outside the supported window',
  'reason.notSelectable': 'its shape or state does not enter the prompt',
  'reason.noCheck': 'Run the check first.',
  'reason.checking': 'Wait for the check to finish.',
  'reason.noSelection': 'Select at least one update.',
  'detail.result': 'Check result',
  'detail.usedBy': 'Used by',
  'detail.owner': 'Pin owner',
  'detail.package': 'Package or repository',
  'detail.presence': 'Machine',
  'detail.refresh': 'Refresh',
  'detail.refreshUnavailable': 'No concrete command: the check produced no target.',
  'detail.followUp': 'Then',
  'detail.release': 'Release',
  'detail.risk': 'Risk',
  'class.script': 'script',
  'class.edit': 'edit',
  'class.machine': 'machine',
  'env.title': 'Environment',
  'env.note': 'reported, not updated · {count} missing',
  'env.running': 'running {version}',
  'env.window': 'window {range}',
  'env.presencePath': 'presence · found at {path}',
  'env.presenceFound': 'presence · found on this machine',
  'env.presenceAbsent': 'presence · not found at the declared locations',
  'env.presenceUnknown': 'presence · could not check the declared locations',
  'env.runtime': 'runtime {version} · {source}',
  'env.runtimeManaged': 'plugin-managed',
  'env.runtimeExternal': 'external override',
  'env.runtimeWarning': 'update warning',
  'prompt.title': 'Prompt',
  'prompt.preview': 'Preview prompt',
  'prompt.hide': 'Hide prompt',
  'prompt.copy': 'Copy',
  'prompt.empty': 'Select at least one update to generate the prompt.',
  'footer.selected': '{selected} of {total} selected',
  'footer.note': 'Nothing is installed from here.',
  'notice.copied': 'The prompt was copied to the clipboard.',
  'notice.copyUnavailable':
    'The clipboard is not available in this host; select the prompt text and copy it.',
  'notice.assessUnavailable': 'This release cannot be assessed: its version is not display-safe.',
  'notice.assessWritten': 'The assessment request was added to the composer.',
  'handoff.added':
    'Prompt added to the composer — review and send it. Nothing was installed; the release still has to be installed before a row turns current.',
}

interface ClientContext {
  get(name: string): unknown
  effect(callback: () => () => void): () => void
  inject?(deps: readonly string[], callback: (ctx: ClientContext) => void): () => void
}

interface TabsFace {
  register(definition: object): () => void
}

interface SlotsFace {
  inject(key: string, callback: () => () => void): () => void
  register(options: object, component: (props: TabBodyProps) => ReactNode): () => void
}

interface SidebarRightFace {
  openResource(address: string): void
}

interface ShortcutsFace {
  register(command: {
    readonly id: string
    readonly label: () => string
    readonly aliases: readonly string[]
    readonly defaults: Readonly<Record<string, never>>
    readonly regions: readonly string[]
    readonly modals: readonly string[]
    resolve: () =>
      | { readonly status: 'handled'; run: () => void }
      | { readonly status: 'blocked'; reason: string }
      | { readonly status: 'pass' }
  }): () => void
}

interface LocaleFace {
  register(namespace: string, locale: string, dictionary: Record<string, string>): () => void
  bind(namespace: string): Translate
}

/** Framework props a session-scoped tab body receives. */
export interface TabBodyProps {
  readonly t?: Translate
  readonly sessionId: string
}

interface ModulesFace {
  manifest?: { release?: { version?: unknown } }
}

/** The running DSH release from the client boot graph, when the host publishes one. */
export function runningRuntimeVersion(ctx: ClientContext): string | undefined {
  const modules = ctx.get('modules') as ModulesFace | undefined
  const version = modules?.manifest?.release?.version
  return typeof version === 'string' && validVersionText(version) ? version : undefined
}

function defaultRequest(ctx: ClientContext): SnapshotRequest {
  return async (refresh) => {
    const query = new URLSearchParams()
    if (refresh) query.set('refresh', '1')
    const runtime = runningRuntimeVersion(ctx)
    if (runtime !== undefined) query.set('dsh', runtime)
    const search = query.toString()
    const suffix = search === '' ? '' : `?${search}`
    const response = await fetch(`${LIST_PATH}${suffix}`, {
      headers: { accept: 'application/json' },
    })
    if (!response.ok) {
      throw new Error(`The dependency check failed (HTTP ${String(response.status)}).`)
    }
    return (await response.json()) as unknown
  }
}

/**
 * The tab body over the shared store and availability source. It re-renders
 * from `useSyncExternalStore`; selection and the prompt preview stay component
 * state, so closing the tab resets them to the default all-updates selection.
 */
export function createTabBody(
  store: DependenciesStore,
  handoff: ComposerHandoff,
  source: HandoffSource,
  locale: LocaleFace,
): (props: TabBodyProps) => ReactNode {
  return function DependenciesTab(props) {
    const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot)
    const availability = useSyncExternalStore(source.subscribe, source.getSnapshot)
    const t = props.t ?? locale.bind(NS)
    return (
      <DependenciesView
        t={t}
        snapshot={snapshot}
        availability={availability}
        handoff={handoff}
        onCheck={() => {
          void store.refresh()
        }}
      />
    )
  }
}

/** The shortcut command id the guide entry advertises. */
export const PANEL_COMMAND_ID = 'dependencies.panel'

/** Panel services; the tab and command registration waits for them through `ctx.inject`. */
const PANEL_SERVICES = ['sidebarRightTabs', 'slots', 'locale', 'sidebarRight', 'shortcuts']

/**
 * Start the once-per-run check and, once the right-sidebar services exist,
 * register the locale, the command, the tab type, the guide card, and the body.
 * @param ctx - the client plugin context.
 * @param options - the request seam used by tests.
 */
export function activate(
  ctx: ClientContext,
  options: { readonly request?: SnapshotRequest } = {},
): void {
  // The check starts at activation, before a panel appears, so a profile that
  // cannot mount the tab still collects its snapshot.
  const store = createDependenciesStore(options.request ?? defaultRequest(ctx))
  void store.load()

  const registerPanel = (scope: ClientContext): void => {
    const tabs = scope.get('sidebarRightTabs') as TabsFace | undefined
    const slots = scope.get('slots') as SlotsFace | undefined
    const locale = scope.get('locale') as LocaleFace | undefined
    const sidebarRight = scope.get('sidebarRight') as SidebarRightFace | undefined
    const shortcuts = scope.get('shortcuts') as ShortcutsFace | undefined
    if (tabs === undefined || slots === undefined || locale === undefined) return

    scope.effect(() => locale.register(NS, 'en', EN))
    const handoff = createHandoff(scope)
    const handoffSource = createHandoffSource(scope, handoff)
    scope.effect(() => () => {
      handoffSource.dispose()
    })

    const t = locale.bind(NS)
    if (sidebarRight !== undefined && shortcuts !== undefined) {
      scope.effect(() =>
        shortcuts.register({
          id: PANEL_COMMAND_ID,
          label: () => t('guide.title'),
          aliases: [t('title')],
          defaults: {},
          regions: ['page', 'editable', 'terminal'],
          modals: [],
          resolve: () => ({
            status: 'handled',
            run: () => {
              sidebarRight.openResource(ROOT_ADDRESS)
            },
          }),
        }),
      )
    }
    scope.effect(() =>
      tabs.register({
        id: DEPENDENCIES_ID,
        kind: DEPENDENCIES_KIND,
        patterns: [ROOT_ADDRESS],
        priority: 'extension',
        canOpen: (address: string) => address === ROOT_ADDRESS,
        title: () => t('title'),
        guide: [
          {
            id: 'open',
            commandId: PANEL_COMMAND_ID,
            order: 10,
            title: () => t('guide.title'),
            description: () => t('guide.description'),
          },
        ],
      }),
    )

    const Body = createTabBody(store, handoff, handoffSource, locale)
    scope.effect(() =>
      slots.inject('sidebar.right.pane.tab', () =>
        slots.register({ name: 'sidebar.right.pane.tab', key: DEPENDENCIES_ID, locale: NS }, Body),
      ),
    )
  }

  const ready = PANEL_SERVICES.every((service) => ctx.get(service) !== undefined)
  if (ready) {
    registerPanel(ctx)
    return
  }
  if (typeof ctx.inject === 'function') ctx.inject(PANEL_SERVICES, registerPanel)
}

/**
 * Cordis client entry. Its second argument is synced plugin configuration, not
 * the request seam, so it is ignored entirely.
 */
export function apply(ctx: ClientContext): void {
  activate(ctx)
}
