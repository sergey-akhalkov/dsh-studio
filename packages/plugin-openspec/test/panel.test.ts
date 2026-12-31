import type { ReactNode } from 'react'
import { useEffect as registerEffect } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

interface HooksFace {
  useState<T>(initial: T): [T, (next: T | ((previous: T) => T)) => void]
  useEffect(callback: () => void | (() => void), deps?: readonly unknown[]): void
  useRef<T>(initial: T): { current: T }
  useMemo<T>(factory: () => T, deps: readonly unknown[]): T
}

const active = vi.hoisted(() => ({ hooks: undefined as unknown }))
const { element } = vi.hoisted(() => ({
  element: (type: unknown, props: unknown) => ({ type, props: props ?? {} }),
}))

vi.mock('react', () => ({
  Fragment: Symbol('react.fragment'),
  useState: (initial: unknown) => (active.hooks as HooksFace).useState(initial),
  useEffect: (callback: () => void | (() => void), deps?: readonly unknown[]) =>
    (active.hooks as HooksFace).useEffect(callback, deps),
  useRef: (initial: unknown) => (active.hooks as HooksFace).useRef(initial),
  useMemo: (factory: () => unknown, deps: readonly unknown[]) =>
    (active.hooks as HooksFace).useMemo(factory, deps),
}))
vi.mock('react/jsx-runtime', () => ({ jsx: element, jsxs: element, Fragment: Symbol('Fragment') }))
vi.mock('react/jsx-dev-runtime', () => ({
  jsxDEV: element,
  Fragment: Symbol('Fragment'),
}))
vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({
  Button: (props: Record<string, unknown>) => ({ type: 'Button', props }),
  MarkdownText: (props: Record<string, unknown>) => ({ type: 'MarkdownText', props }),
  Pill: (props: Record<string, unknown>) => ({ type: 'Pill', props }),
  SegmentedControl: (props: Record<string, unknown>) => ({ type: 'SegmentedControl', props }),
  SegmentedTabs: (props: Record<string, unknown>) => ({ type: 'SegmentedTabs', props }),
  Input: (props: Record<string, unknown>) => ({ type: 'Input', props }),
  StateDot: (props: Record<string, unknown>) => ({ type: 'StateDot', props }),
  Tag: (props: Record<string, unknown>) => ({ type: 'Tag', props }),
  TextShimmer: (props: Record<string, unknown>) => ({ type: 'TextShimmer', props }),
  Tooltip: (props: Record<string, unknown>) => ({ type: 'Tooltip', props }),
  IconBranchOutlineRegular: (props: Record<string, unknown>) => ({
    type: 'IconBranchOutlineRegular',
    props,
  }),
  IconBrowseOutlineRegular: (props: Record<string, unknown>) => ({
    type: 'IconBrowseOutlineRegular',
    props,
  }),
  IconCheckCircleOutlineRegular: (props: Record<string, unknown>) => ({
    type: 'IconCheckCircleOutlineRegular',
    props,
  }),
  IconChevronDownOutlineRegular: (props: Record<string, unknown>) => ({
    type: 'IconChevronDownOutlineRegular',
    props,
  }),
  IconChevronUpOutlineRegular: (props: Record<string, unknown>) => ({
    type: 'IconChevronUpOutlineRegular',
    props,
  }),
  IconLoadingOutlineRegular: (props: Record<string, unknown>) => ({
    type: 'IconLoadingOutlineRegular',
    props,
  }),
  IconPlusOutlineRegular: (props: Record<string, unknown>) => ({
    type: 'IconPlusOutlineRegular',
    props,
  }),
  IconRightUpOutlineRegular: (props: Record<string, unknown>) => ({
    type: 'IconRightUpOutlineRegular',
    props,
  }),
  IconSearchOutlineRegular: (props: Record<string, unknown>) => ({
    type: 'IconSearchOutlineRegular',
    props,
  }),
  IconWarningTriangleOutlineRegular: (props: Record<string, unknown>) => ({
    type: 'IconWarningTriangleOutlineRegular',
    props,
  }),
  // Keeps the shipped bucketing contract without loading the real CSS modules.
  relativeTime: (at: number, now: number) => {
    const minute = 60_000
    const hour = 3_600_000
    const day = 86_400_000
    const diff = Math.max(0, now - at)
    if (diff < minute) return { unit: 'now', n: 0 }
    if (diff < hour) return { unit: 'minutes', n: Math.floor(diff / minute) }
    if (diff < day) return { unit: 'hours', n: Math.floor(diff / hour) }
    if (diff < 30 * day) return { unit: 'days', n: Math.floor(diff / day) }
    if (diff < 365 * day) return { unit: 'months', n: Math.floor(diff / (30 * day)) }
    return { unit: 'years', n: Math.floor(diff / (365 * day)) }
  },
}))

import {
  apply,
  CapabilityBody,
  CapabilityView,
  type CapabilityViewProps,
  ChangeBody,
  ChangeListObservation,
  ChangeView,
  type ChangeViewProps,
  createHandoff,
  FileWatch,
  InlineText,
  OpenSpecTab,
  PANEL_CSS,
  RequirementList,
  type ResourceFacts,
  ReviewerSettingsSection,
  RootBody,
  RootView,
  type RootViewProps,
  RulebookSettings,
  RulebookView,
  registerPanel,
  TaskChecklist,
} from '../src/client/index.tsx'
import * as panelModule from '../src/client/panel.ts'
import {
  applyDraft,
  archiveDraft,
  archivedChangeAddress,
  bindingGeneration,
  type CapabilityDetail,
  type CapabilityInventory,
  type CapabilitySummary,
  CHANGE_PATH,
  CHANGES_PATH,
  type ChangeDetail,
  type ChangeListResponse,
  type ChangePresence,
  type ChangeRow,
  type CommitFact,
  canOpenOpenSpec,
  capabilityAddress,
  changeAddress,
  changeListDirectoryAddresses,
  changeListWatchAddresses,
  clearReads,
  type Delta,
  derivePhase,
  fileAddress,
  type HistoryEntry,
  hasArtifact,
  initialArtifact,
  initialRootSegment,
  invalidateWorkspaceReads,
  isoDate,
  isRootSegment,
  LOADING,
  matchesQuery,
  notifyAdmissionChanged,
  OPENSPEC_ID,
  OPENSPEC_KIND,
  observationContinuous,
  observationFreshness,
  openSpecTarget,
  openSpecTitle,
  parseTaskGroups,
  parseTaskLines,
  phaseOf,
  type Requirement,
  ROOT_ADDRESS,
  readSegment,
  relativeLabel,
  repairDraft,
  requestCapabilities,
  requestCapability,
  requestChange,
  requestChangeList,
  type SegmentStorage,
  SPECS_ADDRESS,
  SPECS_PATH,
  segmentStorageKey,
  sortArchived,
  sortChanges,
  sortHistory,
  summaryText,
  taskPercent,
  type WorkspaceCounts,
  workspaceOf,
  writeSegment,
} from '../src/client/panel.ts'

/** The Host's readable causes, as literals so the client test stays host-independent. */
const NO_LOCAL_ROOT_MESSAGE =
  'No workspace-local OpenSpec root was found. Run `openspec init --tools none` in the workspace root first.'
const MISSING_CLI_MESSAGE =
  'No usable OpenSpec runtime is selected. Wait for the plugin-managed runtime to become ready, or fix the configured executable, then retry.'

const COPY: Record<string, string> = {
  'guide.title': 'OpenSpec',
  'guide.description': 'Browse OpenSpec changes, archive, and capability specs',
  'segment.label': 'OpenSpec view',
  'segment.changes': 'Changes',
  'segment.specs': 'Specs',
  'segment.archive': 'Archive',
  'summary.changes': 'changes',
  'summary.specs': 'specs',
  'summary.archived': 'archived',
  'root.explore': 'Explore',
  'root.propose': 'Propose',
  'root.exploreBody': 'Outline a change before proposing it.',
  'root.proposeBody': 'Write a new change proposal.',
  'actions.seeArchive': 'See all archive',
  'group.inProgress': 'In progress',
  'group.complete': 'Complete',
  'group.recentlyArchived': 'Recently archived',
  'state.loading': 'Loading…',
  'state.retry': 'Retry',
  'status.runtime': 'Runtime',
  'status.context': 'Explore context',
  'status.starting': 'Starting',
  'status.installing': 'Installing',
  'status.updating': 'Updating',
  'status.ready': 'Ready',
  'status.unavailable': 'Unavailable',
  'status.unsupported': 'Unsupported platform',
  'status.configurationError': 'Configuration error',
  'status.notChecked': 'Not checked',
  'status.unchanged': 'Current',
  'status.updated': 'Updated',
  'status.skipped': 'Skipped',
  'status.error': 'Needs attention',
  'status.managed': 'managed',
  'status.external': 'external',
  'status.exposure.active': 'new DSH commands inherit it',
  'status.exposure.inactive': 'new DSH commands do not inherit it',
  'status.exposure.external': 'external executable',
  'status.exposure.error': 'DSH command exposure failed',
  'workflow.explore': 'Explore',
  'workflow.propose': 'Propose',
  'workflow.applyChange': 'Apply',
  'rulebook.summary': 'Managed rules for Explore, Propose, Update, Apply, and Archive · read-only',
  'rulebook.title': 'OpenSpec rules',
  'rulebook.readOnly': 'Read-only preview of the exact rules the plugin applies.',
  'rulebook.policy': 'Policy revision',
  'rulebook.runtime': 'Runtime configuration',
  'rulebook.runtimeUnavailable': 'Runtime status is unavailable.',
  'rulebook.status': 'Status',
  'rulebook.selection': 'Selected executable',
  'rulebook.cache': 'Private cache',
  'rulebook.autoInstall': 'Automatic installation',
  'rulebook.updateInterval': 'Update check interval',
  'rulebook.exposure': 'DSH command exposure',
  'rulebook.on': 'On',
  'rulebook.off': 'Off',
  'rulebook.sync': 'Context synchronization',
  'rulebook.syncTrigger': 'Trigger',
  'rulebook.timeout': 'Timeout',
  'rulebook.successRecheck': 'Success recheck',
  'rulebook.failureBackoff': 'Failure backoff',
  'rulebook.skill': 'Skill',
  'rulebook.draft': 'Panel draft',
  'rulebook.noDraft': 'No panel draft',
  'rulebook.target': 'Applied to',
  'rulebook.custom': 'Managed project context',
  'rulebook.officialOnly': 'Official skill only',
  'rulebook.instructions': 'Custom instructions',
  'rulebook.noCustom': 'Plugin-owned instructions',
  'rulebook.behavior': 'Behavior and safeguards',
  'rulebook.loading': 'Loading OpenSpec rules…',
  'rulebook.error': 'The OpenSpec rules could not be loaded.',
  'reviewers.title': 'Reviewer preferences',
  'reviewers.note':
    'Choose the reviewer tool for each review kind. Availability reflects tools registered in this profile, not the current session preset. Subagent selects the native Subagent tool route, not a fixed model. Changes apply when the skill is loaded next.',
  'reviewers.limits':
    'Reviewer routing is guidance to the agent, not technical enforcement: the Host does not intercept a wrong reviewer tool call or enforce a read-only reviewer boundary.',
  'reviewers.spec': 'Spec review',
  'reviewers.lane': 'Lane review',
  'reviewers.integration': 'Integration review',
  'reviewers.effective': 'Host-effective in this profile',
  'reviewers.fallbackFrom': 'fallback from',
  'reviewers.none': 'No registered reviewer',
  'reviewers.savedUnavailable': 'saved, unavailable',
  'reviewers.save': 'Save',
  'reviewers.saving': 'Saving…',
  'reviewers.discard': 'Discard',
  'reviewers.saved': 'Reviewer preferences saved.',
  'reviewers.saveFailed':
    'Reviewer preferences were not saved. The configuration may have changed; discard and try again.',
  'reviewers.loading': 'Loading reviewer preferences…',
  'reviewers.unavailable': 'Reviewer availability could not be loaded.',
  'reviewers.readOnlyForm':
    'Reviewer settings are read-only because the Host configuration form is unavailable.',
  'reviewers.readOnlyProfile': 'Reviewer settings are read-only in this profile.',
  'reviewers.noTools': 'No reviewer tools are registered in this profile.',
  'specs.emptyTitle': 'No accepted specs yet',
  'specs.emptyBody': 'Archive a completed change to add one.',
  'specs.archive': 'Open archive',
  'specs.filterLabel': 'Filter capabilities',
  'specs.filterPlaceholder': 'Search capabilities…',
  'specs.noMatch': 'No capabilities match this filter.',
  'specs.orderNewest': 'Newest first',
  'specs.orderOldest': 'Oldest first',
  'specs.req': 'req',
  'specs.acceptedVia': 'Accepted via',
  'archive.emptyTitle': 'Nothing archived yet',
  'archive.emptyBody': 'Complete a change and archive it to keep its history here.',
  'archive.filterLabel': 'Filter archived changes',
  'archive.filterPlaceholder': 'Search archive…',
  'archive.noMatch': 'No archived changes match this filter.',
  'presence.proposal': 'proposal',
  'presence.design': 'design',
  'presence.spec': 'spec',
  'presence.specs': 'specs',
  'presence.tasks': 'tasks',
  'phase.archived': 'archived',
  'change.apply': 'Apply change',
  'change.applyShort': 'Apply',
  'change.archive': 'Archive',
  'change.applyComplete': 'the change is complete',
  'change.tasks': 'tasks',
  'change.finishPlan': 'Finish plan',
  'change.finishPlanHint': 'Click to ask the agent to finish the plan',
  'change.artifactLabel': 'Change artifacts',
  'change.deltas': 'delta specs',
  'change.updated': 'updated',
  'change.tasksNotWritten': 'tasks not written yet',
  'change.unparsedTasks': 'tasks not parsed from the file.',
  'artifact.proposal': 'Why',
  'artifact.design': 'Design',
  'artifact.specs': 'Specs',
  'artifact.tasks': 'Tasks',
  'artifact.notWritten': 'Not written yet.',
  'capability.requirements': 'requirements',
  'capability.scenarios': 'scenarios',
  'capability.accepted': 'Accepted',
  'capability.via': 'via',
  'capability.openAccepted': 'Open accepted spec',
  'capability.sections': 'Capability sections',
  'capability.requirementsTab': 'Requirements',
  'capability.historyTab': 'History',
  'capability.historyEmpty': 'No archived change produced this capability.',
  'requirements.filterLabel': 'Filter requirements',
  'requirements.filterPlaceholder': 'Search requirements…',
  'requirements.noMatch': 'No requirements match this filter.',
  'delta.from': 'from',
  'delta.to': 'to',
  'scenario.label': 'Scenario:',
  'scenario.when': 'WHEN',
  'scenario.then': 'THEN',
  'scenario.and': 'AND',
  'scenario.but': 'BUT',
  'markdown.copy': 'Copy',
  'markdown.copied': 'Copied',
  'markdown.footnotes': 'Footnotes',
}

const t = (key: string): string => COPY[key] ?? key

const LABELS = {
  code: { copyLabel: 'Copy', copiedLabel: 'Copied' },
  footnotes: 'Footnotes',
}

const NOW = new Date('2026-11-05T17:00:00')

const COMMIT: CommitFact = {
  short: '7e87448',
  at: '2026-10-27T10:00:00Z',
  subject: 'feat: add the admin indicator',
}

const EMPTY_PRESENCE: ChangePresence = {
  proposal: false,
  design: false,
  tasks: false,
  specs: 0,
}

const SIGN_IN: Requirement = {
  name: 'Sign-in',
  text: 'The system SHALL sign in with `token` and MUST NOT log it.',
  scenarios: [
    {
      name: 'Valid token',
      rawText:
        '- **WHEN** a token arrives\n- **THEN** the session starts\n- **AND** the audit log records it',
    },
  ],
}

const AUTH_DELTA: Delta = {
  capability: 'auth',
  operation: 'ADDED',
  requirements: [SIGN_IN],
}

const BILLING_DELTA: Delta = {
  capability: 'billing',
  operation: 'MODIFIED',
  requirements: [
    {
      name: 'Billing window',
      text: 'The system MUST bill monthly.',
      scenarios: [
        {
          name: 'Month end',
          rawText: '- **WHEN** the month ends\n- **THEN** an invoice is issued',
        },
      ],
    },
  ],
}

const PASS_REVIEW = {
  canonical: { state: 'pass' as const, reason: 'current independent review PASS' },
  effective: 'pass' as const,
  callableReviewer: { reviewer: 'codex' as const, tool: 'subagent_codex', fallback: false },
  sessionAvailable: true,
  hostAvailable: true,
}

const FULL: ChangeDetail = {
  name: 'add-auth',
  status: 'in-progress',
  completedTasks: 4,
  totalTasks: 12,
  artifacts: { proposal: '# Why', design: '# Design', tasks: '## Group\n- [ ] task' },
  specs: [],
  deltas: [AUTH_DELTA],
  modified: '2026-11-05T14:03:00',
  summary: 'Add authentication to the product.',
  commit: COMMIT,
  phase: 'applying',
  presence: { proposal: true, design: true, tasks: true, specs: 1 },
  review: PASS_REVIEW,
}

const LATER: ChangeDetail = {
  ...FULL,
  completedTasks: 5,
  artifacts: { proposal: '# Why, revised', design: '# Design', tasks: '## Group\n- [x] task' },
  modified: '2026-11-05T15:20:00',
}

const COMPLETE: ChangeDetail = {
  ...FULL,
  status: 'complete',
  completedTasks: 12,
  totalTasks: 12,
  phase: 'complete',
}

const TWO_DELTAS: ChangeDetail = { ...FULL, deltas: [AUTH_DELTA, BILLING_DELTA] }

const NO_DELTAS: ChangeDetail = { ...FULL, deltas: [], specs: [] }

const NO_DESIGN: ChangeDetail = {
  ...FULL,
  artifacts: { proposal: '# Why', design: null, tasks: '## Group\n- [ ] task' },
  presence: { ...FULL.presence!, design: false },
}

/** A pre-redesign response body: deltas only as raw Markdown. */
const LEGACY_DELTAS: ChangeDetail = {
  ...FULL,
  deltas: [],
  specs: [{ capability: 'auth', body: '# auth delta', modified: '2026-11-05T14:03:00' }],
}

const RENAMED: ChangeDetail = {
  ...FULL,
  deltas: [
    {
      capability: 'auth',
      operation: 'RENAMED',
      requirements: [],
      rename: { from: 'Old name', to: 'New name' },
    },
    {
      capability: 'auth',
      operation: 'ADDED',
      requirements: [{ name: 'New requirement', text: 'The system MUST keep it.', scenarios: [] }],
    },
  ],
}

const ARCHIVED: ChangeDetail = {
  ...FULL,
  name: '2026-10-27-add-admin-indicator',
  status: 'complete',
  completedTasks: 5,
  totalTasks: 5,
  phase: 'archived',
  archived: true,
  archivedAt: '2026-10-27',
  modified: '2026-10-27T10:00:00',
}

const CAPABILITY: CapabilityDetail = {
  id: 'auth',
  requirementCount: 2,
  body: '# auth',
  modified: '2026-10-27T10:00:00',
  purpose: 'Authenticate requests before they reach a capability.',
  requirements: [
    SIGN_IN,
    { name: 'No logging', text: 'The system MUST NOT log tokens.', scenarios: [] },
  ],
  history: [
    {
      name: '2026-10-20-earlier',
      date: '2026-10-20',
      completedTasks: 2,
      totalTasks: 4,
      commit: null,
    },
    {
      name: '2026-10-27-add-admin-indicator',
      date: '2026-10-27',
      completedTasks: 5,
      totalTasks: 5,
      commit: COMMIT,
    },
  ],
  commit: COMMIT,
}

const CAPABILITY_ROWS: CapabilitySummary[] = [
  {
    id: 'admin-indicator',
    requirementCount: 10,
    purpose: 'Shows whether the running DSH Desktop has administrator rights.',
    modified: '2026-10-27T10:00:00',
    lastChange: {
      name: '2026-10-27-add-admin-indicator',
      date: '2026-10-27',
      completedTasks: 5,
      totalTasks: 5,
      commit: COMMIT,
    },
    commit: COMMIT,
  },
  {
    id: 'openspec-panel',
    requirementCount: 4,
    purpose: 'A read-only right-sidebar panel for OpenSpec changes.',
  },
]

function row(
  name: string,
  status: string,
  completedTasks = 0,
  totalTasks = 0,
  presence: ChangePresence = EMPTY_PRESENCE,
  extra: Partial<ChangeRow> = {},
): ChangeRow {
  return { name, status, completedTasks, totalTasks, presence, review: PASS_REVIEW, ...extra }
}

function listOf(
  changes: ChangeRow[],
  archived: ChangeRow[] = [],
  counts?: Partial<WorkspaceCounts>,
): ChangeListResponse {
  return {
    changes,
    archived,
    counts: {
      active: changes.length,
      archived: archived.length,
      capabilities: 0,
      ...counts,
    },
  }
}

/** A confirmed Specs inventory for the pure view tests. */
function inventoryOf(rows: readonly CapabilitySummary[]): CapabilityInventory {
  return { capabilities: rows }
}

const ARCHIVED_ROW = row('2026-10-27-add-admin-indicator', 'complete', 5, 5, EMPTY_PRESENCE, {
  archived: true,
  archivedAt: '2026-10-27',
  summary: 'Add the admin indicator to the app.',
  modified: '2026-10-27T10:00:00',
  commit: COMMIT,
  phase: 'archived',
})

const OLDER_ARCHIVED_ROW = row('2026-09-01-older-change', 'complete', 3, 3, EMPTY_PRESENCE, {
  archived: true,
  archivedAt: '2026-09-01',
  summary: 'Older archived work.',
  phase: 'archived',
})

function response(body: unknown, ok = true, status = ok ? 200 : 500): Response {
  return { ok, status, json: async () => body } as unknown as Response
}

async function settle(): Promise<void> {
  for (let index = 0; index < 10; index += 1) await Promise.resolve()
}

interface Deferred<T> {
  readonly promise: Promise<T>
  resolve(value: T): void
}

function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => {}
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return {
    promise,
    resolve(value) {
      resolve(value)
    },
  }
}

interface Mounted<P> {
  render(props?: P): void
  destroy(): void
  adopt(child: { destroy(): void }): void
  readonly tree: unknown
}

interface EffectSlot {
  deps?: readonly unknown[]
  run: () => void | (() => void)
  cleanup?: () => void
}

/** Minimal hook runtime: one instance per mount, React effect ordering. */
function mount<P>(component: (props: P) => unknown, initialProps: P): Mounted<P> {
  const states: unknown[] = []
  const refs: Array<{ current: unknown }> = []
  const memos: Array<{ deps: readonly unknown[]; value: unknown }> = []
  const effects: Array<EffectSlot | undefined> = []
  let pendingEffects: Array<{ deps?: readonly unknown[]; run: () => void | (() => void) }> = []
  let stateCursor = 0
  let props = initialProps
  let tree: unknown

  const sameDeps = (left: readonly unknown[], right: readonly unknown[]): boolean =>
    left.length === right.length && left.every((value, index) => Object.is(value, right[index]))

  const hooks = {
    useState<T>(initial: T): [T, (next: T | ((previous: T) => T)) => void] {
      const index = stateCursor++
      if (!(index in states)) states[index] = initial
      return [
        states[index] as T,
        (next) => {
          states[index] =
            typeof next === 'function' ? (next as (previous: T) => T)(states[index] as T) : next
        },
      ]
    },
    useEffect(callback: () => void | (() => void), deps?: readonly unknown[]): void {
      pendingEffects.push({ deps, run: callback })
    },
    useRef<T>(initial: T): { current: T } {
      const index = stateCursor++
      if (!(index in refs)) refs[index] = { current: initial }
      return refs[index] as { current: T }
    },
    useMemo<T>(factory: () => T, deps: readonly unknown[]): T {
      const index = stateCursor++
      const previous = memos[index]
      if (previous === undefined || !sameDeps(previous.deps, deps)) {
        memos[index] = { deps, value: factory() }
      }
      return memos[index]?.value as T
    },
  }

  const render = (nextProps?: P): void => {
    if (nextProps !== undefined) props = nextProps
    stateCursor = 0
    pendingEffects = []
    active.hooks = hooks
    tree = component(props)
    for (let index = 0; index < pendingEffects.length; index += 1) {
      const next = pendingEffects[index]
      if (next === undefined) continue
      const slot = effects[index]
      const changed =
        next.deps === undefined ||
        slot === undefined ||
        slot.deps === undefined ||
        !sameDeps(slot.deps, next.deps)
      if (!changed) continue
      slot?.cleanup?.()
      const cleanup = next.run()
      effects[index] = {
        deps: next.deps,
        run: next.run,
        ...(typeof cleanup === 'function' ? { cleanup } : {}),
      }
    }
    for (let index = pendingEffects.length; index < effects.length; index += 1) {
      effects[index]?.cleanup?.()
      effects[index] = undefined
    }
  }

  const adopted: Array<{ destroy(): void }> = []

  return {
    render,
    adopt(child) {
      adopted.push(child)
    },
    destroy() {
      for (const slot of effects) slot?.cleanup?.()
      for (const child of adopted) child.destroy()
    },
    get tree() {
      return tree
    },
  }
}

interface Found {
  type: unknown
  props: Record<string, unknown>
}

function nodes(tree: unknown): Found[] {
  const found: Found[] = []
  const walk = (node: unknown): void => {
    if (node === null || typeof node !== 'object') return
    if (Array.isArray(node)) {
      for (const child of node) walk(child)
      return
    }
    const value = node as { type?: unknown; props?: unknown }
    if (value.type === undefined || value.props === null || typeof value.props !== 'object') return
    const props = value.props as Record<string, unknown>
    found.push({ type: value.type, props })
    walk(props.children)
  }
  walk(tree)
  return found
}

function textOf(tree: unknown): string {
  if (typeof tree === 'string') return tree
  if (typeof tree === 'number') return String(tree)
  if (tree === null || typeof tree !== 'object') return ''
  if (Array.isArray(tree)) return tree.map(textOf).join('')
  const props = (tree as { props?: unknown }).props
  if (props === null || typeof props !== 'object') return ''
  return textOf((props as Record<string, unknown>).children)
}

function typed(tree: unknown, name: string): Found[] {
  return nodes(tree).filter(
    (node) => typeof node.type === 'function' && (node.type as { name: string }).name === name,
  )
}

/** Props of one child component; pure views are invoked by the test itself. */
function viewProps(tree: unknown, component: unknown): Record<string, unknown> {
  const found = nodes(tree).find((node) => node.type === component)
  if (found === undefined) throw new Error('view missing')
  return found.props
}

/** The view components whose output carries the panel's scroll container. */
const SCROLL_VIEWS: ReadonlySet<unknown> = new Set([RootView, ChangeView, CapabilityView])

interface ScrollNode {
  readonly type: unknown
  readonly key: string | null
  readonly component: boolean
  props: Record<string, unknown>
  scrollTop: number
  children: ScrollNode[]
}

/**
 * A stand-in for the browser's DOM reconciliation of the panel's scroll
 * container. React reuses a DOM node while the same element type stays at the
 * same child position with the same key, so that node keeps its scroll offset;
 * a changed type, key or position recreates it at the top. Only the three view
 * components that paint the scroll container are expanded, leaving the hook
 * runtime untouched.
 */
function scrollTree(): {
  sync(tree: unknown): void
  scrollContainer(): ScrollNode | undefined
} {
  let children: ScrollNode[] = []
  const reconcile = (tree: unknown, previous: ScrollNode[]): ScrollNode[] => {
    const items = Array.isArray(tree) ? (tree as unknown[]).flat(Infinity) : [tree]
    const next: ScrollNode[] = []
    for (const [index, item] of items.entries()) {
      const slot = previous[index]
      const replace = (node: Omit<ScrollNode, 'scrollTop' | 'children'>): ScrollNode => ({
        ...node,
        scrollTop: 0,
        children: [],
      })
      if (item === null || item === undefined || typeof item === 'boolean') {
        next.push(replace({ type: 'empty', key: null, component: false, props: {} }))
        continue
      }
      if (typeof item !== 'object') {
        next.push(replace({ type: 'text', key: null, component: false, props: {} }))
        continue
      }
      const element = item as { type?: unknown; props?: Record<string, unknown> }
      const props = element.props ?? {}
      const type = element.type
      const key = typeof props.key === 'string' ? props.key : null
      if (typeof type === 'symbol') {
        // A Fragment reconciles its children in place.
        if (slot?.component === true && slot.type === type && slot.key === key) {
          slot.children = reconcile(props.children, slot.children)
          next.push(slot)
        } else {
          next.push({
            ...replace({ type, key, component: true, props }),
            children: reconcile(props.children, []),
          })
        }
        continue
      }
      const expand = typeof type === 'function' && SCROLL_VIEWS.has(type)
      const wantsChildren = typeof type === 'string' || expand
      if (wantsChildren) {
        const output = expand ? (type as (given: unknown) => unknown)(props) : props.children
        const same =
          slot !== undefined && slot.component === expand && slot.type === type && slot.key === key
        if (same) {
          slot.props = props
          slot.children = reconcile(output, slot.children)
          next.push(slot)
          continue
        }
        next.push({
          ...replace({ type, key, component: expand, props }),
          children: reconcile(output, []),
        })
        continue
      }
      // Another component never carries the scroll container; keep it as a leaf.
      next.push(
        slot?.component === true && slot.type === type && slot.key === key
          ? slot
          : replace({ type, key, component: true, props }),
      )
    }
    return next
  }
  const walk = (nodesToWalk: ScrollNode[]): ScrollNode[] =>
    nodesToWalk.flatMap((node) => [
      ...(String(node.props.className ?? '').includes('dsh-openspec-scroll') ? [node] : []),
      ...walk(node.children),
    ])
  return {
    sync(tree) {
      children = reconcile(tree, children)
    },
    scrollContainer() {
      return walk(children)[0]
    },
  }
}

/** The root's counted segmented control. */
function segmented(tree: unknown): Found {
  const found = nodes(tree).find(
    (node) => Array.isArray(node.props.options) && typeof node.props.onChange === 'function',
  )
  if (found === undefined) throw new Error('segmented control missing')
  return found
}

/** Choose one root segment through the rendered control. */
function chooseSegment(tree: unknown, value: string): void {
  const control = segmented(tree)
  ;(control.props.onChange as (next: string) => void)(value)
}

/** The artifact/capability tab control. */
function tabControl(tree: unknown): Found {
  const found = nodes(tree).find(
    (node) => Array.isArray(node.props.options) && typeof node.props.onChange === 'function',
  )
  if (found === undefined) throw new Error('segmented control missing')
  return found
}

function cardButtons(tree: unknown): Found[] {
  return nodes(tree).filter(
    (node) =>
      (node.type === 'button' || node.type === 'Button' || node.type === 'div') &&
      typeof node.props.className === 'string' &&
      /(?:^|\s)dsh-openspec-(?:card|change-row|history-row)(?:\s|$)/.exec(node.props.className) !==
        null,
  )
}

function isButtonNode(node: Found): boolean {
  return (
    node.type === 'button' ||
    (typeof node.type === 'function' && (node.type as { readonly name?: string }).name === 'Button')
  )
}

/** One control inside a change row, by its visible label. */
function rowButton(row: Found, label: string): Found {
  const found = nodes(row).find((node) => isButtonNode(node) && textOf(node) === label)
  if (found === undefined) throw new Error(`row button ${label} missing`)
  return found
}

function buttonByText(tree: unknown, label: string): Found {
  const found = typed(tree, 'Button').find((node) => node.props.children === label)
  if (found === undefined) throw new Error(`button ${label} missing`)
  return found
}

function actionCard(tree: unknown, title: string): Found {
  const found = nodes(tree).find(
    (node) =>
      node.type === 'button' &&
      node.props.className === 'dsh-openspec-action-card' &&
      textOf(node).startsWith(title),
  )
  if (found === undefined) throw new Error(`action card ${title} missing`)
  return found
}

function inputOf(tree: unknown): Found {
  const found = typed(tree, 'Input')[0]
  if (found === undefined) throw new Error('input missing')
  return found
}

/** Invoke a found control's click handler, failing loudly when it is absent. */
function click(node: Found | undefined): void {
  if (node === undefined) throw new Error('control missing')
  const action = node.props.onClick
  if (typeof action !== 'function') throw new Error('control onClick missing')
  ;(action as () => void)()
}

function typeInto(node: Found, value: string): void {
  const action = node.props.onChange
  if (typeof action !== 'function') throw new Error('input onChange missing')
  ;(action as (event: { target: { value: string } }) => void)({ target: { value } })
}

interface FakeTab {
  readonly tab: {
    visible: boolean
    navigation: { address: string }
    actions: {
      bindCommands(commands: { refresh?: () => void }): () => void
      openResource(address: string): void
    }
  }
  readonly commands: Array<{ refresh?: () => void }>
  readonly releases: Array<ReturnType<typeof vi.fn>>
  readonly opened: string[]
}

function fakeTab(address: string, visible = true): FakeTab {
  const commands: Array<{ refresh?: () => void }> = []
  const releases: Array<ReturnType<typeof vi.fn>> = []
  const opened: string[] = []
  return {
    tab: {
      visible,
      navigation: { address },
      actions: {
        bindCommands(next) {
          commands.push(next)
          const release = vi.fn()
          releases.push(release)
          return release
        },
        openResource(value) {
          opened.push(value)
        },
      },
    },
    commands,
    releases,
    opened,
  }
}

interface TabRegistration {
  id: string
  kind: string
  patterns?: readonly string[]
  priority?: string
  canOpen?: (address: string) => boolean
  title: (address: string) => string
  guide?: Array<{
    id: string
    commandId: string
    order: number
    title: () => string
    description?: () => string
  }>
}

interface FakePanel {
  ctx: unknown
  tabs: TabRegistration[]
  locales: Array<{ namespace: string; locale: string; dictionary: Record<string, string> }>
  injections: string[]
  slotOptions: Array<Record<string, unknown>>
  bodies: unknown[]
  opened: string[]
  drafts: string[]
  submits: string[]
  commands: unknown[]
  injects: Array<readonly string[]>
}

/**
 * A Client context fake. `available` says the client half is active (the
 * picker services exist); `panel` says the right-sidebar services exist too.
 * `inject` always records the dependency list and runs the callback, so the
 * `registerPanel` guard, not cordis, is what keeps a host inert.
 */
function panelFake(available = true, panel = available): FakePanel {
  const tabs: TabRegistration[] = []
  const locales: FakePanel['locales'] = []
  const injections: string[] = []
  const slotOptions: Array<Record<string, unknown>> = []
  const bodies: unknown[] = []
  const opened: string[] = []
  const drafts: string[] = []
  const submits: string[] = []
  const commands: unknown[] = []
  const injects: Array<readonly string[]> = []
  const actx = { remote: {} }
  const ctx = {
    effect(callback: () => () => void) {
      return callback()
    },
    inject(deps: readonly string[], callback: (child: unknown) => void) {
      injects.push([...deps])
      if (available) callback(ctx)
      return () => {}
    },
    get(name: string): unknown {
      if (!available) return undefined
      if (name === 'commandUi') {
        return {
          register(contribution: unknown) {
            commands.push(contribution)
            return () => {}
          },
        }
      }
      if (name === 'sessions') {
        return {
          scope(id: string) {
            return id === 's1' ? actx : undefined
          },
        }
      }
      if (name === 'conversation') {
        return {
          input: {
            for(received: unknown) {
              expect(received).toBe(actx)
              return {
                setDraft(text: string) {
                  drafts.push(text)
                },
                submit() {
                  submits.push('submit')
                },
              }
            },
          },
        }
      }
      if (!panel) return undefined
      if (name === 'sidebarRightTabs') {
        return {
          register(definition: TabRegistration) {
            tabs.push(definition)
            return () => {}
          },
        }
      }
      if (name === 'sidebarRight') {
        return {
          openResource(address: string) {
            opened.push(address)
          },
        }
      }
      if (name === 'slots') {
        return {
          inject(key: string, callback: () => () => void) {
            injections.push(key)
            return callback()
          },
          register(options: Record<string, unknown>, component: unknown) {
            slotOptions.push(options)
            bodies.push(component)
            return () => {}
          },
        }
      }
      if (name === 'locale') {
        return {
          register(namespace: string, locale: string, dictionary: Record<string, string>) {
            locales.push({ namespace, locale, dictionary })
            return () => {}
          },
          bind() {
            return t
          },
        }
      }
      if (name === 'resources') return {}
      return undefined
    },
  }
  return {
    ctx,
    tabs,
    locales,
    injections,
    slotOptions,
    bodies,
    opened,
    drafts,
    submits,
    commands,
    injects,
  }
}

function memoryStorage(): { storage: SegmentStorage; values: Map<string, string> } {
  const values = new Map<string, string>()
  return {
    values,
    storage: {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => {
        values.set(key, value)
      },
    },
  }
}

function rootProps(overrides: Partial<RootViewProps> = {}): RootViewProps {
  return {
    segment: 'changes',
    changes: LOADING,
    capabilities: LOADING,
    specQuery: '',
    archiveQuery: '',
    specOrder: 'newest',
    t,
    now: NOW,
    onSegment: () => {},
    onSpecQuery: () => {},
    onArchiveQuery: () => {},
    onSpecOrder: () => {},
    onRetry: () => {},
    onOpenChange: () => {},
    onOpenArtifact: () => {},
    onOpenCapability: () => {},
    onExplore: () => {},
    onPropose: () => {},
    onSeeArchive: () => {},
    onApply: () => {},
    onRepair: () => {},
    onArchive: () => {},
    ...overrides,
  }
}

function changeProps(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    tab: fakeTab(changeAddress('add-auth')).tab,
    name: 'add-auth',
    sessionId: 's1',
    t,
    draft: () => {},
    open: () => {},
    ...overrides,
  }
}

function rootBodyProps(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    tab: fakeTab(ROOT_ADDRESS).tab,
    initialSegment: 'changes',
    sessionId: 's1',
    t,
    draft: () => {},
    open: () => {},
    ...overrides,
  }
}

function changeViewProps(overrides: Partial<ChangeViewProps> = {}): ChangeViewProps {
  return {
    change: FULL,
    artifact: 'proposal',
    delta: 'auth',
    requirementQuery: '',
    t,
    labels: LABELS,
    now: NOW,
    onArtifact: () => {},
    onDelta: () => {},
    onRequirementQuery: () => {},
    onApply: () => {},
    onOpenCapability: () => {},
    ...overrides,
  }
}

function capabilityViewProps(overrides: Partial<CapabilityViewProps> = {}): CapabilityViewProps {
  return {
    capability: CAPABILITY,
    requirementQuery: '',
    t,
    labels: LABELS,
    now: NOW,
    section: 'requirements',
    onSection: () => {},
    onRequirementQuery: () => {},
    onOpenArchived: () => {},
    ...overrides,
  }
}

afterEach(() => {
  // One shared seed map per page load; a test starts with nothing to paint.
  clearReads()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  try {
    globalThis.sessionStorage?.clear()
  } catch {
    // Some hosts expose no writable session storage.
  }
})

describe('OpenSpec panel addresses', () => {
  it('builds literal archive drafts and exports no direct archive request', () => {
    expect(archiveDraft('add-auth')).toBe('/openspec-archive-change add-auth')
    expect('ARCHIVE_PATH' in panelModule).toBe(false)
    expect('requestArchive' in panelModule).toBe(false)
  })

  it('accepts the root, active change, archived change, and capability shapes', () => {
    expect(canOpenOpenSpec(ROOT_ADDRESS)).toBe(true)
    expect(canOpenOpenSpec(SPECS_ADDRESS)).toBe(true)
    expect(canOpenOpenSpec(changeAddress('add-auth'))).toBe(true)
    expect(canOpenOpenSpec(changeAddress('add-auth', 'design'))).toBe(true)
    expect(canOpenOpenSpec(archivedChangeAddress('add-auth'))).toBe(true)
    expect(canOpenOpenSpec(archivedChangeAddress('add-auth', 'specs'))).toBe(true)
    expect(canOpenOpenSpec(capabilityAddress('auth'))).toBe(true)
    for (const address of [
      'sidebar://openspec/extra',
      'dsh-resource://openspec/specs/',
      'dsh-resource://openspec/change/',
      'dsh-resource://openspec/archive-change/',
      'dsh-resource://openspec/change/add-auth/bogus',
      'dsh-resource://openspec/change/add-auth/design/extra',
      'dsh-resource://openspec/archive-change/add-auth/design/extra',
      'dsh-resource://openspec/spec/%E0%A4%A',
      'dsh-resource://openspec/change/add-auth?artifact=design',
      'sidebar://files',
      'https://example.com/openspec/change/add-auth',
    ]) {
      expect(canOpenOpenSpec(address)).toBe(false)
      expect(openSpecTarget(address)).toBeUndefined()
    }
  })

  it('keeps the archived address distinct from a same-named active change', () => {
    const name = '2026-10-27-add-admin-indicator'
    expect(changeAddress(name)).toBe(`dsh-resource://openspec/change/${name}`)
    expect(archivedChangeAddress(name)).toBe(`dsh-resource://openspec/archive-change/${name}`)
    expect(changeAddress(name)).not.toBe(archivedChangeAddress(name))
    expect(openSpecTarget(changeAddress(name))).toEqual({ view: 'change', name })
    expect(openSpecTarget(archivedChangeAddress(name))).toEqual({
      view: 'change',
      name,
      archived: true,
    })
    expect(openSpecTitle(archivedChangeAddress(name))).toBe(name)
    expect(openSpecTitle(changeAddress(name))).toBe(name)
    expect(openSpecTarget(changeAddress(name, 'design'))).toEqual({
      view: 'change',
      name,
      artifact: 'design',
    })
    expect(openSpecTarget(archivedChangeAddress(name, 'tasks'))).toEqual({
      view: 'change',
      name,
      archived: true,
      artifact: 'tasks',
    })
    expect(openSpecTarget(ROOT_ADDRESS)).toEqual({ view: 'root', segment: 'changes' })
    expect(openSpecTarget(SPECS_ADDRESS)).toEqual({ view: 'root', segment: 'specs' })
    expect(openSpecTarget(capabilityAddress('auth'))).toEqual({ view: 'capability', id: 'auth' })
    expect(openSpecTitle(ROOT_ADDRESS)).toBe('OpenSpec')
  })
})

describe('spec-review gate in change detail and cards', () => {
  const PENDING_REVIEW = {
    canonical: { state: 'pending' as const, reason: 'review pending' },
    effective: 'pending' as const,
    callableReviewer: { reviewer: 'codex' as const, tool: 'subagent_codex', fallback: false },
    sessionAvailable: true,
    hostAvailable: true,
  }

  it('locks artifact content and Apply before current PASS and explains independent review', () => {
    const tree = ChangeView(changeViewProps({ change: { ...FULL, review: PENDING_REVIEW } }))
    const text = textOf(tree)
    expect(text).toContain('review.title')
    expect(text).toContain('review.locked')
    expect(text).not.toContain('# Why')
    expect(typed(tree, 'MarkdownText')).toHaveLength(0)
    const apply = buttonByText(tree, 'Apply change')
    expect(apply.props.disabled).toBe(true)
    expect(apply.props.title).toBe('change.applyNeedsReview')
    const tasks = (
      segmented(tree).props.options as Array<{ value: string; disabled?: boolean }>
    ).find((option) => option.value === 'tasks')
    expect(tasks?.disabled).toBe(true)
  })

  it('shows findings and a repair/re-review action while keeping the plan closed', () => {
    const repaired: string[] = []
    const findingsReview = {
      ...PENDING_REVIEW,
      canonical: {
        state: 'findings' as const,
        reason: 'blocking review findings remain',
        findings: 'Missing rollback path',
      },
      effective: 'findings' as const,
    }
    const tree = ChangeView(
      changeViewProps({
        change: { ...FULL, review: findingsReview },
        onRepairFindings: () => repaired.push('repair'),
      }),
    )
    const text = textOf(tree)
    expect(text).toContain('review.findings')
    expect(text).toContain('Missing rollback path')
    expect(text).not.toContain('# Why')
    click(buttonByText(tree, 'review.repair'))
    expect(repaired).toEqual(['repair'])
    expect(buttonByText(tree, 'Apply change').props.disabled).toBe(true)
  })

  it('opens readable tabs and Apply on current PASS', () => {
    const applied: string[] = []
    const tree = ChangeView(changeViewProps({ onApply: () => applied.push('apply') }))
    const text = textOf(tree)
    expect(text).toContain('review.title')
    expect(text).toContain('review.pass')
    expect(text).toContain('review.passCopy')
    expect(typed(tree, 'MarkdownText')[0]?.props.text).toBe('# Why')
    const apply = buttonByText(tree, 'Apply change')
    expect(apply.props.disabled).toBe(false)
    click(apply)
    expect(applied).toEqual(['apply'])
  })

  it('keeps Apply disabled with its complete reason and offers the Archive draft', () => {
    const archived: string[] = []
    const tree = ChangeView(
      changeViewProps({ change: COMPLETE, onArchive: () => archived.push('archive') }),
    )
    const text = textOf(tree)
    expect(text).toContain('review.completeCopy')
    expect(text).not.toContain('review.passCopy')
    const apply = buttonByText(tree, 'Apply change')
    expect(apply.props.disabled).toBe(true)
    expect(apply.props.title).toBe('the change is complete')
    const archive = buttonByText(tree, 'Archive')
    expect(archive.props.disabled).toBe(false)
    click(archive)
    expect(archived).toEqual(['archive'])
  })

  it('repaints an open change and unlocks Apply after an admission invalidation', async () => {
    let pass = false
    const fetchMock = vi.fn(async (_url: string) =>
      response({
        change: { ...FULL, review: pass ? PASS_REVIEW : PENDING_REVIEW },
        workspace: 'w',
        version: pass ? 1 : 0,
      }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const tab = fakeTab(changeAddress('add-auth'))
    const body = mount(ChangeBody as never, changeProps({ tab: tab.tab }) as never)
    body.render()
    await settle()
    body.render()
    const locked = ChangeView(viewProps(body.tree, ChangeView) as never)
    expect(textOf(locked)).toContain('review.pending')
    expect(typed(locked, 'MarkdownText')).toHaveLength(0)
    expect(buttonByText(locked, 'Apply change').props.disabled).toBe(true)

    pass = true
    notifyAdmissionChanged('s1', 'w')
    await settle()
    body.render()
    const unlocked = ChangeView(viewProps(body.tree, ChangeView) as never)
    expect(textOf(unlocked)).toContain('review.pass')
    expect(typed(unlocked, 'MarkdownText')[0]?.props.text).toBe('# Why')
    expect(buttonByText(unlocked, 'Apply change').props.disabled).toBe(false)
    expect(
      fetchMock.mock.calls.some(
        ([url]) => String(url).includes('session=s1') && String(url).includes('fresh=1'),
      ),
    ).toBe(true)
    body.destroy()
  })

  it('starts the review workflow from the panel retry action', async () => {
    const calls: Array<{ url: string; method: string; body?: string }> = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({
          url: String(url),
          method: init?.method ?? 'GET',
          ...(typeof init?.body === 'string' ? { body: init.body } : {}),
        })
        if (init?.method === 'POST') return response({ ok: true, overlay: 'reviewing' })
        return response({
          change: {
            ...FULL,
            review: { ...PENDING_REVIEW, overlay: 'unavailable', effective: 'unavailable' },
          },
          workspace: 'w',
          version: 0,
        })
      }),
    )
    const composer = {
      draft: '',
      draftRev: 1,
      phase: 'plain',
      attachmentIds: [] as unknown[],
      occurrences: [] as unknown[],
    }
    const writes: string[] = []
    const submits: string[] = []
    const facade = {
      setDraft(text: string) {
        composer.draft = text
        composer.draftRev += 1
        writes.push(text)
      },
      state: { getSnapshot: () => ({ ...composer }) },
      actions: {
        setDraft(text: string) {
          facade.setDraft(text)
        },
        submit() {
          submits.push(composer.draft)
        },
        captureInsertion: () => ({ draftRev: composer.draftRev }),
      },
    }
    const handoff = createHandoff(
      { scope: (id: string) => (id === 's1' ? { remote: {} } : undefined) },
      { input: { for: () => facade } },
      { openResource: () => {} },
    )
    const tab = fakeTab(changeAddress('add-auth'))
    const body = mount(ChangeBody as never, changeProps({ tab: tab.tab, handoff }) as never)
    body.render()
    await settle()
    body.render()
    const view = ChangeView(viewProps(body.tree, ChangeView) as never)
    click(buttonByText(view, 'review.retry') as Found)
    await settle()
    expect(
      calls.some((call) => call.method === 'POST' && call.body?.includes('retry-review')),
    ).toBe(true)
    expect(writes).toHaveLength(1)
    expect(writes[0]).toContain('add-auth')
    expect(writes[0]).toContain('independent spec review')
    expect(submits).toEqual([writes[0]])
    body.destroy()
  })

  it('does not start a panel retry workflow or reload after the body unmounts', async () => {
    let resolvePost: ((value: Response) => void) | undefined
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        return new Promise<Response>((resolve) => {
          resolvePost = resolve
        })
      }
      return Promise.resolve(
        response({
          change: {
            ...FULL,
            review: { ...PENDING_REVIEW, overlay: 'unavailable', effective: 'unavailable' },
          },
          workspace: 'w',
          version: 0,
        }),
      )
    })
    vi.stubGlobal('fetch', fetchMock)
    const startReview = vi.fn()
    const tab = fakeTab(changeAddress('add-auth'))
    const body = mount(
      ChangeBody as never,
      changeProps({
        tab: tab.tab,
        handoff: { draft: () => {}, open: () => {}, startReview },
      }) as never,
    )
    body.render()
    await settle()
    body.render()
    click(
      buttonByText(ChangeView(viewProps(body.tree, ChangeView) as never), 'review.retry') as Found,
    )
    await settle()
    expect(resolvePost).toBeDefined()
    const callsAfterClick = fetchMock.mock.calls.length
    body.destroy()
    resolvePost?.(response({ ok: true, overlay: 'reviewing' }))
    await settle()
    expect(startReview).not.toHaveBeenCalled()
    expect(fetchMock.mock.calls.length).toBe(callsAfterClick)
  })

  it('does not let a panel retry from a replaced session update it when the POST returns', async () => {
    let resolvePost: ((value: Response) => void) | undefined
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        return new Promise<Response>((resolve) => {
          resolvePost = resolve
        })
      }
      return Promise.resolve(
        response({
          change: {
            ...FULL,
            review: { ...PENDING_REVIEW, overlay: 'unavailable', effective: 'unavailable' },
          },
          workspace: 'w',
          version: 0,
        }),
      )
    })
    vi.stubGlobal('fetch', fetchMock)
    const startReview = vi.fn()
    const handoff = { draft: () => {}, open: () => {}, startReview }
    const tabA = fakeTab(changeAddress('add-auth'))
    const tabB = fakeTab(changeAddress('add-auth'))
    const body = mount(
      ChangeBody as never,
      changeProps({ tab: tabA.tab, sessionId: 'A', handoff }) as never,
    )
    body.render()
    await settle()
    body.render()
    click(
      buttonByText(ChangeView(viewProps(body.tree, ChangeView) as never), 'review.retry') as Found,
    )
    await settle()
    expect(resolvePost).toBeDefined()
    body.render(changeProps({ tab: tabB.tab, sessionId: 'B', handoff }) as never)
    body.render()
    await settle()
    body.render()
    body.render(changeProps({ tab: tabA.tab, sessionId: 'A', handoff }) as never)
    body.render()
    await settle()
    body.render()
    const callsBeforePost = fetchMock.mock.calls.length
    resolvePost?.(response({ ok: true, overlay: 'reviewing' }))
    await settle()
    body.render()
    expect(startReview).not.toHaveBeenCalled()
    expect(fetchMock.mock.calls.length).toBe(callsBeforePost)
    body.destroy()
  })

  it('offers draft discussion and retry when the session overlay is unavailable', () => {
    const actions: string[] = []
    const unavailableReview = {
      ...PENDING_REVIEW,
      overlay: 'unavailable' as const,
      effective: 'unavailable' as const,
    }
    const tree = ChangeView(
      changeViewProps({
        change: { ...FULL, review: unavailableReview },
        onReviewAction: (action) => actions.push(action),
      }),
    )
    const text = textOf(tree)
    expect(text).toContain('review.unavailable')
    expect(text).not.toContain('# Why')
    click(buttonByText(tree, 'review.draft'))
    click(buttonByText(tree, 'review.retry'))
    expect(actions).toEqual(['discuss-draft', 'retry-review'])
    expect(buttonByText(tree, 'Apply change').props.disabled).toBe(true)
  })

  it('relocks a stale PASS', () => {
    const staleReview = {
      ...PENDING_REVIEW,
      canonical: { state: 'stale' as const, reason: 'plan inputs changed after review' },
      effective: 'stale' as const,
    }
    const tree = ChangeView(changeViewProps({ change: { ...FULL, review: staleReview } }))
    expect(textOf(tree)).toContain('review.stale')
    expect(textOf(tree)).not.toContain('# Why')
    expect(buttonByText(tree, 'Apply change').props.disabled).toBe(true)
  })

  it('keeps archived changes readable without requiring any recognized review record', () => {
    for (const review of [undefined, PENDING_REVIEW] as const) {
      const tree = ChangeView(
        changeViewProps({
          change: { ...ARCHIVED, review },
          artifact: 'proposal',
        }),
      )
      expect(textOf(tree)).not.toContain('review.title')
      expect(typed(tree, 'MarkdownText')[0]?.props.text).toBe('# Why')
    }
  })

  it('disables Apply on cards without current PASS and explains the reason', () => {
    const pendingRow = row('add-auth', 'in-progress', 4, 12, EMPTY_PRESENCE, {
      phase: 'planning',
      review: PENDING_REVIEW,
    })
    const tree = RootView(rootProps({ changes: { phase: 'ready', value: listOf([pendingRow]) } }))
    const card = cardButtons(tree)[0]
    if (card === undefined) throw new Error('card missing')
    const apply = typed(card, 'Button').find((node) => node.props.children === 'Apply')
    expect(apply?.props.disabled).toBe(true)
    expect(apply?.props.title).toBe('change.applyNeedsReview')
    const gutter = nodes(card).find((node) => node.props.className === 'dsh-openspec-change-gutter')
    expect(textOf(gutter)).not.toContain('review.')
  })
})

describe('OpenSpec panel data layer', () => {
  it('decodes a legacy list response and derives the missing totals', async () => {
    const fetchMock = vi.fn(async () =>
      response({
        changes: [
          {
            name: 'add-auth',
            completedTasks: 4,
            totalTasks: 12,
            status: 'in-progress',
          },
        ],
      }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const decoded = await requestChangeList('s1')
    expect(decoded.changes).toHaveLength(1)
    expect(decoded.changes[0]?.phase).toBeUndefined()
    expect(phaseOf(decoded.changes[0] as ChangeRow)).toBe('applying')
    expect(decoded.archived).toEqual([])
    expect(decoded.counts).toEqual({ active: 1, archived: 0, capabilities: 0 })
    expect(decoded.changes[0]?.deltaCapabilities).toBeUndefined()
    expect(fetchMock).toHaveBeenCalledWith(
      `${CHANGES_PATH}?session=s1&active=1`,
      expect.objectContaining({ credentials: 'same-origin' }),
    )
  })

  it('decodes the additive list response with archive rows and counts', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        response({
          changes: [
            {
              ...row('add-auth', 'in-progress', 4, 12, EMPTY_PRESENCE, {
                phase: 'applying',
                deltaCapabilities: ['auth', 'identity/auth'],
              }),
              // A removed engine's review fields are ignored, not decoded onto the row.
              review: {
                spec: {
                  verdict: 'PASS',
                  current: true,
                  at: '2026-11-05T15:00:00',
                  findings: 0,
                  reviewer: 'codex',
                },
                tasks: { checked: 12, passed: 10, missing: ['2.1'] },
              },
            },
          ],
          archived: [ARCHIVED_ROW],
          counts: { active: 2, archived: 34, capabilities: 19 },
          reviewAvailable: true,
        }),
      ),
    )
    const decoded = await requestChangeList('s1')
    expect(decoded.changes).toHaveLength(1)
    expect(decoded.changes[0]).not.toHaveProperty('review')
    expect(decoded).not.toHaveProperty('reviewAvailable')
    expect(decoded.changes[0]?.deltaCapabilities).toEqual(['auth', 'identity/auth'])
    expect(decoded.archived[0]?.name).toBe(ARCHIVED_ROW.name)
    expect(decoded.archived[0]?.archivedAt).toBe('2026-10-27')
    expect(decoded.archived[0]?.summary).toBe('Add the admin indicator to the app.')
    expect(decoded.archived[0]?.commit).toEqual(COMMIT)
    expect(decoded.counts).toEqual({ active: 2, archived: 34, capabilities: 19 })
  })

  it('keeps a commit page only when the host sends a web link', async () => {
    const page = 'https://github.com/o/r/commit/7e87448'
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        response({
          changes: [
            row('with-link', 'in-progress', 1, 2, EMPTY_PRESENCE, {
              commit: { ...COMMIT, url: page },
            }),
            row('with-script', 'in-progress', 1, 2, EMPTY_PRESENCE, {
              commit: { ...COMMIT, url: 'javascript:alert(1)' },
            }),
          ],
          archived: [],
          counts: { active: 2, archived: 0, capabilities: 0 },
        }),
      ),
    )
    const decoded = await requestChangeList('s1')
    expect(decoded.changes[0]?.commit?.url).toBe(page)
    expect(decoded.changes[1]?.commit).toEqual(COMMIT)
  })

  it('builds the root watch addresses from a row and its delta capabilities', () => {
    const active = row('add-auth', 'in-progress', 4, 12, EMPTY_PRESENCE, {
      deltaCapabilities: ['auth', 'identity/auth'],
    })
    expect(changeListWatchAddresses('s1', [active])).toEqual([
      fileAddress('s1', 'openspec/changes/add-auth/proposal.md'),
      fileAddress('s1', 'openspec/changes/add-auth/design.md'),
      fileAddress('s1', 'openspec/changes/add-auth/tasks.md'),
      fileAddress('s1', 'openspec/changes/add-auth/reviews/spec-review.md'),
      fileAddress('s1', 'openspec/changes/add-auth/reviews/integration-review.md'),
      fileAddress('s1', 'openspec/changes/add-auth/reviews'),
      fileAddress('s1', 'openspec/changes/add-auth/design/approved'),
      fileAddress('s1', 'openspec/changes/add-auth/specs/auth/spec.md'),
      fileAddress('s1', 'openspec/changes/add-auth/specs/identity/auth/spec.md'),
    ])
    expect(changeListWatchAddresses('s1', [active])[0]).toBe(
      'dsh-resource://file/session/s1/openspec/changes/add-auth/proposal.md',
    )
    // An older host omits the field: only the three fixed artifacts are observed.
    expect(changeListWatchAddresses('s1', [row('older', 'in-progress')])).toEqual([
      fileAddress('s1', 'openspec/changes/older/proposal.md'),
      fileAddress('s1', 'openspec/changes/older/design.md'),
      fileAddress('s1', 'openspec/changes/older/tasks.md'),
      fileAddress('s1', 'openspec/changes/older/reviews/spec-review.md'),
      fileAddress('s1', 'openspec/changes/older/reviews/integration-review.md'),
      fileAddress('s1', 'openspec/changes/older/reviews'),
      fileAddress('s1', 'openspec/changes/older/design/approved'),
    ])
    // Archived rows contribute no address.
    expect(changeListWatchAddresses('s1', [ARCHIVED_ROW])).toEqual([])
  })

  it('derives every phase and prefers an explicit host phase', () => {
    expect(derivePhase({ status: 'no-tasks' })).toBe('planning')
    expect(derivePhase({ status: 'in-progress', completedTasks: 0, totalTasks: 0 })).toBe(
      'planning',
    )
    expect(derivePhase({ status: 'in-progress', completedTasks: 0, totalTasks: 3 })).toBe(
      'ready-to-apply',
    )
    expect(derivePhase({ status: 'in-progress', completedTasks: 4, totalTasks: 12 })).toBe(
      'applying',
    )
    expect(derivePhase({ status: 'in-progress', completedTasks: 12, totalTasks: 12 })).toBe(
      'complete',
    )
    expect(derivePhase({ status: 'complete', completedTasks: 3, totalTasks: 3 })).toBe('complete')
    expect(derivePhase({ status: 'in-progress', archived: true })).toBe('archived')
    expect(phaseOf(row('a', 'complete', 1, 1, EMPTY_PRESENCE, { phase: 'planning' }))).toBe(
      'planning',
    )
  })

  it('decodes a renamed delta and its from/to pair', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        response({
          change: {
            name: 'add-auth',
            status: 'in-progress',
            completedTasks: 4,
            totalTasks: 12,
            artifacts: { proposal: '# Why', design: null, tasks: null },
            specs: [],
            deltas: [
              {
                capability: 'auth',
                operation: 'RENAMED',
                requirements: [],
                rename: { from: 'Old name', to: 'New name' },
              },
              {
                capability: 'auth',
                operation: 'ADDED',
                requirements: [
                  { name: 'New requirement', text: 'The system MUST keep it.', scenarios: [] },
                ],
              },
            ],
            modified: '2026-11-05T14:03:00',
          },
        }),
      ),
    )
    const change = await requestChange('s1', 'add-auth')
    expect(change.deltas).toHaveLength(2)
    expect(change.deltas?.[0]).toMatchObject({
      capability: 'auth',
      operation: 'RENAMED',
      requirements: [],
      rename: { from: 'Old name', to: 'New name' },
    })
    expect(change.deltas?.[1]?.requirements[0]?.name).toBe('New requirement')
    expect(change.archived).toBeUndefined()
    expect(change.summary).toBeUndefined()
  })

  it('decodes the task files the checklist must parse', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        response({
          change: {
            name: 'add-auth',
            status: 'in-progress',
            completedTasks: 1,
            totalTasks: 2,
            artifacts: { proposal: '# Why', design: null, tasks: '## A\n- [x] one' },
            specs: [],
            deltas: [],
            taskFiles: [
              { path: 'openspec/changes/add-auth/tasks.md', body: '## A\n- [x] one' },
              { path: 'openspec/changes/add-auth/tasks/nested.md', body: '## B\n- [ ] two' },
            ],
            modified: null,
          },
        }),
      ),
    )
    const change = await requestChange('s1', 'add-auth')
    expect(change.taskFiles).toEqual([
      { path: 'openspec/changes/add-auth/tasks.md', body: '## A\n- [x] one' },
      { path: 'openspec/changes/add-auth/tasks/nested.md', body: '## B\n- [ ] two' },
    ])
  })

  it('requests an archived change through the same route with the archived flag', async () => {
    const fetchMock = vi.fn(async () => response({ change: ARCHIVED }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(
      requestChange('s1', '2026-10-27-add-admin-indicator', true),
    ).resolves.toMatchObject({ name: ARCHIVED.name, archived: true, archivedAt: '2026-10-27' })
    expect(fetchMock).toHaveBeenCalledWith(
      `${CHANGE_PATH}?session=s1&name=2026-10-27-add-admin-indicator&archived=1`,
      expect.objectContaining({ credentials: 'same-origin' }),
    )
  })

  it('decodes legacy capability responses without the structured fields', async () => {
    const fetchMock = vi.fn(async (url: string) =>
      url.includes('id=auth')
        ? response({
            capability: {
              id: 'auth',
              requirementCount: 2,
              body: '# a',
              modified: '2026-11-05T14:03:00',
            },
          })
        : response({ capabilities: [{ id: 'auth', requirementCount: 2 }] }),
    )
    vi.stubGlobal('fetch', fetchMock)
    await expect(requestCapabilities('s1')).resolves.toMatchObject({
      capabilities: [{ id: 'auth', requirementCount: 2 }],
    })
    await expect(requestCapability('s1', 'auth')).resolves.toMatchObject({
      id: 'auth',
      requirementCount: 2,
      body: '# a',
      requirements: [],
      history: [],
    })
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      `${SPECS_PATH}?session=s1`,
      expect.objectContaining({ headers: { accept: 'application/json' } }),
    )
  })

  it('searches case-insensitively and treats a missing summary as absent', () => {
    expect(matchesQuery('AUTH', 'add-auth', null)).toBe(true)
    expect(matchesQuery('  auth  ', 'ADD-AUTH')).toBe(true)
    expect(matchesQuery('billing', 'add-auth')).toBe(false)
    expect(matchesQuery('', 'anything')).toBe(true)
    expect(matchesQuery('purpose', undefined, 'A Purpose Here')).toBe(true)
    expect(summaryText(undefined)).toBeNull()
    expect(summaryText('   ')).toBeNull()
    expect(summaryText('  one line  ')).toBe('one line')
    const withoutSummary = row('add-auth', 'in-progress', 1, 2)
    expect(withoutSummary.summary).toBeUndefined()
  })

  it('formats relative update facts and ISO dates', () => {
    expect(relativeLabel(null, NOW)).toBeNull()
    expect(relativeLabel('not-a-date', NOW)).toBeNull()
    expect(relativeLabel('2026-11-05T17:00:00', NOW)).toBe('just now')
    expect(relativeLabel('2026-11-05T16:55:00', NOW)).toBe('5m ago')
    expect(relativeLabel('2026-11-05T14:03:00', NOW)).toBe('2h ago')
    expect(relativeLabel('2026-11-03T17:00:00', NOW)).toBe('2d ago')
    expect(relativeLabel('2026-09-05T17:00:00', NOW)).toBe('2mo ago')
    expect(relativeLabel('2025-11-05T17:00:00', NOW)).toBe('1y ago')
    expect(relativeLabel('2025-11-05T17:00:00', NOW)).toBe('1y ago')
    expect(isoDate('2026-10-27T10:00:00Z')).toBe('2026-10-27')
    expect(isoDate('2026-10-27')).toBe('2026-10-27')
    expect(isoDate(null)).toBeNull()
    expect(isoDate('nonsense')).toBeNull()
  })

  it('sorts archive newest first and history newest first', () => {
    expect(sortArchived([OLDER_ARCHIVED_ROW, ARCHIVED_ROW]).map((entry) => entry.name)).toEqual([
      ARCHIVED_ROW.name,
      OLDER_ARCHIVED_ROW.name,
    ])
    const history: HistoryEntry[] = [
      { name: 'old', date: '2026-09-01', completedTasks: 1, totalTasks: 1, commit: null },
      { name: 'new', date: '2026-10-27', completedTasks: 5, totalTasks: 5, commit: COMMIT },
    ]
    expect(sortHistory(history).map((entry) => entry.name)).toEqual(['new', 'old'])
  })

  it('treats nested task files as the Tasks artifact', () => {
    const nested: ChangeDetail = {
      ...FULL,
      deltas: [],
      specs: [],
      artifacts: { proposal: null, design: null, tasks: null },
      presence: { proposal: false, design: false, tasks: false, specs: 0 },
      taskFiles: [
        { path: 'openspec/changes/add-auth/tasks/nested.md', body: '## Nested\n- [ ] one' },
      ],
    }
    expect(hasArtifact(nested, 'tasks')).toBe(true)
    expect(initialArtifact(nested)).toBe('tasks')
    // CLI-confirmed active tasks keep the tab available before any file is known.
    expect(hasArtifact({ ...nested, taskFiles: [] }, 'tasks')).toBe(true)
    // An archived change with no local task file has no Tasks artifact.
    expect(hasArtifact({ ...nested, archived: true, taskFiles: [] }, 'tasks')).toBe(false)
    // The header's local walk enables the tab before the bodies arrive.
    expect(
      hasArtifact(
        { ...nested, taskFiles: [], taskFilePaths: ['openspec/changes/a/tasks/1.md'] },
        'tasks',
      ),
    ).toBe(true)
  })

  it('sorts unfinished changes before complete ones, stable within each group', () => {
    const rows = [
      row('complete-a', 'complete'),
      row('open-b', 'in-progress'),
      row('complete-c', 'complete'),
      row('open-d', 'no-tasks'),
    ]
    expect(sortChanges(rows).map((entry) => entry.name)).toEqual([
      'open-b',
      'open-d',
      'complete-a',
      'complete-c',
    ])
  })

  it('builds the file addresses and watched paths the panel observes', () => {
    expect(fileAddress('s1', 'openspec/changes/add-auth/tasks.md')).toBe(
      'dsh-resource://file/session/s1/openspec/changes/add-auth/tasks.md',
    )
    expect(fileAddress('s1', 'openspec/changes/add-auth/specs/auth/spec.md')).toBe(
      'dsh-resource://file/session/s1/openspec/changes/add-auth/specs/auth/spec.md',
    )
  })

  it('builds stable opaque observation tokens from relative paths and live versions', () => {
    const tasks = fileAddress('s1', 'openspec/changes/add-auth/tasks.md')
    const proposal = fileAddress('s1', 'openspec/changes/add-auth/proposal.md')
    const token = observationFreshness([
      [tasks, 'v2'],
      [proposal, 'v1'],
    ])
    const encoded = (token as { observe: string }).observe
    expect(encoded).toMatch(/^[0-9a-f]{16}@v1\n[0-9a-f]{16}@v2$/u)
    expect(encoded).not.toContain('openspec')
    expect(encoded).not.toContain('add-auth')
    expect(encoded).not.toContain('/')
    expect(token).toEqual(
      observationFreshness([
        [fileAddress('s2', 'openspec/changes/add-auth/proposal.md'), 'v1'],
        [fileAddress('s2', 'openspec/changes/add-auth/tasks.md'), 'v2'],
      ]),
    )
    expect(token).not.toEqual(
      observationFreshness([
        [tasks, 'v3'],
        [proposal, 'v1'],
      ]),
    )
    expect(observationFreshness([[tasks, undefined]])).not.toEqual(
      observationFreshness([[tasks, 'v2']]),
    )
    expect(observationFreshness([])).toBe(true)
  })

  it('remembers the root segment in injected storage', () => {
    const { storage, values } = memoryStorage()
    expect(readSegment(storage, 's1')).toBeUndefined()
    expect(readSegment(undefined, 's1')).toBeUndefined()
    writeSegment(storage, 's1', 'specs')
    expect(readSegment(storage, 's1')).toBe('specs')
    expect(values.get(segmentStorageKey('s1'))).toBe('specs')
    expect(readSegment(storage, 's2')).toBeUndefined()
    writeSegment(storage, 's2', 'archive')
    expect(readSegment(storage, 's1')).toBe('specs')
    expect(readSegment(storage, 's2')).toBe('archive')
    values.set(segmentStorageKey('s1'), 'nonsense')
    expect(isRootSegment('nonsense')).toBe(false)
    expect(readSegment(storage, 's1')).toBeUndefined()
    const throwing: SegmentStorage = {
      getItem: () => {
        throw new Error('blocked')
      },
      setItem: () => {
        throw new Error('blocked')
      },
    }
    expect(readSegment(throwing, 's1')).toBeUndefined()
    expect(() => writeSegment(throwing, 's1', 'changes')).not.toThrow()
    expect(initialRootSegment('specs', 'archive')).toBe('specs')
    expect(initialRootSegment('changes', 'archive')).toBe('archive')
    expect(initialRootSegment('changes', undefined)).toBe('changes')
  })
})

describe('OpenSpec panel renderers', () => {
  it('renders inline code, strong, emphasis, and http links', () => {
    const tree = InlineText({
      text: 'Use `administrator`, **bold**, *em*, and [docs](https://example.com/docs).',
    })
    expect(textOf(tree)).toBe('Use administrator, bold, em, and docs.')
    expect(textOf(tree)).not.toContain('`')
    expect(nodes(tree).find((node) => node.type === 'code')?.props.children).toBe('administrator')
    expect(nodes(tree).some((node) => node.type === 'strong')).toBe(true)
    expect(nodes(tree).some((node) => node.type === 'em')).toBe(true)
    const link = nodes(tree).find((node) => node.type === 'a')
    expect(link?.props.href).toBe('https://example.com/docs')
    expect(link?.props.target).toBe('_blank')
  })

  it('renders nested formatting inside strong, emphasis, and links', () => {
    const strongTree = InlineText({ text: '**Use `probe`.**' })
    expect(textOf(strongTree)).toBe('Use probe.')
    expect(nodes(strongTree).find((node) => node.type === 'code')?.props.children).toBe('probe')
    const emphasisTree = InlineText({ text: '*The system SHALL comply.*' })
    expect(textOf(emphasisTree)).toBe('The system SHALL comply.')
    expect(
      nodes(emphasisTree).some(
        (node) => node.type === 'span' && node.props.className === 'dsh-openspec-keyword',
      ),
    ).toBe(true)
    const linkTree = InlineText({ text: '[`docs`](https://example.com/docs)' })
    expect(textOf(linkTree)).toBe('docs')
    expect(nodes(linkTree).some((node) => node.type === 'code')).toBe(true)
  })

  it('keeps asterisks inside nested inline code', () => {
    const strong = InlineText({ text: '**Use `*.ts`.**' })
    expect(textOf(strong)).toBe('Use *.ts.')
    expect(nodes(strong).find((node) => node.type === 'code')?.props.children).toBe('*.ts')
    expect(nodes(strong).some((node) => node.type === 'strong')).toBe(true)
    const emphasis = InlineText({ text: '*Run `a * b`.*' })
    expect(textOf(emphasis)).toBe('Run a * b.')
    expect(nodes(emphasis).find((node) => node.type === 'code')?.props.children).toBe('a * b')
    expect(nodes(emphasis).some((node) => node.type === 'em')).toBe(true)
  })

  it('marks SHALL, MUST, and MUST NOT without changing the text', () => {
    const source = 'The system SHALL keep it; a client MUST NOT lose it; lower-case shall stays.'
    const tree = InlineText({ text: source })
    expect(textOf(tree)).toBe(source)
    const keywords = nodes(tree).filter(
      (node) => node.type === 'span' && node.props.className === 'dsh-openspec-keyword',
    )
    expect(keywords.map((node) => node.props.children)).toEqual(['SHALL', 'MUST NOT'])
  })

  it('renders a requirement with several labelled scenarios', () => {
    const requirement: Requirement = {
      name: 'Long requirement',
      text: 'The system MUST branch.',
      scenarios: [
        {
          name: 'First',
          rawText: '- **WHEN** one\n- **THEN** two\n- **AND** three\n- **BUT** not four',
        },
        { name: 'Second', rawText: '- **WHEN** five\n- **THEN** six' },
      ],
    }
    const tree = RequirementList({ requirements: [requirement], query: '', t, onQuery: () => {} })
    const text = textOf(tree)
    expect(text).toContain('Long requirement')
    expect(text).toContain('Scenario: First')
    expect(text).toContain('Scenario: Second')
    const tags = nodes(tree).filter(
      (node) => node.type === 'span' && node.props.className === 'dsh-openspec-step-tag',
    )
    expect(tags.map((node) => node.props.children)).toEqual([
      'WHEN',
      'THEN',
      'AND',
      'BUT',
      'WHEN',
      'THEN',
    ])
  })

  it('renders a requirement without scenarios and keeps its inline code', () => {
    const tree = RequirementList({
      requirements: [
        { name: 'No scenarios', text: 'The system SHALL call `probe` once.', scenarios: [] },
      ],
      query: '',
      t,
      onQuery: () => {},
    })
    expect(textOf(tree)).toContain('No scenarios')
    expect(textOf(tree)).not.toContain('Scenario:')
    expect(nodes(tree).find((node) => node.type === 'code')?.props.children).toBe('probe')
  })

  it('filters more than twelve requirements and states an empty match', () => {
    const requirements: Requirement[] = Array.from({ length: 13 }, (_value, index) => ({
      name: `Requirement ${String(index + 1)}`,
      text: `The system SHALL do step ${String(index + 1)}.`,
      scenarios: [],
    }))
    const base = { requirements, t, onQuery: () => {} }
    const all = RequirementList({ ...base, query: '' })
    expect(typed(all, 'Input')).toHaveLength(1)
    expect(textOf(all)).toContain('Requirement 13')
    const filtered = RequirementList({ ...base, query: 'requirement 7' })
    expect(textOf(filtered)).toContain('Requirement 7')
    expect(textOf(filtered)).not.toContain('Requirement 8')
    const empty = RequirementList({ ...base, query: 'nothing' })
    expect(textOf(empty)).toContain('No requirements match this filter.')
  })

  it('does not filter twelve or fewer requirements', () => {
    const requirements: Requirement[] = Array.from({ length: 12 }, (_value, index) => ({
      name: `Requirement ${String(index + 1)}`,
      text: 'The system SHALL do it.',
      scenarios: [],
    }))
    const tree = RequirementList({ requirements, query: '', t, onQuery: () => {} })
    expect(typed(tree, 'Input')).toHaveLength(0)
    expect(textOf(tree)).toContain('Requirement 12')
  })

  it('renders task groups with per-group done/total and step marks', () => {
    const content = [
      '## First',
      '- [x] alpha',
      '- [ ] beta',
      '## Second',
      '- [x] gamma',
      '- [x] delta',
      '- [ ] epsilon',
      '- [x] zeta',
      '## Third',
      '- [ ] eta',
    ].join('\n')
    const tree = TaskChecklist({ content, completedTasks: 4, totalTasks: 7, t })
    const text = textOf(tree)
    expect(text).toContain('First')
    expect(text).toContain('Second')
    expect(text).toContain('Third')
    expect(text).toContain('1/2')
    expect(text).toContain('3/4')
    expect(text).toContain('0/1')
    const steps = typed(tree, 'StateDot')
    expect(steps).toHaveLength(7)
    expect(steps.filter((step) => step.props.state === 'done')).toHaveLength(4)
    expect(steps.filter((step) => step.props.state === 'idle')).toHaveLength(3)
    expect(steps.every((step) => step.props.appearance === 'step')).toBe(true)
    expect(
      nodes(tree).some(
        (node) =>
          node.type === 'span' &&
          typeof node.props.className === 'string' &&
          node.props.className.includes('dsh-openspec-task-done'),
      ),
    ).toBe(true)
  })

  it('parses the pinned CLI task grammar to the same 2/3 the CLI reports', () => {
    const content = '* [x] done\n1. [ ] pending\n- [X] also done'
    expect(parseTaskLines(content)).toEqual([
      { done: true, description: 'done' },
      { done: false, description: 'pending' },
      { done: true, description: 'also done' },
    ])
    const tree = TaskChecklist({ content, completedTasks: 2, totalTasks: 3, t })
    expect(textOf(tree)).toContain('2/3')
  })

  it('counts every checkbox form and skips link bullets', () => {
    const content = [
      '- [Some doc](./doc.md)',
      '- [A](https://example.com)',
      '  - [~] waiting',
      '2) [ ] ordered',
      '+ [] empty',
      '- [ x ] padded',
      '- [1] unusual',
      '- [x] real',
    ].join('\n')
    const tasks = parseTaskLines(content)
    expect(tasks).toEqual([
      { done: false, description: 'waiting' },
      { done: false, description: 'ordered' },
      { done: false, description: 'empty' },
      { done: true, description: 'padded' },
      { done: false, description: 'unusual' },
      { done: true, description: 'real' },
    ])
    expect(parseTaskGroups(content)).toHaveLength(1)
  })

  it('groups CRLF task files by their headings', () => {
    const groups = parseTaskGroups('## First\r\n- [x] a\r\n## Second\r\n- [ ] b')
    expect(groups.map((group) => group.title)).toEqual(['First', 'Second'])
    expect(groups.map((group) => group.tasks.length)).toEqual([1, 1])
    expect(groups[1]?.tasks[0]).toEqual({ done: false, description: 'b' })
  })

  it('states when tasks are not written and names an unparsed remainder', () => {
    expect(textOf(TaskChecklist({ content: null, completedTasks: 0, totalTasks: 0, t }))).toContain(
      'Not written yet.',
    )
    expect(
      textOf(
        TaskChecklist({ content: 'No checkboxes here.', completedTasks: 0, totalTasks: 0, t }),
      ),
    ).toContain('tasks not written yet')
    expect(
      textOf(
        TaskChecklist({ content: 'No checkboxes here.', completedTasks: 0, totalTasks: 3, t }),
      ),
    ).toContain('3 tasks not parsed from the file.')
    const tree = TaskChecklist({
      content: '## Group\n- [x] one\n- [ ] two',
      completedTasks: 1,
      totalTasks: 4,
      t,
    })
    expect(textOf(tree)).toContain('2 tasks not parsed from the file.')
  })
})

describe('OpenSpec panel registration', () => {
  it('registers the locale, tab type, Start card, and body when the services exist', () => {
    const fake = panelFake()
    registerPanel(fake.ctx as never)
    expect(fake.locales).toHaveLength(1)
    expect(fake.locales[0]?.namespace).toBe('dsh-studio-openspec-panel')
    expect(fake.locales[0]?.locale).toBe('en')
    expect(fake.locales[0]?.dictionary['guide.title']).toBe('OpenSpec')
    expect(fake.locales[0]?.dictionary['segment.archive']).toBe('Archive')
    // The archived detail tag stays; the old derived status labels are gone.
    expect(fake.locales[0]?.dictionary['phase.archived']).toBe('archived')
    expect(fake.locales[0]?.dictionary).not.toHaveProperty('phase.applying')
    expect(fake.locales[0]?.dictionary).not.toHaveProperty('phase.complete')
    expect(
      Object.entries(fake.locales[0]?.dictionary ?? {}).filter(([key]) =>
        key.startsWith('life.phase.'),
      ),
    ).toEqual([
      ['life.phase.explore', 'Explore'],
      ['life.phase.propose', 'Propose'],
      ['life.phase.review', 'Review'],
      ['life.phase.apply', 'Apply'],
      ['life.phase.verify', 'Verify'],
      ['life.phase.complete', 'Complete'],
      ['life.phase.archive', 'Archive'],
    ])
    expect(fake.locales[0]?.dictionary['life.completeStatus']).toBe(
      'Complete; all tasks and checks are complete. Draft the archive command to finish.',
    )
    expect(fake.locales[0]?.dictionary['life.archivePendingStatus']).toBe(
      'Ready to finish: run /openspec-archive-change <name>; the third PR syncs specs, closes evidenced tasks and archives the change.',
    )
    expect(fake.locales[0]?.dictionary['life.recordInvalidStatus']).toBe(
      'Delivery record is invalid; managed Apply writes stay closed.',
    )
    expect(fake.locales[0]?.dictionary['life.doneDoneStatus']).toBe(
      'Done-Done: implementation is merged, release is confirmed, specs synced and the change archived.',
    )
    expect(fake.locales[0]?.dictionary['life.doneDoneStatus']).not.toMatch(
      /\b(?:two|three|2|3)\s+PRs?\b/iu,
    )
    expect(fake.locales[0]?.dictionary['review.completeCopy']).toBe(
      'Current independent spec review PASS; all tasks are complete; the archive command draft is available.',
    )
    for (const removed of [
      'change.archiving',
      'change.archiveRefused',
      'change.archiveImplementationOpen',
      'change.archiveIncomplete',
    ]) {
      expect(fake.locales[0]?.dictionary).not.toHaveProperty(removed)
    }
    expect(fake.locales[0]?.dictionary['life.archivedStatus']).toBe(
      'Archive complete; the change is read-only.',
    )
    // The plain task label and the planning action ship in this dictionary, with no review copy.
    expect(fake.locales[0]?.dictionary['change.tasks']).toBe('tasks')
    expect(fake.locales[0]?.dictionary['change.finishPlan']).toBe('Finish plan')
    expect(fake.locales[0]?.dictionary['change.finishPlanHint']).toBe(
      'Click to ask the agent to finish the plan',
    )
    expect(fake.locales[0]?.dictionary).not.toHaveProperty('review.specPass')
    expect(fake.locales[0]?.dictionary).not.toHaveProperty('change.reviewed')
    expect(fake.locales[0]?.dictionary['capability.historyEmpty']).toBe(
      'No archived change produced this capability.',
    )
    expect(fake.tabs).toHaveLength(1)
    const definition = fake.tabs[0]
    expect(definition?.id).toBe(OPENSPEC_ID)
    expect(definition?.kind).toBe(OPENSPEC_KIND)
    expect(definition?.patterns).toEqual([ROOT_ADDRESS, 'dsh-resource://openspec/**'])
    expect(definition?.priority).toBe('extension')
    expect(definition?.canOpen?.(ROOT_ADDRESS)).toBe(true)
    expect(definition?.canOpen?.(SPECS_ADDRESS)).toBe(true)
    expect(definition?.canOpen?.(changeAddress('add-auth'))).toBe(true)
    expect(definition?.canOpen?.(archivedChangeAddress('add-auth'))).toBe(true)
    expect(definition?.canOpen?.('sidebar://files')).toBe(false)
    expect(definition?.guide).toHaveLength(1)
    expect(definition?.guide?.[0]).toMatchObject({
      id: 'open',
      commandId: 'openspec.panel',
      order: 10,
    })
    expect(definition?.guide?.[0]?.title()).toBe('OpenSpec')
    expect(definition?.guide?.[0]?.description?.()).toContain('OpenSpec')
    expect(fake.injections).toEqual([
      'sidebar.right.pane.tab',
      'conversation.input.dock',
      'plugins.row.config',
    ])
    expect(fake.slotOptions[0]).toMatchObject({
      name: 'sidebar.right.pane.tab',
      key: OPENSPEC_ID,
      locale: 'dsh-studio-openspec-panel',
    })
    expect(typeof fake.bodies[0]).toBe('function')
  })

  it('registers nothing and raises nothing without the right-sidebar services', () => {
    const fake = panelFake(false)
    expect(() => registerPanel(fake.ctx as never)).not.toThrow()
    expect(fake.tabs).toEqual([])
    expect(fake.locales).toEqual([])
    expect(fake.injections).toEqual([])
  })

  it('activates the panel through apply with the exact service list', () => {
    const fake = panelFake()
    expect(() => apply(fake.ctx as never)).not.toThrow()
    expect(fake.injects).toEqual([
      ['sidebarRight', 'sidebarRightTabs', 'slots', 'locale', 'resources'],
    ])
    expect(fake.commands).toEqual([])
    expect(fake.locales).toHaveLength(1)
    expect(fake.tabs).toHaveLength(1)
    expect(fake.bodies).toHaveLength(4)
    expect(fake.slotOptions.map((option) => option.key)).toEqual([
      OPENSPEC_ID,
      undefined,
      '@dsh-studio/setup#dsh-studio-openspec',
      '@dsh-studio/plugin-openspec#dsh-studio-openspec',
    ])
    expect(fake.slotOptions[1]).toMatchObject({
      name: 'conversation.input.dock',
      id: OPENSPEC_ID,
      order: 5,
      locale: 'dsh-studio-openspec-panel',
    })
  })

  it('registers no command or panel without the right-sidebar services', () => {
    const fake = panelFake(true, false)
    expect(() => apply(fake.ctx as never)).not.toThrow()
    expect(fake.commands).toEqual([])
    expect(fake.tabs).toEqual([])
    expect(fake.locales).toEqual([])
    expect(fake.injections).toEqual([])
    expect(fake.bodies).toEqual([])
  })
})

describe('OpenSpec panel composer handoff', () => {
  it('fills the apply draft and never submits', () => {
    const drafts: string[] = []
    const submits: string[] = []
    const scope = { remote: {} }
    const handoff = createHandoff(
      { scope: (id) => (id === 's1' ? scope : undefined) },
      {
        input: {
          for() {
            return {
              setDraft(text: string) {
                drafts.push(text)
              },
              submit() {
                submits.push('submit')
              },
            }
          },
        },
      },
      { openResource: () => {} },
    )
    handoff.draft('s1', applyDraft('add-auth'))
    expect(drafts).toEqual(['/openspec-apply-change add-auth'])
    expect(submits).toEqual([])
    expect(() => handoff.draft('closed', applyDraft('add-auth'))).toThrow(/not open/)
  })

  it('submits a retry prompt only in a free composer and appends it to an occupied draft', async () => {
    const writes: string[] = []
    const submits: string[] = []
    const appended: Array<{ binding: unknown; prompt: string; when: string | undefined }> = []
    let composer = {
      draft: '',
      draftRev: 1,
      phase: 'plain',
      attachmentIds: [] as unknown[],
      occurrences: [] as unknown[],
    }
    const facade = {
      setDraft(text: string) {
        composer = { ...composer, draft: text, draftRev: composer.draftRev + 1 }
        writes.push(text)
      },
      state: { getSnapshot: () => ({ ...composer }) },
      actions: {
        setDraft(text: string) {
          facade.setDraft(text)
        },
        submit() {
          submits.push(composer.draft)
        },
        captureInsertion: () => ({ draftRev: composer.draftRev }),
      },
    }
    const handoff = createHandoff(
      {
        scope: (id) => (id === 's1' ? { remote: {} } : undefined),
        binding: () => 'binding-1',
      },
      {
        input: {
          for: () => facade,
          requestDraftInitialization(binding, options) {
            appended.push({
              binding,
              prompt: options.prompt,
              when: options.whenDraftExists,
            })
            composer = {
              ...composer,
              draft: `${composer.draft}${options.prompt}`,
              draftRev: composer.draftRev + 1,
            }
            return 'applied'
          },
        },
      },
      { openResource: () => {} },
    )
    handoff.startReview?.('s1', 'run review')
    await settle()
    expect(writes).toEqual(['run review'])
    expect(submits).toEqual(['run review'])

    composer = { ...composer, draft: 'my own notes', draftRev: composer.draftRev + 1 }
    handoff.startReview?.('s1', 'run review')
    await settle()
    expect(appended).toEqual([{ binding: 'binding-1', prompt: '\nrun review', when: 'append' }])
    expect(submits).toEqual(['run review'])
    expect(composer.draft).toBe('my own notes\nrun review')
    expect(writes).toEqual(['run review'])
  })

  it('fills the exact explore and propose drafts from the mounted root without submitting', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        response({
          changes: [],
          archived: [],
          counts: { active: 0, archived: 0, capabilities: 0 },
        }),
      ),
    )
    const drafts: string[] = []
    const submits: string[] = []
    const handoff = createHandoff(
      { scope: (id) => (id === 's1' ? { remote: {} } : undefined) },
      {
        input: {
          for() {
            return {
              setDraft(text: string) {
                drafts.push(text)
              },
              submit() {
                submits.push('submit')
              },
            }
          },
        },
      },
      { openResource: () => {} },
    )
    const body = mount(
      RootBody as never,
      {
        tab: fakeTab(ROOT_ADDRESS).tab,
        initialSegment: 'changes',
        sessionId: 's1',
        t,
        draft: (text: string) => handoff.draft('s1', text),
        open: () => {},
      } as never,
    )
    body.render()
    await settle()
    body.render()
    const view = RootView(viewProps(body.tree, RootView) as never)
    click(actionCard(view, 'Explore'))
    click(actionCard(view, 'Propose'))
    expect(drafts).toEqual(['/openspec-explore ', '/openspec-propose '])
    expect(submits).toEqual([])
    body.destroy()
  })

  it('opens resources through the sidebar when the tab action is unavailable', () => {
    const opened: string[] = []
    const handoff = createHandoff(undefined, undefined, {
      openResource: (address) => {
        opened.push(address)
      },
    })
    handoff.open(archivedChangeAddress('add-auth'))
    expect(opened).toEqual(['dsh-resource://openspec/archive-change/add-auth'])
  })
})

describe('OpenSpec root view', () => {
  it('shows the counted header and all three totals before Specs loads', async () => {
    const fetchMock = vi.fn(async (_url: string) =>
      response({
        changes: [row('add-auth', 'in-progress', 4, 12)],
        archived: [ARCHIVED_ROW],
        counts: { active: 2, archived: 34, capabilities: 19 },
      }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const body = mount(
      RootBody as never,
      {
        tab: fakeTab(ROOT_ADDRESS).tab,
        initialSegment: 'changes',
        sessionId: 's1',
        t,
        draft: () => {},
        open: () => {},
      } as never,
    )
    body.render()
    await settle()
    body.render()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0]?.[0]).toContain('/changes')
    const view = RootView(viewProps(body.tree, RootView) as never)
    const options = segmented(view).props.options as Array<{ value: string; label: string }>
    expect(options.map((option) => option.label)).toEqual(['Changes 2', 'Specs 19', 'Archive 34'])
    expect(actionCard(view, 'Explore')).toBeDefined()
    expect(actionCard(view, 'Propose')).toBeDefined()
    body.destroy()
  })

  it('shows observational runtime and official workflow diagnostics', () => {
    const tree = RootView(
      rootProps({
        changes: {
          phase: 'ready',
          value: {
            ...listOf([]),
            runtime: {
              phase: 'ready',
              selection: {
                executable: '/opt/openspec/openspec',
                version: '2.4.2',
                source: 'managed',
                generation: 1,
              },
              autoInstall: true,
              updateIntervalHours: 6,
              lastError: 'refresh failed',
              exposure: 'active',
            },
            workflows: {
              complete: true,
              workflows: {
                explore: { state: 'missing', skill: 'openspec-explore' },
                propose: {
                  state: 'overridden',
                  skill: 'openspec-propose',
                  source: 'project-agents',
                  provider: 'filesystem',
                },
                applyChange: { state: 'available', skill: 'openspec-apply-change' },
              },
            },
          },
        },
      }),
    )
    const text = textOf(tree)
    expect(text).toContain('Runtime: Ready')
    expect(text).toContain('managed 2.4.2')
    expect(text).toContain('/opt/openspec/openspec')
    expect(text).not.toContain('Explore context')
    expect(text).toContain('refresh failed')
    expect(text).toContain('official Explore skill is missing')
    expect(text).toContain('uses a local skill from filesystem')
    expect(text).not.toContain('official Apply skill is missing')
    expect(text).toContain('Retry')
  })

  it('keeps usable rows during runtime update and exposure warnings without calling the CLI unavailable', () => {
    const tree = RootView(
      rootProps({
        changes: {
          phase: 'ready',
          value: {
            ...listOf([row('add-auth', 'in-progress', 1, 2)]),
            runtime: {
              phase: 'ready',
              selection: {
                executable: '/opt/openspec/openspec',
                version: '2.4.2',
                source: 'managed',
                generation: 1,
              },
              autoInstall: true,
              updateIntervalHours: 6,
              lastError: 'update download failed',
              exposure: 'error',
              exposureError: 'PATH update refused',
            },
          },
        },
      }),
    )
    const text = textOf(tree)
    expect(text).toContain('add-auth')
    expect(text).toContain(
      'The last runtime update failed: update download failed. Version 2.4.2 remains usable; Retry later.',
    )
    expect(text).toContain(
      'DSH command exposure failed: PATH update refused. Panel operations still use the selected executable.',
    )
    expect(text).not.toContain('OpenSpec runtime is unavailable')
  })

  it('treats a different external CLI version as expected coexistence, not a runtime failure', () => {
    const tree = RootView(
      rootProps({
        changes: {
          phase: 'ready',
          value: {
            ...listOf([]),
            runtime: {
              phase: 'ready',
              selection: {
                executable: '/opt/external/openspec',
                version: '2.4.3',
                source: 'external',
                generation: 1,
              },
              autoInstall: true,
              updateIntervalHours: 6,
              exposure: 'external',
            },
          },
        },
      }),
    )
    const text = textOf(tree)
    expect(text).toContain('external 2.4.3')
    expect(text).toContain('Runtime: Ready')
    expect(text).not.toContain('OpenSpec runtime is unavailable')
    expect(text).not.toContain('The last runtime update failed')
  })

  it('renders the full read-only rulebook with runtime settings and every workflow', () => {
    const tree = RulebookView({
      t,
      rulebook: {
        runtime: {
          phase: 'ready',
          selection: {
            executable: '/opt/openspec/openspec',
            version: '2.4.2',
            source: 'managed',
            generation: 1,
          },
          autoInstall: true,
          updateIntervalHours: 6,
          cacheDir: '/opt/cache/dsh-studio/openspec',
          exposure: 'active',
          lastError: null,
        },
        workflows: [
          {
            id: 'explore',
            label: 'Explore',
            skill: 'openspec-explore',
            draft: '/openspec-explore ',
            custom: true,
            instructions: 'Two independent drafts.',
            notes: ['Appended to the delivered skill body at load time.'],
          },
          {
            id: 'propose',
            label: 'Propose',
            skill: 'openspec-propose',
            draft: '/openspec-propose ',
            custom: true,
            instructions: 'Plan PR is PR #1; three-PR flow.',
            notes: ['Plugin-owned delivery guidance.'],
          },
          {
            id: 'update',
            label: 'Update',
            skill: 'openspec-update-change',
            draft: '/openspec-update-change <name>',
            custom: true,
            instructions: 'Audit against current customizations.',
            notes: ['No panel button for Update; enter the command in chat.'],
          },
          {
            id: 'apply',
            label: 'Apply',
            skill: 'openspec-apply-change',
            draft: '/openspec-apply-change <name>',
            custom: true,
            instructions: 'Implementation PR is PR #2; archive command prepares PR #3.',
            notes: ['Plugin-owned delivery guidance.'],
          },
          {
            id: 'archive',
            label: 'Archive',
            skill: 'openspec-archive-change',
            draft: '/openspec-archive-change <name>',
            custom: true,
            instructions: 'Archive completion guidance.',
            notes: [
              'The panel Archive action only inserts the archive command into the composer; the panel never archives directly.',
            ],
          },
        ],
      },
    })
    const text = textOf(tree)
    expect(text).toContain('OpenSpec rules')
    expect(text).not.toContain('Policy revision')
    expect(text).not.toContain('Context synchronization')
    expect(text).toContain('Runtime configuration')
    expect(text).toContain('managed 2.4.2')
    expect(text).toContain('/opt/cache/dsh-studio/openspec')
    expect(text).toContain('Explore')
    expect(text).toContain('Two independent drafts.')
    expect(text).toContain('Appended to the delivered skill body at load time.')
    expect(text).toContain('Plan PR is PR #1; three-PR flow.')
    expect(text).toContain('Update')
    expect(text).toContain('/openspec-update-change <name>')
    expect(text).toContain('Audit against current customizations.')
    expect(text).toContain('No panel button for Update; enter the command in chat.')
    expect(text).toContain('/openspec-apply-change <name>')
    expect(text).toContain('Implementation PR is PR #2; archive command prepares PR #3.')
    expect(text).toContain('/openspec-archive-change <name>')
    expect(text).toContain('Archive completion guidance.')
    expect(text).toContain(
      'The panel Archive action only inserts the archive command into the composer; the panel never archives directly.',
    )
  })

  it('labels an official-only workflow and its absent panel draft', () => {
    const tree = RulebookView({
      t,
      rulebook: {
        runtime: null,
        workflows: [
          {
            id: 'update',
            label: 'Probe',
            skill: 'openspec-probe',
            draft: null,
            custom: false,
            instructions: 'Official instructions.',
            notes: [],
          },
        ],
      },
    })
    const text = textOf(tree)
    expect(text).toContain('Official skill only')
    expect(text).toContain('No panel draft')
    expect(text).toContain('Official instructions.')
  })

  it('names Update in the rulebook row summary', () => {
    const body = mount(RulebookSettings as never, { view: 'summary', t })
    body.render()
    expect(textOf(body.tree)).toContain('Explore, Propose, Update, Apply, and Archive')
  })

  it('shows a retryable error when the rulebook route is unavailable', async () => {
    const fetchMock = vi.fn(async () => response({}, false, 503))
    vi.stubGlobal('fetch', fetchMock)
    const body = mount(RulebookSettings as never, { view: 'page', t })
    body.render()
    await settle()
    body.render()
    const text = textOf(body.tree)
    expect(text).toContain('The OpenSpec rules could not be loaded')
    expect(text).toContain('Retry')
    const retry = typed(body.tree, 'Button')[0]?.props.onClick as (() => void) | undefined
    expect(retry).toBeTypeOf('function')
    retry?.()
    body.render()
    await settle()
    body.render()
    expect(fetchMock).toHaveBeenCalledTimes(2)
    body.destroy()
  })

  type ReviewerKind = 'spec' | 'lane' | 'integration'
  type ReviewerChoice = 'codex' | 'claude' | 'subagent'
  const reviewerIds: ReviewerChoice[] = ['codex', 'claude', 'subagent']

  function reviewerRoute(
    kind: ReviewerKind,
    preferred: ReviewerChoice,
    effective: ReviewerChoice | null,
    fallback = false,
  ) {
    return {
      kind,
      preferred,
      candidates: [preferred, ...reviewerIds.filter((id) => id !== preferred)],
      effective,
      fallback,
    }
  }

  function reviewerView(
    available: ReviewerChoice[] = ['codex', 'subagent'],
    routes: Partial<Record<ReviewerKind, ReturnType<typeof reviewerRoute>>> = {},
  ) {
    return {
      status: 'ready',
      available,
      routes: {
        spec: reviewerRoute('spec', 'codex', 'codex'),
        lane: reviewerRoute('lane', 'codex', 'codex'),
        integration: reviewerRoute('integration', 'codex', 'codex'),
        ...routes,
      },
    }
  }

  function reviewerForm(
    value: unknown,
    mutate: (ops: readonly unknown[], revision?: number) => Promise<boolean>,
    overrides: {
      revision?: number
      writable?: boolean
      status?: 'loading' | 'ready' | 'unavailable'
    } = {},
  ) {
    return {
      state: {
        status: overrides.status ?? 'ready',
        value,
        ...(overrides.revision === undefined ? {} : { revision: overrides.revision }),
        writable: overrides.writable ?? true,
      },
      mutate,
    }
  }

  function reviewerSelects(tree: unknown): Found[] {
    return nodes(tree).filter((node) => node.type === 'select')
  }

  function reviewerSelect(tree: unknown, label: string): Found {
    const select = reviewerSelects(tree).find((node) => node.props['aria-label'] === label)
    if (select === undefined) throw new Error(`reviewer select missing: ${label}`)
    return select
  }

  function buttonByLabel(tree: unknown, label: string): Found | undefined {
    return typed(tree, 'Button').find((node) => textOf(node.props.children) === label)
  }

  function clickButton(tree: unknown, label: string): void {
    const button = buttonByLabel(tree, label)
    if (button === undefined) throw new Error(`button missing: ${label}`)
    ;(button.props.onClick as () => void)()
  }

  it('shows reviewer controls with only available tools and default Codex values', () => {
    const body = mount(ReviewerSettingsSection as never, {
      form: reviewerForm(
        { reviewers: { spec: 'codex', lane: 'codex', integration: 'codex' } },
        async () => true,
      ),
      reviewers: reviewerView(),
      t,
    })
    body.render()
    const tree = body.tree
    const text = textOf(tree)
    expect(text).toContain('Reviewer preferences')
    expect(text).toContain('Availability reflects tools registered in this profile')
    expect(text).toContain('Subagent selects the native Subagent tool route, not a fixed model')
    expect(text).toContain('not technical enforcement')
    expect(text).toContain('does not intercept a wrong reviewer tool call')
    expect(text).toContain('read-only reviewer boundary')
    expect(text).toContain('Host-effective in this profile: Codex (subagent_codex)')
    const selects = reviewerSelects(tree)
    expect(selects).toHaveLength(3)
    for (const select of selects) {
      expect(select.props.value).toBe('codex')
      const options = nodes(select.props.children).filter((node) => node.type === 'option')
      expect(options.map((option) => option.props.value)).toEqual(['codex', 'subagent'])
    }
    expect(text).not.toContain('Claude')
    expect(buttonByLabel(tree, 'Save')?.props.disabled).toBe(true)
    body.destroy()
  })

  it('keeps a saved unavailable preference visible with its Host-effective fallback', () => {
    const body = mount(ReviewerSettingsSection as never, {
      form: reviewerForm(
        { reviewers: { spec: 'claude', lane: 'codex', integration: 'claude' } },
        async () => true,
      ),
      reviewers: reviewerView(['codex', 'subagent'], {
        spec: reviewerRoute('spec', 'claude', 'codex', true),
        integration: reviewerRoute('integration', 'claude', 'subagent', true),
      }),
      t,
    })
    body.render()
    const tree = body.tree
    const text = textOf(tree)
    expect(text).toContain('Claude (saved, unavailable)')
    expect(text).toContain('Host-effective in this profile: Codex (subagent_codex)')
    expect(text).toContain('fallback from Claude')
    expect(text).toContain('Host-effective in this profile: Subagent (subagent)')
    const spec = reviewerSelect(tree, 'Spec review')
    expect(spec.props.value).toBe('claude')
    const options = nodes(spec.props.children).filter((node) => node.type === 'option')
    expect(options.find((option) => option.props.value === 'claude')?.props.disabled).toBe(true)
    expect(
      options
        .filter((option) => option.props.disabled !== true)
        .map((option) => option.props.value),
    ).toEqual(['codex', 'subagent'])
    expect(reviewerSelect(tree, 'Lane review').props.value).toBe('codex')
    body.destroy()
  })

  it('saves only changed reviewer fields with the form revision and reports success', async () => {
    const mutate = vi.fn(async (_ops: readonly unknown[], _revision?: number) => true)
    const body = mount(ReviewerSettingsSection as never, {
      form: reviewerForm(
        {
          cacheDir: '/opt/cache',
          alwaysOn: false,
          reviewers: { spec: 'claude', lane: 'codex', integration: 'codex' },
        },
        mutate,
        { revision: 7 },
      ),
      reviewers: reviewerView(['codex', 'subagent'], {
        spec: reviewerRoute('spec', 'claude', 'codex', true),
      }),
      t,
    })
    body.render()
    const lane = reviewerSelect(body.tree, 'Lane review')
    ;(lane.props.onChange as (event: { target: { value: string } }) => void)({
      target: { value: 'subagent' },
    })
    body.render()
    const save = buttonByLabel(body.tree, 'Save')
    expect(save?.props.disabled).toBe(false)
    clickButton(body.tree, 'Save')
    await settle()
    body.render()
    expect(mutate).toHaveBeenCalledTimes(1)
    expect(mutate).toHaveBeenCalledWith(
      [{ op: 'set', path: ['reviewers', 'lane'], value: 'subagent' }],
      7,
    )
    expect(textOf(body.tree)).toContain('Reviewer preferences saved.')
    expect(reviewerSelect(body.tree, 'Spec review').props.value).toBe('claude')
    expect(reviewerSelect(body.tree, 'Lane review').props.value).toBe('subagent')
    body.destroy()
  })

  it('refreshes the Host-effective reviewer after a save and a new config revision', async () => {
    const mutate = vi.fn(async (_ops: readonly unknown[], _revision?: number) => true)
    const firstReviewers = reviewerView()
    const secondReviewers = reviewerView(['codex', 'subagent'], {
      lane: reviewerRoute('lane', 'subagent', 'subagent'),
    })
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(response({ runtime: null, workflows: [], reviewers: firstReviewers }))
      .mockResolvedValueOnce(response({ runtime: null, workflows: [], reviewers: secondReviewers }))
    vi.stubGlobal('fetch', fetchMock)
    const formOne = reviewerForm(
      { reviewers: { spec: 'codex', lane: 'codex', integration: 'codex' } },
      mutate,
      { revision: 1 },
    )
    const settings = mount(RulebookSettings as never, { view: 'page', t, form: formOne })
    settings.render()
    await settle()
    settings.render()
    const firstView = nodes(settings.tree).find((node) => node.type === RulebookView)
    const firstSection = firstView?.props.reviewerSection as { props: Record<string, unknown> }
    const section = mount(ReviewerSettingsSection as never, firstSection.props)
    section.render()
    ;(
      reviewerSelect(section.tree, 'Lane review').props.onChange as (event: {
        target: { value: string }
      }) => void
    )({ target: { value: 'subagent' } })
    section.render()
    clickButton(section.tree, 'Save')
    await settle()
    section.render()
    expect(mutate).toHaveBeenCalledWith(
      [{ op: 'set', path: ['reviewers', 'lane'], value: 'subagent' }],
      1,
    )
    const formTwo = reviewerForm(
      { reviewers: { spec: 'codex', lane: 'subagent', integration: 'codex' } },
      mutate,
      { revision: 2 },
    )
    settings.render({ view: 'page', t, form: formTwo })
    await settle()
    settings.render()
    const secondView = nodes(settings.tree).find((node) => node.type === RulebookView)
    const secondSection = secondView?.props.reviewerSection as { props: Record<string, unknown> }
    const refreshed = mount(ReviewerSettingsSection as never, secondSection.props)
    refreshed.render()
    const text = textOf(refreshed.tree)
    expect(text).toContain('Host-effective in this profile: Subagent (subagent)')
    expect(reviewerSelect(refreshed.tree, 'Lane review').props.value).toBe('subagent')
    expect(fetchMock).toHaveBeenCalledTimes(2)
    refreshed.destroy()
    section.destroy()
    settings.destroy()
  })

  it('keeps the draft and reports a rejected save, then Discard restores saved values', async () => {
    const mutate = vi.fn(async () => false)
    const body = mount(ReviewerSettingsSection as never, {
      form: reviewerForm(
        { reviewers: { spec: 'codex', lane: 'codex', integration: 'codex' } },
        mutate,
        { revision: 3 },
      ),
      reviewers: reviewerView(),
      t,
    })
    body.render()
    ;(
      reviewerSelect(body.tree, 'Integration review').props.onChange as (event: {
        target: { value: string }
      }) => void
    )({ target: { value: 'subagent' } })
    body.render()
    clickButton(body.tree, 'Save')
    await settle()
    body.render()
    expect(textOf(body.tree)).toContain('Reviewer preferences were not saved')
    expect(reviewerSelect(body.tree, 'Integration review').props.value).toBe('subagent')
    clickButton(body.tree, 'Discard')
    body.render()
    expect(reviewerSelect(body.tree, 'Integration review').props.value).toBe('codex')
    expect(textOf(body.tree)).not.toContain('Reviewer preferences were not saved')
    expect(mutate).toHaveBeenCalledTimes(1)
    body.destroy()
  })

  it('sends the old revision after a newer config arrives and Discard loads the newer values', async () => {
    const mutate = vi.fn(async (_ops: readonly unknown[], _revision?: number) => false)
    const reviewers = reviewerView(['codex', 'subagent'], {
      spec: reviewerRoute('spec', 'claude', 'codex', true),
    })
    const firstProps = {
      form: reviewerForm(
        { reviewers: { spec: 'codex', lane: 'codex', integration: 'codex' } },
        mutate,
        { revision: 3 },
      ),
      reviewers,
      t,
    }
    const body = mount(ReviewerSettingsSection as never, firstProps)
    body.render()
    ;(
      reviewerSelect(body.tree, 'Integration review').props.onChange as (event: {
        target: { value: string }
      }) => void
    )({ target: { value: 'subagent' } })
    body.render()
    body.render({
      ...firstProps,
      form: reviewerForm(
        { reviewers: { spec: 'claude', lane: 'codex', integration: 'codex' } },
        mutate,
        { revision: 4 },
      ),
    } as never)
    body.render()
    clickButton(body.tree, 'Save')
    await settle()
    body.render()
    expect(mutate).toHaveBeenCalledWith(expect.any(Array), 3)
    expect(textOf(body.tree)).toContain('Reviewer preferences were not saved')
    clickButton(body.tree, 'Discard')
    body.render()
    expect(reviewerSelect(body.tree, 'Spec review').props.value).toBe('claude')
    expect(reviewerSelect(body.tree, 'Integration review').props.value).toBe('codex')
    body.destroy()
  })

  it('shows read-only reviewer state when the profile or form is not writable', () => {
    const readonlyBody = mount(ReviewerSettingsSection as never, {
      form: reviewerForm(
        { reviewers: { spec: 'codex', lane: 'codex', integration: 'codex' } },
        async () => true,
        { writable: false },
      ),
      reviewers: reviewerView(),
      t,
    })
    readonlyBody.render()
    const readonly = readonlyBody.tree
    expect(textOf(readonly)).toContain('Reviewer settings are read-only in this profile.')
    for (const select of reviewerSelects(readonly)) expect(select.props.disabled).toBe(true)
    expect(buttonByLabel(readonly, 'Save')?.props.disabled).toBe(true)
    readonlyBody.destroy()

    const noFormBody = mount(ReviewerSettingsSection as never, {
      reviewers: reviewerView(),
      t,
    })
    noFormBody.render()
    const noForm = noFormBody.tree
    const text = textOf(noForm)
    expect(text).toContain('Host configuration form is unavailable')
    expect(text).toContain(
      'Spec review: Codex · Host-effective in this profile: Codex (subagent_codex)',
    )
    expect(reviewerSelects(noForm)).toHaveLength(0)
    noFormBody.destroy()

    const savedUnavailableBody = mount(ReviewerSettingsSection as never, {
      reviewers: reviewerView(['codex', 'subagent'], {
        spec: reviewerRoute('spec', 'claude', 'codex', true),
      }),
      t,
    })
    savedUnavailableBody.render()
    const savedUnavailableText = textOf(savedUnavailableBody.tree)
    expect(savedUnavailableText).toContain(
      'Spec review: Claude (saved, unavailable) · Host-effective in this profile: Codex (subagent_codex) · fallback from Claude',
    )
    expect(savedUnavailableText).not.toContain('Spec review: Codex')
    savedUnavailableBody.destroy()
  })

  it('shows a retryable reviewer error without hiding the read-only rulebook', async () => {
    const onRetry = vi.fn()
    const unavailableReviewers = {
      status: 'unavailable' as const,
      available: [],
      routes: {
        spec: reviewerRoute('spec', 'codex', null),
        lane: reviewerRoute('lane', 'codex', null),
        integration: reviewerRoute('integration', 'codex', null),
      },
    }
    const unavailableBody = mount(ReviewerSettingsSection as never, {
      reviewers: unavailableReviewers,
      t,
      onRetry,
    })
    unavailableBody.render()
    const unavailable = unavailableBody.tree
    expect(textOf(unavailable)).toContain('Reviewer availability could not be loaded.')
    clickButton(unavailable, 'Retry')
    expect(onRetry).toHaveBeenCalledTimes(1)
    unavailableBody.destroy()

    const fetchMock = vi.fn(async () =>
      response({
        runtime: null,
        workflows: [
          {
            id: 'propose',
            label: 'Propose',
            skill: 'openspec-propose',
            draft: '/openspec-propose ',
            custom: true,
            instructions: 'Managed rule.',
            notes: [],
          },
        ],
        reviewers: unavailableReviewers,
      }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const body = mount(RulebookSettings as never, { view: 'page', t, form: undefined })
    body.render()
    await settle()
    body.render()
    const rendered = nodes(body.tree).find((node) => node.type === RulebookView)
    expect(rendered?.props.rulebook).toMatchObject({
      workflows: [{ id: 'propose', instructions: 'Managed rule.' }],
    })
    expect(rendered?.props.reviewerSection).toBeDefined()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    body.destroy()
  })

  it('shows one quiet loading line instead of an empty list', () => {
    const tree = RootView(rootProps())
    expect(textOf(tree)).toContain('Loading…')
    expect(typed(tree, 'TextShimmer')[0]?.props.active).toBe(true)
    expect(textOf(tree)).not.toContain('No open changes')
  })

  it('keeps the shown card and marks a background re-read with one spinner', () => {
    const applying = row('add-auth', 'in-progress', 1, 2)
    const tree = RootView(
      rootProps({
        changes: { phase: 'ready', value: listOf([applying]) },
        refreshing: true,
        now: NOW,
      }),
    )
    expect(textOf(tree)).toContain('add-auth')
    expect(textOf(tree)).not.toContain('Loading…')
    expect(typed(tree, 'IconLoadingOutlineRegular')).toHaveLength(1)
  })

  it('renders the change card decision facts', () => {
    const applying = row(
      'add-auth',
      'in-progress',
      4,
      12,
      {
        proposal: true,
        design: true,
        tasks: true,
        specs: 2,
      },
      {
        summary: 'Add authentication to the product.',
        modified: '2026-11-05T15:00:00',
        commit: COMMIT,
        phase: 'applying',
        requirementCount: 10,
      },
    )
    const tree = RootView(
      rootProps({
        changes: { phase: 'ready', value: listOf([applying]) },
        now: NOW,
      }),
    )
    const card = cardButtons(tree)[0]
    if (card === undefined) throw new Error('card missing')
    const text = textOf(card)
    expect(text).not.toContain('applying')
    expect(text).not.toContain('complete')
    expect(text).toContain('add-auth')
    expect(text).toContain('33%')
    expect(text).toContain('specs 10')
    expect(text).toContain('Add authentication to the product.')
    expect(text).toContain('proposal')
    expect(text).toContain('design')
    expect(text).toContain('specs')
    expect(text).toContain('tasks 12')
    // The head states the relative time alone, as the design mock does.
    expect(text).toContain('2h ago')
    expect(text).not.toContain('updated 2h ago')
    // The card action is the short `Apply`; only the detail header says `Apply change`.
    expect(text).toContain('Apply')
    expect(text).not.toContain('Apply change')
    // The active row states no commit fact; the change detail header owns provenance.
    expect(text).not.toContain('7e87448')
    expect(text).not.toContain('2026-10-27')
    const gutter = nodes(card).find((node) => node.props.className === 'dsh-openspec-change-gutter')
    expect(textOf(gutter)).toContain('33%')
    expect(
      nodes(gutter).some((node) => node.props.className === 'dsh-openspec-change-gutter-label'),
    ).toBe(false)
    const percent = nodes(gutter).find(
      (node) => node.props.className === 'dsh-openspec-change-percent',
    )
    expect(textOf(percent)).toBe('33%')
    expect(percent?.props.title).toBe('4/12 tasks')
    expect(percent?.props['aria-hidden']).toBe('true')
    const srCount = nodes(gutter).find(
      (node) => node.props.className === 'dsh-openspec-visually-hidden',
    )
    expect(textOf(srCount)).toBe('4/12 tasks')
    const head = nodes(card).find((node) => node.props.className === 'dsh-openspec-card-head')
    expect(textOf(head)).toContain('2h ago')
    expect(textOf(head)).not.toContain('updated')
    expect(textOf(head)).not.toContain('33%')
    const purpose = nodes(card).find((node) =>
      String(node.props.className ?? '').includes('dsh-openspec-purpose-clamp'),
    )
    expect(String(purpose?.props.className)).toContain('dsh-openspec-purpose-two')
    expect(purpose?.props.title).toBe('Add authentication to the product.')
    expect(nodes(card).some((node) => node.props.className === 'dsh-openspec-change-facts')).toBe(
      false,
    )
    expect(nodes(card).some((node) => node.props.className === 'dsh-openspec-change-dot')).toBe(
      false,
    )
    // The percentage in the gutter is the progress fact; the row draws no tracking bar.
    expect(nodes(card).filter((node) => node.props.role === 'progressbar')).toHaveLength(0)
  })

  it('links the archived commit hash to its origin page without leaving the card', () => {
    const commit = { ...COMMIT, url: 'https://github.com/o/r/commit/7e87448' }
    const tree = RootView(
      rootProps({
        segment: 'archive',
        changes: {
          phase: 'ready',
          value: listOf([], [{ ...ARCHIVED_ROW, commit }], { archived: 1 }),
        },
        now: NOW,
      }),
    )
    const card = cardButtons(tree)[0]
    if (card === undefined) throw new Error('card missing')
    const link = nodes(card).find((node) => node.type === 'a' && textOf(node) === '7e87448')
    expect(link?.props.href).toBe('https://github.com/o/r/commit/7e87448')
    expect(link?.props.target).toBe('_blank')
    expect(link?.props.rel).toBe('noreferrer')
    const stops: string[] = []
    const stop = link?.props.onClick as ((event: { stopPropagation(): void }) => void) | undefined
    stop?.({ stopPropagation: () => stops.push('stopped') })
    expect(stops).toEqual(['stopped'])
  })

  it('keeps the archived commit hash plain when the host has no commit page', () => {
    const tree = RootView(
      rootProps({
        segment: 'archive',
        changes: {
          phase: 'ready',
          value: listOf([], [ARCHIVED_ROW], { archived: 1 }),
        },
        now: NOW,
      }),
    )
    const card = cardButtons(tree)[0]
    if (card === undefined) throw new Error('card missing')
    expect(nodes(card).some((node) => node.type === 'a' && textOf(node) === '7e87448')).toBe(false)
    expect(textOf(card)).toContain('7e87448')
  })

  it('clamps the purpose to two lines with the whole Why on its title', () => {
    const why = 'Add authentication to the product.\n\nSecond paragraph.'
    const tree = RootView(
      rootProps({
        changes: {
          phase: 'ready',
          value: listOf([
            row('add-auth', 'in-progress', 1, 2, undefined, {
              summary: 'Add authentication',
              why,
            }),
          ]),
        },
      }),
    )
    const card = cardButtons(tree)[0]
    if (card === undefined) throw new Error('card missing')
    const purpose = nodes(card).find((node) =>
      String(node.props.className ?? '').includes('dsh-openspec-purpose-clamp'),
    )
    expect(String(purpose?.props.className)).toContain('dsh-openspec-purpose-two')
    expect(purpose?.props.title).toBe(why)
    expect(purpose?.props.onClick).toBeUndefined()
    expect(String(purpose?.props.className)).not.toContain('purpose-toggle')
    // The full text rides on the element itself; no extra tooltip anchor is rendered.
    expect(typed(card, 'Tooltip')).toHaveLength(0)
  })

  it('opens a change at the artifact whose navigation button was clicked', () => {
    const onOpenArtifact = vi.fn()
    const onOpenChange = vi.fn()
    const tree = RootView(
      rootProps({
        changes: {
          phase: 'ready',
          value: listOf([
            row('add-auth', 'in-progress', 4, 12, {
              proposal: true,
              design: true,
              tasks: true,
              specs: 2,
            }),
          ]),
        },
        onOpenArtifact,
        onOpenChange,
      }),
    )
    const card = cardButtons(tree)[0]
    if (card === undefined) throw new Error('card missing')
    for (const [label, kind] of [
      ['proposal', 'proposal'],
      ['design', 'design'],
      ['specs', 'specs'],
      ['tasks 12', 'tasks'],
    ] as const) {
      const link = rowButton(card, label)
      const stop = vi.fn()
      ;(link.props.onClick as (event: { stopPropagation(): void }) => void)({
        stopPropagation: stop,
      })
      expect(stop).toHaveBeenCalledTimes(1)
      expect(onOpenArtifact).toHaveBeenLastCalledWith('add-auth', false, kind)
    }
    expect(onOpenArtifact).toHaveBeenCalledTimes(4)
    expect(onOpenChange).not.toHaveBeenCalled()
  })

  it('renders planning repair and complete or archived cards without status labels', () => {
    const planning = row(
      'new-idea',
      'no-tasks',
      0,
      0,
      { proposal: true, design: false, tasks: false, specs: 0 },
      { phase: 'planning', summary: 'An idea.' },
    )
    const complete = row('done-change', 'complete', 2, 2, EMPTY_PRESENCE, { summary: 'Done.' })
    const tree = RootView(
      rootProps({
        changes: { phase: 'ready', value: listOf([planning, complete]) },
      }),
    )
    const cards = cardButtons(tree)
    const planningCard = cards.find((card) => textOf(card).includes('new-idea'))
    const completeCard = cards.find((card) => textOf(card).includes('done-change'))
    if (planningCard === undefined || completeCard === undefined) throw new Error('card missing')
    expect(textOf(planningCard)).not.toContain('planning')
    expect(textOf(planningCard)).toContain('tasks not written yet')
    expect(textOf(planningCard)).toContain('Finish plan')
    expect(textOf(planningCard)).toContain('—')
    expect(
      nodes(planningCard).some((node) => node.props.className === 'dsh-openspec-change-dot'),
    ).toBe(false)
    expect(textOf(completeCard)).toContain('100%')
    expect(textOf(completeCard)).not.toContain('complete')
    expect(
      nodes(completeCard).some((node) => node.props.className === 'dsh-openspec-change-dot'),
    ).toBe(false)
    // A static dot, never the shell's spinner: no state-dot glyph inside the card.
    expect(typed(planningCard, 'StateDot')).toHaveLength(0)
    expect(typed(completeCard, 'StateDot')).toHaveLength(0)
    const archivedTree = RootView(
      rootProps({
        segment: 'archive',
        changes: {
          phase: 'ready',
          value: listOf([], [ARCHIVED_ROW], { archived: 1 }),
        },
      }),
    )
    const archivedCard = cardButtons(archivedTree)[0]
    if (archivedCard === undefined) throw new Error('archived card missing')
    expect(textOf(archivedCard)).toContain('100%')
    expect(textOf(archivedCard)).not.toContain('archived')
    expect(
      nodes(archivedCard).some((node) => node.props.className === 'dsh-openspec-change-dot'),
    ).toBe(false)
    expect(archivedCard.props.className).toContain('dsh-openspec-card-archived')
  })

  it('keeps the archived row history layout and offers no action', () => {
    const tree = RootView(
      rootProps({
        segment: 'archive',
        changes: { phase: 'ready', value: listOf([], [ARCHIVED_ROW], { archived: 1 }) },
        now: NOW,
      }),
    )
    const card = cardButtons(tree)[0]
    if (card === undefined) throw new Error('card missing')
    expect(String(card.props.className)).toContain('dsh-openspec-card-archived')
    const text = textOf(card)
    expect(text).toContain('updated 9d ago')
    expect(text).toContain('100%')
    expect(text).toContain('tasks')
    expect(text).toContain('Add the admin indicator to the app.')
    expect(text).toContain('7e87448')
    // One skeleton with the active row: a gutter and navigation, but no status row or action.
    expect(text).not.toContain('Apply')
    expect(text).not.toContain('Archive')
    expect(text).not.toContain('archived')
    expect(nodes(card).some((node) => node.props.className === 'dsh-openspec-change-gutter')).toBe(
      true,
    )
    expect(nodes(card).filter((node) => node.type === 'button')).toHaveLength(0)
  })

  it('shows archived cards on plain task counts without review state', () => {
    const archivedRow = {
      ...ARCHIVED_ROW,
      review: {
        spec: {
          verdict: 'PASS',
          current: true,
          at: '2026-11-05T15:00:00',
          findings: 0,
          reviewer: 'codex',
        },
        integration: null,
        tasks: { checked: 5, passed: 4, missing: ['5'] },
      },
    } as unknown as ChangeRow
    const tree = RootView(
      rootProps({
        segment: 'archive',
        changes: { phase: 'ready', value: listOf([], [archivedRow], { archived: 1 }) },
        now: NOW,
      }),
    )
    const card = cardButtons(tree)[0]
    if (card === undefined) throw new Error('archived card missing')
    const text = textOf(card)
    expect(String(card.props.className)).toContain('dsh-openspec-card-archived')
    expect(String(card.props.className)).not.toContain('dsh-openspec-change-row-review')
    expect(text).toContain('100%')
    expect(text).toContain('tasks')
    expect(text).not.toContain('archived')
    expect(text).not.toContain('reviewed by AI')
    expect(text).not.toContain('AI spec review')
    expect(text).not.toContain('AI integration review')
    expect(nodes(card).filter((node) => node.props.role === 'progressbar')).toHaveLength(0)
    expect(nodes(card).filter((node) => node.type === 'button')).toHaveLength(0)
  })

  it('shows plain task counts on an active card that carries legacy review data', () => {
    const activeRow = {
      ...row('add-auth', 'in-progress', 6, 9, EMPTY_PRESENCE, {
        phase: 'applying',
        summary: 'Add authentication to the product.',
      }),
      review: {
        spec: {
          verdict: 'FINDINGS',
          current: true,
          at: '2026-11-05T15:00:00',
          findings: 2,
          reviewer: 'codex',
        },
        tasks: { checked: 9, passed: 4, missing: ['2.1'] },
      },
      reviewAvailable: true,
    } as unknown as ChangeRow
    const tree = RootView(
      rootProps({
        changes: { phase: 'ready', value: listOf([activeRow]) },
        now: NOW,
      }),
    )
    const card = cardButtons(tree)[0]
    if (card === undefined) throw new Error('card missing')
    const gutter = nodes(card).find((node) => node.props.className === 'dsh-openspec-change-gutter')
    if (gutter === undefined) throw new Error('gutter missing')
    expect(textOf(gutter)).toContain('66%')
    expect(textOf(gutter)).toContain('tasks')
    expect(textOf(gutter)).toContain('6/9 tasks')
    expect(
      nodes(gutter).some((node) => node.props.className === 'dsh-openspec-change-gutter-label'),
    ).toBe(false)
    const percent = nodes(gutter).find(
      (node) => node.props.className === 'dsh-openspec-change-percent',
    )
    expect(percent?.props.title).toBe('6/9 tasks')
    const srCount = nodes(gutter).find(
      (node) => node.props.className === 'dsh-openspec-visually-hidden',
    )
    expect(textOf(srCount)).toBe('6/9 tasks')
    expect(textOf(card)).not.toContain('applying')
    expect(textOf(card)).not.toContain('reviewed by AI')
    expect(textOf(card)).not.toContain('AI spec review')
    expect(textOf(card)).not.toContain('Click to ask')
    expect(String(card.props.className)).not.toContain('dsh-openspec-change-row-review')
    expect(String(card.props.className)).not.toContain('dsh-openspec-change-row-progress')
    expect(nodes(card).filter((node) => node.props.role === 'progressbar')).toHaveLength(0)
  })

  it('opens an archived artifact from the Archive segment', () => {
    const onOpenArtifact = vi.fn()
    const archivedRow = row(
      '2026-10-27-add-admin-indicator',
      'complete',
      5,
      5,
      { proposal: true, design: true, tasks: true, specs: 1 },
      {
        archived: true,
        archivedAt: '2026-10-27',
        summary: 'Add the admin indicator to the app.',
        commit: COMMIT,
        phase: 'archived',
      },
    )
    const tree = RootView(
      rootProps({
        segment: 'archive',
        changes: { phase: 'ready', value: listOf([], [archivedRow], { archived: 1 }) },
        onOpenArtifact,
      }),
    )
    const card = cardButtons(tree)[0]
    if (card === undefined) throw new Error('card missing')
    const buttons = nodes(card).filter((node) => node.type === 'button')
    expect(buttons.map((node) => textOf(node))).toEqual(['proposal', 'design', 'specs', 'tasks 5'])
    const stop = vi.fn()
    const first = buttons[0]
    if (first === undefined) throw new Error('artifact button missing')
    ;(first.props.onClick as (event: { stopPropagation(): void }) => void)({
      stopPropagation: stop,
    })
    expect(stop).toHaveBeenCalledTimes(1)
    expect(onOpenArtifact).toHaveBeenLastCalledWith(
      '2026-10-27-add-admin-indicator',
      true,
      'proposal',
    )
    // The empty-state recents strip on the Changes segment wires the same navigation.
    const recentsSpy = vi.fn()
    const recents = RootView(
      rootProps({
        changes: { phase: 'ready', value: listOf([], [archivedRow], { archived: 1 }) },
        onOpenArtifact: recentsSpy,
      }),
    )
    const recentCard = cardButtons(recents)[0]
    if (recentCard === undefined) throw new Error('recent card missing')
    const recentButtons = nodes(recentCard).filter((node) => node.type === 'button')
    const recentFirst = recentButtons[0]
    if (recentFirst === undefined) throw new Error('recent artifact button missing')
    const recentStop = vi.fn()
    ;(recentFirst.props.onClick as (event: { stopPropagation(): void }) => void)({
      stopPropagation: recentStop,
    })
    expect(recentStop).toHaveBeenCalledTimes(1)
    expect(recentsSpy).toHaveBeenCalledTimes(1)
    expect(recentsSpy).toHaveBeenLastCalledWith('2026-10-27-add-admin-indicator', true, 'proposal')
  })

  it('offers the Archive draft on an incomplete change without a write', () => {
    const onArchive = vi.fn()
    const working = row('add-auth', 'in-progress', 1, 2, EMPTY_PRESENCE, { phase: 'applying' })
    const tree = RootView(
      rootProps({
        changes: { phase: 'ready', value: listOf([working]) },
        onArchive,
      }),
    )
    const card = cardButtons(tree)[0]
    if (card === undefined) throw new Error('card missing')
    const archive = rowButton(card, 'Archive')
    expect(archive.props.disabled).toBe(false)
    expect(archive.props.title).toBeUndefined()
    ;(archive.props.onClick as (event: { stopPropagation(): void }) => void)({
      stopPropagation: () => {},
    })
    expect(onArchive).toHaveBeenCalledWith('add-auth')
    expect(rowButton(card, 'Apply').props.disabled).toBe(false)
  })

  it('disables Apply on a complete change and states that it is complete', () => {
    const onApply = vi.fn()
    const complete = row('done-change', 'complete', 2, 2, EMPTY_PRESENCE, { phase: 'complete' })
    const tree = RootView(
      rootProps({
        changes: { phase: 'ready', value: listOf([complete]) },
        onApply,
      }),
    )
    const card = cardButtons(tree)[0]
    if (card === undefined) throw new Error('card missing')
    const apply = rowButton(card, 'Apply')
    expect(apply.props.disabled).toBe(true)
    expect(apply.props.title).toBe('the change is complete')
    // A disabled action is inert: firing its handler fills no draft.
    ;(apply.props.onClick as (event: { stopPropagation(): void }) => void)({
      stopPropagation: () => {},
    })
    expect(onApply).not.toHaveBeenCalled()
    const archive = rowButton(card, 'Archive')
    expect(archive.props.disabled).toBe(false)
    expect(archive.props.title).toBeUndefined()
  })

  it('gates milestone Apply by delivery record state while Archive stays a draft action', () => {
    const onApply = vi.fn()
    const onArchive = vi.fn()
    const planOpen = {
      mode: 'record' as const,
      record: {
        schema: 1 as const,
        planPr: { url: 'https://github.com/o/r/pull/1', state: 'open' as const },
      },
    }
    const open = row('milestone-open', 'in-progress', 0, 2, EMPTY_PRESENCE, {
      phase: 'planning',
      delivery: planOpen,
    })
    let tree = RootView(
      rootProps({
        changes: { phase: 'ready', value: listOf([open]) },
        onApply,
        onArchive,
      }),
    )
    let card = cardButtons(tree)[0]
    if (card === undefined) throw new Error('card missing')
    let apply = rowButton(card, 'Apply')
    let archive = rowButton(card, 'Archive')
    expect(apply.props.disabled).toBe(true)
    expect(apply.props.title).toBe('change.applyPlanNotMerged')
    expect(archive.props.disabled).toBe(false)
    expect(archive.props.title).toBeUndefined()
    ;(apply.props.onClick as (event: { stopPropagation(): void }) => void)({
      stopPropagation: () => {},
    })
    expect(onApply).not.toHaveBeenCalled()

    const planMerged = {
      mode: 'record' as const,
      record: {
        schema: 1 as const,
        planPr: {
          url: 'https://github.com/o/r/pull/1',
          state: 'merged' as const,
          mergeCommit: 'abcdef0',
        },
      },
      planMerge: 'current' as const,
    }
    const ready = row('milestone-ready', 'in-progress', 0, 2, EMPTY_PRESENCE, {
      phase: 'ready-to-apply',
      delivery: planMerged,
    })
    tree = RootView(
      rootProps({
        changes: { phase: 'ready', value: listOf([ready]) },
        onApply,
        onArchive,
      }),
    )
    card = cardButtons(tree)[0]
    if (card === undefined) throw new Error('card missing')
    apply = rowButton(card, 'Apply')
    archive = rowButton(card, 'Archive')
    expect(apply.props.disabled).toBe(false)
    expect(archive.props.disabled).toBe(false)
    expect(archive.props.title).toBeUndefined()
    ;(apply.props.onClick as (event: { stopPropagation(): void }) => void)({
      stopPropagation: () => {},
    })
    expect(onApply).toHaveBeenCalledTimes(1)

    const invalid = row('milestone-invalid', 'in-progress', 0, 2, EMPTY_PRESENCE, {
      phase: 'planning',
      delivery: {
        mode: 'invalid',
        error: 'openspec/changes/milestone-invalid/reviews/delivery.json: schema must be 1',
      },
    })
    tree = RootView(
      rootProps({
        changes: { phase: 'ready', value: listOf([invalid]) },
        onApply,
        onArchive,
      }),
    )
    card = cardButtons(tree)[0]
    if (card === undefined) throw new Error('card missing')
    apply = rowButton(card, 'Apply')
    archive = rowButton(card, 'Archive')
    expect(apply.props.disabled).toBe(true)
    expect(apply.props.title).toContain('change.deliveryInvalid')
    expect(apply.props.title).toContain('schema must be 1')
    expect(archive.props.disabled).toBe(false)
    expect(archive.props.title).toBeUndefined()

    const mergedDelivery = {
      mode: 'record' as const,
      record: {
        schema: 1 as const,
        planPr: {
          url: 'https://github.com/o/r/pull/1',
          state: 'merged' as const,
          mergeCommit: 'abcdef0',
        },
        implementationPr: {
          url: 'https://github.com/o/r/pull/2',
          state: 'merged' as const,
          mergeCommit: 'abcdef1',
        },
      },
    }
    const done = row('milestone-done', 'complete', 2, 2, EMPTY_PRESENCE, {
      phase: 'complete',
      delivery: mergedDelivery,
      review: {
        ...PASS_REVIEW,
        canonical: { state: 'stale', reason: 'later stale review' },
        effective: 'stale',
      },
    })
    tree = RootView(
      rootProps({
        changes: { phase: 'ready', value: listOf([done]) },
        onApply,
        onArchive,
      }),
    )
    card = cardButtons(tree)[0]
    if (card === undefined) throw new Error('card missing')
    apply = rowButton(card, 'Apply')
    archive = rowButton(card, 'Archive')
    expect(apply.props.disabled).toBe(true)
    expect(apply.props.title).toBe('the change is complete')
    expect(archive.props.disabled).toBe(false)
    expect(archive.props.title).toBeUndefined()
    ;(archive.props.onClick as (event: { stopPropagation(): void }) => void)({
      stopPropagation: () => {},
    })
    expect(onArchive).toHaveBeenCalledWith('milestone-done')
  })

  it('gates detail Apply by milestone delivery and keeps Archive a draft action', () => {
    const applied: string[] = []
    const archived: string[] = []
    const planOpen = {
      mode: 'record' as const,
      record: {
        schema: 1 as const,
        planPr: { url: 'https://github.com/o/r/pull/1', state: 'open' as const },
      },
    }
    const locked = ChangeView(
      changeViewProps({
        change: { ...FULL, delivery: planOpen },
        onApply: () => applied.push('apply'),
        onArchive: () => archived.push('locked'),
      }),
    )
    let apply = buttonByText(locked, 'Apply change')
    expect(apply.props.disabled).toBe(true)
    expect(apply.props.title).toBe('change.applyPlanNotMerged')
    expect(apply.props.onClick).toBeUndefined()
    let archive = buttonByText(locked, 'Archive')
    expect(archive.props.disabled).toBe(false)
    click(archive)
    expect(archived).toEqual(['locked'])

    const mergedDelivery = {
      mode: 'record' as const,
      record: {
        schema: 1 as const,
        planPr: {
          url: 'https://github.com/o/r/pull/1',
          state: 'merged' as const,
          mergeCommit: 'abcdef0',
        },
        implementationPr: {
          url: 'https://github.com/o/r/pull/2',
          state: 'merged' as const,
          mergeCommit: 'abcdef1',
        },
      },
    }
    const remaining = ChangeView(
      changeViewProps({
        change: { ...FULL, delivery: mergedDelivery },
        onApply: () => applied.push('apply'),
        onArchive: () => archived.push('remaining'),
      }),
    )
    apply = buttonByText(remaining, 'Apply change')
    expect(apply.props.disabled).toBe(true)
    expect(apply.props.title).toBe('change.applyImplementationMerged')
    expect(apply.props.onClick).toBeUndefined()
    archive = buttonByText(remaining, 'Archive')
    expect(archive.props.disabled).toBe(false)

    const complete = ChangeView(
      changeViewProps({
        change: {
          ...COMPLETE,
          delivery: mergedDelivery,
          review: {
            ...PASS_REVIEW,
            canonical: { state: 'stale', reason: 'later stale review' },
            effective: 'stale',
          },
        },
        onArchive: () => archived.push('complete'),
      }),
    )
    const completeArchive = buttonByText(complete, 'Archive')
    expect(completeArchive.props.disabled).toBe(false)
    click(completeArchive)
    expect(archived).toEqual(['locked', 'complete'])
    expect(applied).toEqual([])
  })

  it('groups unfinished changes before complete ones', () => {
    const tree = RootView(
      rootProps({
        changes: {
          phase: 'ready',
          value: listOf([
            row('z-complete', 'complete'),
            row('a-open', 'in-progress', 1, 2),
            row('b-open', 'no-tasks'),
          ]),
        },
      }),
    )
    const text = textOf(tree)
    expect(text).toContain('In progress')
    expect(text).toContain('Complete')
    expect(cardButtons(tree).map((entry) => textOf(entry))).toEqual([
      expect.stringContaining('a-open'),
      expect.stringContaining('b-open'),
      expect.stringContaining('z-complete'),
    ])
  })

  it('filters capability rows by name or purpose and states an empty match', () => {
    const tree = RootView(
      rootProps({
        segment: 'specs',
        changes: { phase: 'ready', value: listOf([], [], { capabilities: 2 }) },
        capabilities: { phase: 'ready', value: inventoryOf(CAPABILITY_ROWS) },
        specQuery: 'right-sidebar',
      }),
    )
    expect(cardButtons(tree)).toHaveLength(1)
    expect(textOf(cardButtons(tree)[0])).toContain('openspec-panel')
    const upper = RootView(
      rootProps({
        segment: 'specs',
        changes: { phase: 'ready', value: listOf([], [], { capabilities: 2 }) },
        capabilities: { phase: 'ready', value: inventoryOf(CAPABILITY_ROWS) },
        specQuery: 'ADMIN',
      }),
    )
    expect(cardButtons(upper)).toHaveLength(1)
    expect(textOf(cardButtons(upper)[0])).toContain('admin-indicator')
    const empty = RootView(
      rootProps({
        segment: 'specs',
        changes: { phase: 'ready', value: listOf([], [], { capabilities: 2 }) },
        capabilities: { phase: 'ready', value: inventoryOf(CAPABILITY_ROWS) },
        specQuery: 'nothing-matches',
      }),
    )
    expect(textOf(empty)).toContain('No capabilities match this filter.')
    expect(segmented(empty).props.options).toEqual(
      expect.arrayContaining([expect.objectContaining({ value: 'specs', label: 'Specs 2' })]),
    )
  })

  it('renders the capability card with the change-card head and meta layout', () => {
    const tree = RootView(
      rootProps({
        segment: 'specs',
        changes: { phase: 'ready', value: listOf([], [], { capabilities: 2 }) },
        capabilities: { phase: 'ready', value: inventoryOf(CAPABILITY_ROWS) },
        now: new Date('2026-10-27T12:00:00'),
      }),
    )
    const card = cardButtons(tree)[0]
    if (card === undefined) throw new Error('capability card missing')
    const head = nodes(card).find((node) => node.props.className === 'dsh-openspec-card-head')
    expect(textOf(head)).not.toContain('2026-10-27')
    expect(textOf(head)).toContain('admin-indicator')
    expect(textOf(head)).toContain('updated 2h ago')
    expect(textOf(card)).toContain('Accepted via 2026-10-27-add-admin-indicator')
    const text = textOf(card)
    expect(text).toContain('Accepted via 2026-10-27-add-admin-indicator')
    expect(text).toContain('10 req')
    expect(text.indexOf('10 req')).toBeLessThan(text.indexOf('Accepted via'))
    expect(text).toContain('7e87448')
    expect(text).not.toContain('5/5')
    expect(typed(card, 'Tooltip')[0]?.props.label).toBe(
      'Shows whether the running DSH Desktop has administrator rights.',
    )
  })

  it('orders capabilities newest first and toggles to oldest first', () => {
    const rows: CapabilitySummary[] = [
      {
        id: 'older',
        requirementCount: 1,
        lastChange: {
          name: '2026-01-01-a',
          date: '2026-01-01',
          completedTasks: 1,
          totalTasks: 1,
          commit: null,
        },
      },
      {
        id: 'newer',
        requirementCount: 1,
        lastChange: {
          name: '2026-03-01-b',
          date: '2026-03-01',
          completedTasks: 1,
          totalTasks: 1,
          commit: null,
        },
      },
      { id: 'undated', requirementCount: 1 },
    ]
    const changes = {
      phase: 'ready',
      value: listOf([], [], { capabilities: 3 }),
    } as const
    const newest = RootView(
      rootProps({
        segment: 'specs',
        changes,
        capabilities: { phase: 'ready', value: inventoryOf(rows) },
      }),
    )
    const newestText = cardButtons(newest).map((card) => textOf(card))
    expect(newestText.findIndex((text) => text.includes('newer'))).toBeLessThan(
      newestText.findIndex((text) => text.includes('older')),
    )
    expect(newestText.at(-1)).toContain('undated')
    const onSpecOrder = vi.fn()
    const toggle = RootView(
      rootProps({
        segment: 'specs',
        changes,
        capabilities: { phase: 'ready', value: inventoryOf(rows) },
        onSpecOrder,
      }),
    )
    const sort = typed(toggle, 'Button').find(
      (button) => button.props['aria-label'] === 'Oldest first',
    )
    if (sort === undefined) throw new Error('sort button missing')
    click(sort)
    expect(onSpecOrder).toHaveBeenCalledWith('oldest')
    const oldest = RootView(
      rootProps({
        segment: 'specs',
        changes,
        capabilities: { phase: 'ready', value: inventoryOf(rows) },
        specOrder: 'oldest',
      }),
    )
    const oldestText = cardButtons(oldest).map((card) => textOf(card))
    expect(oldestText.findIndex((text) => text.includes('older'))).toBeLessThan(
      oldestText.findIndex((text) => text.includes('newer')),
    )
  })

  it('filters archived changes and states an empty match', () => {
    const rows = [ARCHIVED_ROW, OLDER_ARCHIVED_ROW]
    const tree = RootView(
      rootProps({
        segment: 'archive',
        changes: { phase: 'ready', value: listOf([], rows, { archived: 2 }) },
        archiveQuery: 'ADMIN',
      }),
    )
    expect(cardButtons(tree)).toHaveLength(1)
    expect(textOf(cardButtons(tree)[0])).toContain(ARCHIVED_ROW.name)
    const empty = RootView(
      rootProps({
        segment: 'archive',
        changes: { phase: 'ready', value: listOf([], rows, { archived: 2 }) },
        archiveQuery: 'zzz',
      }),
    )
    expect(textOf(empty)).toContain('No archived changes match this filter.')
  })

  it('renders an empty change list with totals, both actions, and recent archive', () => {
    const onSeeArchive = vi.fn()
    const rows = [
      ARCHIVED_ROW,
      OLDER_ARCHIVED_ROW,
      row('2026-08-01-third', 'complete', 1, 1, EMPTY_PRESENCE, {
        archived: true,
        archivedAt: '2026-08-01',
        summary: 'Third.',
      }),
      row('2026-07-01-fourth', 'complete', 1, 1, EMPTY_PRESENCE, {
        archived: true,
        archivedAt: '2026-07-01',
        summary: 'Fourth.',
      }),
    ]
    const tree = RootView(
      rootProps({
        changes: {
          phase: 'ready',
          value: listOf([], rows, { archived: 4, capabilities: 19 }),
        },
        onSeeArchive,
      }),
    )
    const text = textOf(tree)
    expect(text).toContain('Recently archived')
    expect(text).toContain(ARCHIVED_ROW.name)
    expect(text).not.toContain('0 changes · 19 specs · 4 archived')
    expect(text).toContain('2026-08-01-third')
    expect(text).not.toContain('2026-07-01-fourth')
    expect(actionCard(tree, 'Explore')).toBeDefined()
    expect(actionCard(tree, 'Propose')).toBeDefined()
    click(buttonByText(tree, 'See all archive'))
    expect(onSeeArchive).toHaveBeenCalledTimes(1)
  })

  it('renders the specs and archive empty states with their next actions', () => {
    const onSeeArchive = vi.fn()
    const specs = RootView(
      rootProps({
        segment: 'specs',
        capabilities: { phase: 'ready', value: inventoryOf([]) },
        changes: {
          phase: 'ready',
          value: listOf([], [ARCHIVED_ROW], { archived: 1, capabilities: 0 }),
        },
        onSeeArchive,
      }),
    )
    expect(textOf(specs)).toContain('No accepted specs yet')
    expect(textOf(specs)).toContain('Archive a completed change to add one.')
    click(buttonByText(specs, 'Open archive'))
    expect(onSeeArchive).toHaveBeenCalledTimes(1)
    const archive = RootView(
      rootProps({
        segment: 'archive',
        changes: { phase: 'ready', value: listOf([], [], { archived: 0 }) },
      }),
    )
    expect(textOf(archive)).toContain('Nothing archived yet')
    expect(textOf(archive)).toContain('Complete a change and archive it to keep its history here.')
  })

  it('shows the Host cause for a missing root and a missing CLI, with retry', () => {
    for (const message of [NO_LOCAL_ROOT_MESSAGE, MISSING_CLI_MESSAGE]) {
      const onRetry = vi.fn()
      const tree = RootView(
        rootProps({
          changes: { phase: 'error', message },
          onRetry,
        }),
      )
      expect(textOf(tree)).toContain(message)
      expect(typed(tree, 'IconWarningTriangleOutlineRegular')).toHaveLength(1)
      click(buttonByText(tree, 'Retry'))
      expect(onRetry).toHaveBeenCalledTimes(1)
    }
  })

  it('opens the exact active and archived addresses', async () => {
    const opened: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        response({
          changes: [row('add-auth', 'in-progress', 1, 2)],
          archived: [ARCHIVED_ROW],
          counts: { active: 1, archived: 1, capabilities: 0 },
        }),
      ),
    )
    const body = mount(
      RootBody as never,
      {
        tab: fakeTab(ROOT_ADDRESS).tab,
        initialSegment: 'changes',
        sessionId: 's1',
        t,
        draft: () => {},
        open: (address: string) => opened.push(address),
      } as never,
    )
    body.render()
    await settle()
    body.render()
    const view = () => RootView(viewProps(body.tree, RootView) as never)
    click(cardButtons(view())[0])
    expect(opened).toEqual([changeAddress('add-auth')])
    ;(segmented(view()).props.onChange as (value: string) => void)('archive')
    body.render()
    await settle()
    body.render()
    click(cardButtons(view())[0])
    expect(opened).toEqual([changeAddress('add-auth'), archivedChangeAddress(ARCHIVED_ROW.name)])
    expect(openSpecTarget(opened[1] as string)).toEqual({
      view: 'change',
      name: ARCHIVED_ROW.name,
      archived: true,
    })
    body.destroy()
  })

  it('restores the remembered Specs segment after a capability was opened', async () => {
    const { storage } = memoryStorage()
    const fetchMock = vi.fn(async (url: string) =>
      url.includes('/specs')
        ? response({ capabilities: CAPABILITY_ROWS })
        : response({
            changes: [],
            archived: [],
            counts: { active: 0, archived: 0, capabilities: 2 },
          }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const first = mount(
      RootBody as never,
      {
        tab: fakeTab(ROOT_ADDRESS).tab,
        initialSegment: 'changes',
        sessionId: 's1',
        t,
        draft: () => {},
        open: () => {},
        storage,
      } as never,
    )
    first.render()
    await settle()
    first.render()
    ;(
      segmented(RootView(viewProps(first.tree, RootView) as never)).props.onChange as (
        value: string,
      ) => void
    )('specs')
    first.render()
    await settle()
    first.render()
    expect(viewProps(first.tree, RootView).segment).toBe('specs')
    expect(readSegment(storage, 's1')).toBe('specs')
    first.destroy()

    const second = mount(
      RootBody as never,
      {
        tab: fakeTab(ROOT_ADDRESS).tab,
        initialSegment: 'changes',
        sessionId: 's1',
        t,
        draft: () => {},
        open: () => {},
        storage,
      } as never,
    )
    second.render()
    await settle()
    second.render()
    expect(viewProps(second.tree, RootView).segment).toBe('specs')
    expect((viewProps(second.tree, RootView).capabilities as { phase: string }).phase).toBe('ready')
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/specs'))).toBe(true)
    second.destroy()
  })

  it('persists an explicit Specs address so returning from a capability keeps Specs', async () => {
    const { storage } = memoryStorage()
    writeSegment(storage, 's1', 'archive')
    const fetchMock = vi.fn(async (url: string) =>
      url.includes('/specs')
        ? response({ capabilities: CAPABILITY_ROWS })
        : response({
            changes: [],
            archived: [],
            counts: { active: 0, archived: 0, capabilities: 2 },
          }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const first = mount(
      RootBody as never,
      {
        tab: fakeTab(SPECS_ADDRESS).tab,
        initialSegment: 'specs',
        sessionId: 's1',
        t,
        draft: () => {},
        open: () => {},
        storage,
      } as never,
    )
    first.render()
    await settle()
    first.render()
    expect(viewProps(first.tree, RootView).segment).toBe('specs')
    expect(readSegment(storage, 's1')).toBe('specs')
    first.destroy()

    const second = mount(
      RootBody as never,
      {
        tab: fakeTab(ROOT_ADDRESS).tab,
        initialSegment: 'changes',
        sessionId: 's1',
        t,
        draft: () => {},
        open: () => {},
        storage,
      } as never,
    )
    second.render()
    await settle()
    second.render()
    expect(viewProps(second.tree, RootView).segment).toBe('specs')
    expect((viewProps(second.tree, RootView).capabilities as { phase: string }).phase).toBe('ready')
    second.destroy()
  })

  it('lets the explicit Specs address win over a remembered segment', async () => {
    const { storage } = memoryStorage()
    writeSegment(storage, 's1', 'archive')
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url.includes('/specs')
          ? response({ capabilities: CAPABILITY_ROWS })
          : response({
              changes: [],
              archived: [],
              counts: { active: 0, archived: 0, capabilities: 2 },
            }),
      ),
    )
    const body = mount(
      RootBody as never,
      {
        tab: fakeTab(SPECS_ADDRESS).tab,
        initialSegment: 'specs',
        sessionId: 's1',
        t,
        draft: () => {},
        open: () => {},
        storage,
      } as never,
    )
    body.render()
    await settle()
    body.render()
    expect(viewProps(body.tree, RootView).segment).toBe('specs')
    body.destroy()
  })
})

describe('OpenSpec panel snapshot paint', () => {
  it('paints only after the Host response and replaces it after a refresh', async () => {
    const first = deferred<Response>()
    const second = deferred<Response>()
    let calls = 0
    const fetchMock = vi.fn((_url: string) => {
      calls += 1
      return calls === 1 ? first.promise : second.promise
    })
    vi.stubGlobal('fetch', fetchMock)
    const tab = fakeTab(changeAddress('add-auth'))
    const body = mount(ChangeBody as never, changeProps({ tab: tab.tab }) as never)
    body.render()

    // Nothing is painted from page memory before the Host confirms the view.
    expect(textOf(body.tree)).toContain('Loading…')
    expect(nodes(body.tree).some((node) => node.type === ChangeView)).toBe(false)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    first.resolve(response({ change: FULL }))
    await settle()
    body.render()
    const painted = viewProps(body.tree, ChangeView)
    expect(painted.refreshing).toBe(false)
    expect((painted.change as ChangeDetail).completedTasks).toBe(4)

    // The native refresh checks the source again and replaces the shown row.
    tab.commands[0]?.refresh?.()
    expect(String(fetchMock.mock.calls.at(-1)?.[0])).toContain('fresh=1')
    second.resolve(response({ change: COMPLETE }))
    await settle()
    body.render()
    const replaced = viewProps(body.tree, ChangeView)
    expect(replaced.refreshing).toBe(false)
    expect((replaced.change as ChangeDetail).completedTasks).toBe(12)
    body.destroy()
  })

  it('never paints a foreign workspace and repaints after page memory is reset', async () => {
    const s1Row = row('add-auth', 'in-progress', 4, 12, EMPTY_PRESENCE, { summary: 'Active.' })
    const s2Row = row('other-change', 'in-progress', 2, 3, EMPTY_PRESENCE, { summary: 'Other.' })
    const listBody = (changes: ChangeRow[], workspace: string): unknown => ({
      changes,
      archived: [],
      counts: { active: 1, archived: 0, capabilities: 0 },
      workspace,
      version: 0,
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        String(url).includes('session=s2')
          ? response(listBody([s2Row], 'w2'))
          : response(listBody([s1Row], 'w1')),
      ),
    )
    const rootText = (body: Mounted<never>): string =>
      textOf(RootView(viewProps(body.tree, RootView) as never))
    const first = mount(RootBody as never, rootBodyProps() as never)
    first.render()
    await settle()
    first.render()
    expect(rootText(first)).toContain('add-auth')

    // A page-memory reset leaves nothing to paint; the warm Host response supplies rows.
    clearReads()
    const second = mount(RootBody as never, rootBodyProps({ sessionId: 's2' }) as never)
    second.render()
    expect(rootText(second)).toContain('Loading…')
    expect(rootText(second)).not.toContain('add-auth')
    await settle()
    second.render()
    expect(rootText(second)).toContain('other-change')
    expect(rootText(second)).not.toContain('add-auth')
    first.destroy()
    second.destroy()
  })

  it('replaces the painted rows when the session root changes during a pending read', async () => {
    const first = deferred<Response>()
    const second = deferred<Response>()
    let calls = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(() => {
        calls += 1
        return calls === 1 ? first.promise : second.promise
      }),
    )
    const tab = fakeTab(ROOT_ADDRESS)
    const body = mount(RootBody as never, rootBodyProps({ tab: tab.tab }) as never)
    const rootText = (): string => textOf(RootView(viewProps(body.tree, RootView) as never))
    body.render()
    first.resolve(
      response({
        changes: [row('add-auth', 'in-progress', 1, 2, EMPTY_PRESENCE, { summary: 'Old root.' })],
        archived: [],
        counts: { active: 1, archived: 0, capabilities: 0 },
        workspace: 'w1',
        version: 0,
      }),
    )
    await settle()
    body.render()
    expect(rootText()).toContain('add-auth')

    // Root switch: the confirmation arrives while the read is pending.
    tab.commands[0]?.refresh?.()
    second.resolve(
      response({
        changes: [row('moved-root', 'in-progress', 1, 2, EMPTY_PRESENCE, { summary: 'New root.' })],
        archived: [],
        counts: { active: 1, archived: 0, capabilities: 0 },
        workspace: 'w2',
        version: 0,
      }),
    )
    await settle()
    body.render()
    expect(rootText()).toContain('moved-root')
    expect(rootText()).not.toContain('add-auth')
    body.destroy()
  })

  it('clears every loaded segment when the session root changes', async () => {
    const oldRow = row('old-change', 'in-progress', 1, 2, EMPTY_PRESENCE, { summary: 'Old.' })
    const newRow = row('new-change', 'in-progress', 1, 2, EMPTY_PRESENCE, { summary: 'New.' })
    const oldArchived = row('old-archive', 'complete', 1, 1, EMPTY_PRESENCE, {
      archived: true,
      archivedAt: '2026-10-27',
      phase: 'archived',
      summary: 'Old archived.',
    })
    const newArchived = row('new-archive', 'complete', 1, 1, EMPTY_PRESENCE, {
      archived: true,
      archivedAt: '2026-11-11',
      phase: 'archived',
      summary: 'New archived.',
    })
    let root = 'w1'
    const fetchMock = vi.fn(async (url: string) => {
      const current = root === 'w1'
      if (String(url).includes('archive=1')) {
        return response({
          changes: [],
          archived: current ? [oldArchived] : [newArchived],
          counts: { active: 0, archived: 1, capabilities: 0 },
          pending: [],
          workspace: root,
          version: 0,
        })
      }
      return response({
        changes: current ? [oldRow] : [newRow],
        archived: [],
        counts: { active: 1, archived: 1, capabilities: 0 },
        pending: [],
        workspace: root,
        version: 0,
      })
    })
    vi.stubGlobal('fetch', fetchMock)
    const tab = fakeTab(ROOT_ADDRESS)
    const body = mount(RootBody as never, rootBodyProps({ tab: tab.tab }) as never)
    const rootText = (): string => textOf(RootView(viewProps(body.tree, RootView) as never))
    body.render()
    await settle()
    body.render()
    expect(rootText()).toContain('old-change')

    // Both segments are loaded for the first root.
    chooseSegment(RootView(viewProps(body.tree, RootView) as never), 'archive')
    body.render()
    await settle()
    body.render()
    expect(rootText()).toContain('old-archive')
    chooseSegment(RootView(viewProps(body.tree, RootView) as never), 'changes')
    body.render()

    // The session root moves; the Changes refresh confirms the new workspace.
    root = 'w2'
    tab.commands[0]?.refresh?.()
    await settle()
    body.render()
    expect(rootText()).toContain('new-change')
    const beforeArchive = fetchMock.mock.calls.length

    // The Archive segment must be read against the new root, not kept.
    chooseSegment(RootView(viewProps(body.tree, RootView) as never), 'archive')
    body.render()
    await settle()
    body.render()
    expect(rootText()).not.toContain('old-archive')
    expect(rootText()).toContain('new-archive')
    expect(fetchMock.mock.calls.length).toBeGreaterThan(beforeArchive)
    body.destroy()
  })

  it('clears the old root when a total, not the Changes read, confirms the new one', async () => {
    const oldRow = row('old-active', 'in-progress', 1, 2, EMPTY_PRESENCE, { summary: 'Old root.' })
    const newRow = row('new-active', 'in-progress', 1, 2, EMPTY_PRESENCE, { summary: 'New root.' })
    const totals = deferred<Response>()
    let root = 'w1'
    const fetchMock = vi.fn((url: string) => {
      const target = String(url)
      if (target.includes('totals=1')) return totals.promise
      return Promise.resolve(
        response({
          changes: root === 'w1' ? [oldRow] : [newRow],
          archived: [],
          counts: { active: 1, archived: 0, capabilities: 0 },
          pending: target.includes('active=1') && root === 'w1' ? ['archive', 'specs'] : [],
          workspace: root,
          version: 0,
        }),
      )
    })
    vi.stubGlobal('fetch', fetchMock)
    const body = mount(RootBody as never, rootBodyProps() as never)
    const rootText = (): string => textOf(RootView(viewProps(body.tree, RootView) as never))
    body.render()
    await settle()
    body.render()
    expect(rootText()).toContain('old-active')

    // The session root moves while both counters are still in flight; a counter
    // (not the Changes read) confirms the new workspace first.
    root = 'w2'
    totals.resolve(response({ counts: { archived: 2 }, pending: [], workspace: 'w2', version: 0 }))
    await settle()
    body.render()
    expect(rootText()).not.toContain('old-active')
    await settle()
    body.render()
    expect(rootText()).toContain('new-active')
    expect(rootText()).not.toContain('old-active')
    body.destroy()
  })

  it('clears a loaded segment when the Host refuses the session', async () => {
    const archived = row('old-archive', 'complete', 1, 1, EMPTY_PRESENCE, {
      archived: true,
      archivedAt: '2026-10-27',
      phase: 'archived',
      summary: 'Old archived.',
    })
    let live = true
    const fetchMock = vi.fn(async (url: string) => {
      if (!live) {
        return response(
          { error: 'The session is not live in this host.', code: 'session' },
          false,
          400,
        )
      }
      if (String(url).includes('archive=1')) {
        return response({
          changes: [],
          archived: [archived],
          counts: { active: 0, archived: 1, capabilities: 0 },
          pending: [],
          workspace: 'w1',
          version: 0,
        })
      }
      return response({
        changes: [],
        archived: [],
        counts: { active: 0, archived: 1, capabilities: 0 },
        pending: [],
        workspace: 'w1',
        version: 0,
      })
    })
    vi.stubGlobal('fetch', fetchMock)
    const tab = fakeTab(ROOT_ADDRESS)
    const body = mount(RootBody as never, rootBodyProps({ tab: tab.tab }) as never)
    const rootTree = (): unknown => RootView(viewProps(body.tree, RootView) as never)
    body.render()
    await settle()
    body.render()
    chooseSegment(rootTree(), 'archive')
    body.render()
    await settle()
    body.render()
    expect(textOf(rootTree())).toContain('old-archive')

    // A Refresh after the session left the registry is refused; no row survives.
    live = false
    tab.commands[0]?.refresh?.()
    await settle()
    body.render()
    await settle()
    body.render()
    expect(textOf(rootTree())).not.toContain('old-archive')
    expect(textOf(rootTree())).toContain('not live in this host')
    expect(buttonByText(rootTree(), 'Retry')).toBeDefined()
    body.destroy()
  })

  it('clears the rows and binding immediately when the workspace loses its root, then retries', async () => {
    const activeRow = row('add-auth', 'in-progress', 1, 2, EMPTY_PRESENCE, { summary: 'Active.' })
    let root = 'w1'
    const fetchMock = vi.fn(async () => {
      if (root === 'missing') {
        return response({ error: NO_LOCAL_ROOT_MESSAGE, code: 'root' }, false, 500)
      }
      return response({
        changes: [activeRow],
        archived: [],
        counts: { active: 1, archived: 0, capabilities: 0 },
        pending: [],
        workspace: 'w1',
        version: 0,
      })
    })
    vi.stubGlobal('fetch', fetchMock)
    const tab = fakeTab(ROOT_ADDRESS)
    const body = mount(RootBody as never, rootBodyProps({ tab: tab.tab }) as never)
    const rootTree = (): unknown => RootView(viewProps(body.tree, RootView) as never)
    body.render()
    await settle()
    body.render()
    expect(textOf(rootTree())).toContain('add-auth')
    expect(workspaceOf('s1')).toBe('w1')

    // The session's cwd moved to a workspace with no local OpenSpec root.
    root = 'missing'
    tab.commands[0]?.refresh?.()
    await settle()
    body.render()
    expect(textOf(rootTree())).not.toContain('add-auth')
    expect(textOf(rootTree())).toContain(NO_LOCAL_ROOT_MESSAGE)
    expect(buttonByText(rootTree(), 'Retry')).toBeDefined()
    expect(workspaceOf('s1')).toBeUndefined()

    // Creating the root and retrying recovers without reopening the panel.
    root = 'w1'
    click(buttonByText(rootTree(), 'Retry') as Found)
    await settle()
    body.render()
    expect(textOf(rootTree())).toContain('add-auth')
    expect(textOf(rootTree())).not.toContain(NO_LOCAL_ROOT_MESSAGE)
    body.destroy()
  })

  it('ignores a late session refusal from a panel connection that was reopened', async () => {
    const oldRefusal = deferred<Response>()
    const newRow = row('new-change', 'in-progress', 1, 2, EMPTY_PRESENCE, { summary: 'New.' })
    let calls = 0
    const fetchMock = vi.fn(() => {
      calls += 1
      if (calls === 1) return oldRefusal.promise
      return Promise.resolve(
        response({
          changes: [newRow],
          archived: [],
          counts: { active: 1, archived: 0, capabilities: 0 },
          pending: [],
          workspace: 'w2',
          version: 0,
        }),
      )
    })
    vi.stubGlobal('fetch', fetchMock)
    const first = mount(RootBody as never, rootBodyProps() as never)
    first.render()
    first.destroy()

    const second = mount(RootBody as never, rootBodyProps() as never)
    const rootTree = (): unknown => RootView(viewProps(second.tree, RootView) as never)
    second.render()
    await settle()
    second.render()
    expect(textOf(rootTree())).toContain('new-change')
    const generation = bindingGeneration('s1')

    // The old connection's refusal lands after the new panel is ready.
    oldRefusal.resolve(
      response({ error: 'The session is not live in this host.', code: 'session' }, false, 400),
    )
    await settle()
    second.render()
    expect(textOf(rootTree())).toContain('new-change')
    expect(textOf(rootTree())).not.toContain('not live in this host')
    expect(workspaceOf('s1')).toBe('w2')
    expect(bindingGeneration('s1')).toBe(generation)
    second.destroy()
  })

  it('paints a confirmed page snapshot while verification runs and never foreign content', async () => {
    const base = row('add-auth', 'in-progress', 1, 2, EMPTY_PRESENCE, { summary: 'Warm.' })
    const later = row('later-change', 'in-progress', 1, 2, EMPTY_PRESENCE, { summary: 'Newer.' })
    const other = row('other-change', 'in-progress', 1, 2, EMPTY_PRESENCE, { summary: 'Other.' })
    const bodyOf = (rows: ChangeRow[], workspace: string): unknown => ({
      changes: rows,
      archived: [],
      counts: { active: rows.length, archived: 0, capabilities: 0 },
      workspace,
      version: 0,
    })
    const verification = deferred<Response>()
    let calls = 0
    const fetchMock = vi.fn((url: string) => {
      if (String(url).includes('session=s2')) {
        return Promise.resolve(response(bodyOf([other], 'w2')))
      }
      calls += 1
      return calls === 2 ? verification.promise : Promise.resolve(response(bodyOf([base], 'w1')))
    })
    vi.stubGlobal('fetch', fetchMock)
    const firstTab = fakeTab(ROOT_ADDRESS)
    const first = mount(RootBody as never, rootBodyProps({ tab: firstTab.tab }) as never)
    first.render()
    await settle()
    first.render()
    expect(textOf(RootView(viewProps(first.tree, RootView) as never))).toContain('add-auth')

    // The same session's second tab paints the confirmed snapshot at once.
    const secondTab = fakeTab(ROOT_ADDRESS)
    const second = mount(RootBody as never, rootBodyProps({ tab: secondTab.tab }) as never)
    second.render()
    const secondTree = (): unknown => RootView(viewProps(second.tree, RootView) as never)
    expect(textOf(secondTree())).toContain('add-auth')
    expect(viewProps(second.tree, RootView).refreshing).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(2)

    // The delayed verification replaces the painted rows and clears the flag.
    verification.resolve(response(bodyOf([later], 'w1')))
    await settle()
    second.render()
    expect(textOf(secondTree())).toContain('later-change')
    expect(textOf(secondTree())).not.toContain('add-auth')
    expect(viewProps(second.tree, RootView).refreshing).toBe(false)

    // A session without a confirmed binding paints nothing from page memory.
    const third = mount(
      RootBody as never,
      rootBodyProps({ sessionId: 's2', tab: fakeTab(ROOT_ADDRESS).tab }) as never,
    )
    third.render()
    expect(textOf(RootView(viewProps(third.tree, RootView) as never))).not.toContain('add-auth')
    await settle()
    third.render()
    expect(textOf(RootView(viewProps(third.tree, RootView) as never))).toContain('other-change')

    // Tab actions stay session-local: this tab refreshes its own session only.
    const before = fetchMock.mock.calls.length
    secondTab.commands[0]?.refresh?.()
    await settle()
    expect(fetchMock.mock.calls.length).toBe(before + 1)
    expect(String(fetchMock.mock.calls.at(-1)?.[0])).toContain('session=s1')
    first.destroy()
    second.destroy()
    third.destroy()
  })

  it('uses the confirmed Archive count after the Archive segment refreshes', async () => {
    let archivedCount = 5
    const fetchMock = vi.fn(async (url: string) => {
      if (String(url).includes('archive=1')) {
        return response({
          changes: [],
          archived: [],
          counts: { active: 0, archived: archivedCount, capabilities: 0 },
          pending: [],
          workspace: 'w',
          version: 0,
        })
      }
      return response({
        changes: [],
        archived: [],
        counts: { active: 0, archived: 2, capabilities: 0 },
        pending: [],
        workspace: 'w',
        version: 0,
      })
    })
    vi.stubGlobal('fetch', fetchMock)
    const tab = fakeTab(ROOT_ADDRESS)
    const body = mount(RootBody as never, rootBodyProps({ tab: tab.tab }) as never)
    const labels = (): string[] =>
      (
        segmented(RootView(viewProps(body.tree, RootView) as never)).props.options as Array<{
          label: string
        }>
      ).map((option) => option.label)
    body.render()
    await settle()
    body.render()
    chooseSegment(RootView(viewProps(body.tree, RootView) as never), 'archive')
    body.render()
    await settle()
    body.render()
    expect(labels()).toContain('Archive 5')

    archivedCount = 7
    tab.commands[0]?.refresh?.()
    await settle()
    body.render()
    expect(labels()).toContain('Archive 7')
    body.destroy()
  })

  it('paints the empty Changes list before its archive preview settles', async () => {
    const preview = deferred<Response>()
    const fetchMock = vi.fn((url: string) => {
      const target = String(url)
      if (target.includes('totals=1')) {
        return Promise.resolve(
          response({
            counts: target.includes('segment=archive') ? { archived: 2 } : { capabilities: 1 },
            pending: [],
            workspace: 'w',
            version: 0,
          }),
        )
      }
      if (target.includes('preview=1')) return preview.promise
      return Promise.resolve(
        response({
          changes: [],
          archived: [],
          counts: { active: 0, archived: 0, capabilities: 0 },
          pending: ['archive', 'specs'],
          workspace: 'w',
          version: 0,
        }),
      )
    })
    vi.stubGlobal('fetch', fetchMock)
    const body = mount(RootBody as never, rootBodyProps() as never)
    const rootTree = (): unknown => RootView(viewProps(body.tree, RootView) as never)
    const labels = (): unknown[] =>
      (segmented(rootTree()).props.options as Array<{ label: string }>).map(
        (option) => option.label,
      )
    body.render()
    await settle()
    body.render()
    await settle()
    body.render()
    // The confirmed empty list and both totals are on screen while the preview
    // is still pending, so its read never blocks the paint.
    expect(textOf(rootTree())).toContain('Explore')
    expect(labels()).toEqual(['Changes 0', 'Specs 1', 'Archive 2'])
    expect(textOf(rootTree())).not.toContain(ARCHIVED_ROW.name)

    preview.resolve(
      response({
        changes: [],
        archived: [ARCHIVED_ROW],
        counts: { active: 0, archived: 2, capabilities: 1 },
        pending: [],
        workspace: 'w',
        version: 0,
      }),
    )
    await settle()
    body.render()
    expect(textOf(rootTree())).toContain(ARCHIVED_ROW.name)
    body.destroy()
  })

  it('reports a failed archive preview with a working Retry', async () => {
    let previewFails = true
    const fetchMock = vi.fn(async (url: string) => {
      const target = String(url)
      if (target.includes('totals=1')) {
        return response({
          counts: { active: 0, archived: 2, capabilities: 1 },
          pending: [],
          workspace: 'w',
          version: 0,
        })
      }
      if (target.includes('preview=1')) {
        return previewFails
          ? response({ error: 'the preview read failed' }, false)
          : response({
              changes: [],
              archived: [ARCHIVED_ROW],
              counts: { active: 0, archived: 2, capabilities: 1 },
              pending: [],
              workspace: 'w',
              version: 0,
            })
      }
      return response({
        changes: [],
        archived: [],
        counts: { active: 0, archived: 0, capabilities: 0 },
        pending: ['archive', 'specs'],
        workspace: 'w',
        version: 0,
      })
    })
    vi.stubGlobal('fetch', fetchMock)
    const body = mount(RootBody as never, rootBodyProps() as never)
    const rootTree = (): unknown => RootView(viewProps(body.tree, RootView) as never)
    body.render()
    await settle()
    body.render()
    await settle()
    body.render()
    // The empty view still answers; the failed preview states its cause.
    expect(textOf(rootTree())).toContain('Explore')
    expect(textOf(rootTree())).toContain('the preview read failed')
    expect(buttonByText(rootTree(), 'Retry')).toBeDefined()

    previewFails = false
    click(buttonByText(rootTree(), 'Retry') as Found)
    await settle()
    body.render()
    await settle()
    body.render()
    expect(textOf(rootTree())).not.toContain('the preview read failed')
    expect(textOf(rootTree())).toContain(ARCHIVED_ROW.name)
    body.destroy()
  })

  it('publishes each total as it arrives and keeps the successful sibling', async () => {
    let specsFails = true
    const activeRow = row('add-auth', 'in-progress', 1, 2)
    const fetchMock = vi.fn(async (url: string) => {
      const target = String(url)
      if (target.includes('totals=1')) {
        if (target.includes('segment=archive')) {
          return response({
            counts: { archived: 5 },
            pending: [],
            workspace: 'w',
            version: 0,
          })
        }
        return specsFails
          ? response({ error: 'the inventory read failed' }, false)
          : response({
              counts: { capabilities: 3 },
              pending: [],
              workspace: 'w',
              version: 0,
            })
      }
      return response({
        changes: [activeRow],
        archived: [],
        counts: { active: 1, archived: 0, capabilities: 0 },
        pending: ['archive', 'specs'],
        workspace: 'w',
        version: 0,
      })
    })
    vi.stubGlobal('fetch', fetchMock)
    const body = mount(RootBody as never, rootBodyProps() as never)
    const rootTree = (): unknown => RootView(viewProps(body.tree, RootView) as never)
    const labels = (): unknown[] =>
      (segmented(rootTree()).props.options as Array<{ label: string }>).map(
        (option) => option.label,
      )
    body.render()
    await settle()
    body.render()
    await settle()
    body.render()
    // The archive family resolved and stays; only the failed family shows its cause.
    expect(labels()).toEqual(['Changes 1', 'Specs …', 'Archive 5'])
    expect(textOf(rootTree())).toContain('the inventory read failed')

    specsFails = false
    click(buttonByText(rootTree(), 'Retry') as Found)
    await settle()
    body.render()
    await settle()
    body.render()
    await settle()
    body.render()
    expect(labels()).toEqual(['Changes 1', 'Specs 3', 'Archive 5'])
    expect(textOf(rootTree())).not.toContain('the inventory read failed')
    body.destroy()
  })

  it('re-reads a second session reply older than an external archive', async () => {
    const done = row('done-move', 'complete', 1, 1, EMPTY_PRESENCE, { phase: 'complete' })
    const archivedRow = row('2026-11-11-done-move', 'complete', 1, 1, EMPTY_PRESENCE, {
      phase: 'archived',
      archived: true,
      archivedAt: '2026-11-11',
    })
    let version = 0
    const stale = deferred<Response>()
    let secondSessionReads = 0
    const listBody = (): Response =>
      response({
        changes: version === 0 ? [done] : [],
        archived: version === 0 ? [] : [archivedRow],
        counts: { active: version === 0 ? 1 : 0, archived: version === 0 ? 0 : 1, capabilities: 0 },
        workspace: 'w',
        version,
      })
    const fetchMock = vi.fn((url: string, _init?: { method?: string }) => {
      const target = String(url)
      if (target.includes('session=s2') && target.includes('active=1')) {
        secondSessionReads += 1
        if (secondSessionReads === 2) return stale.promise
      }
      return Promise.resolve(listBody())
    })
    vi.stubGlobal('fetch', fetchMock)
    const firstTab = fakeTab(ROOT_ADDRESS)
    const first = mount(RootBody as never, rootBodyProps({ tab: firstTab.tab }) as never)
    first.render()
    await settle()
    first.render()
    const secondTab = fakeTab(ROOT_ADDRESS)
    const second = mount(
      RootBody as never,
      rootBodyProps({ sessionId: 's2', tab: secondTab.tab }) as never,
    )
    second.render()
    await settle()
    second.render()
    expect(textOf(RootView(viewProps(second.tree, RootView) as never))).toContain('done-move')

    // The second session's refresh is in flight when the change is archived outside the panel.
    secondTab.commands[0]?.refresh?.()
    version = 1
    // A newer reply from the first session advances the page memory for the workspace.
    firstTab.commands[0]?.refresh?.()
    await settle()
    first.render()
    expect(version).toBe(1)
    expect(
      (
        segmented(RootView(viewProps(first.tree, RootView) as never)).props.options as Array<{
          label: string
        }>
      ).map((option) => option.label),
    ).toEqual(['Changes 0', 'Specs 0', 'Archive 1'])

    // Its reply predates the archive: the panel re-reads instead of painting it.
    const staleBody = response({
      changes: [done],
      archived: [],
      counts: { active: 1, archived: 0, capabilities: 0 },
      workspace: 'w',
      version: 0,
    })
    stale.resolve(staleBody)
    await settle()
    second.render()
    expect(secondSessionReads).toBe(3)
    const shown = viewProps(second.tree, RootView).changes as {
      value?: { changes: Array<{ name: string }> }
    }
    expect(shown.value?.changes).toEqual([])
    expect(
      (
        segmented(RootView(viewProps(second.tree, RootView) as never)).props.options as Array<{
          label: string
        }>
      ).map((option) => option.label),
    ).toEqual(['Changes 0', 'Specs 0', 'Archive 1'])
    expect(
      fetchMock.mock.calls.some(
        ([, init]) => (init as { method?: string } | undefined)?.method === 'POST',
      ),
    ).toBe(false)
    first.destroy()
    second.destroy()
  })

  it('updates another session’s preloaded segments and capability history after an archive', async () => {
    const done = row('done-move', 'complete', 1, 1, EMPTY_PRESENCE, { phase: 'complete' })
    const archivedRow = row('2026-11-11-done-move', 'complete', 1, 1, EMPTY_PRESENCE, {
      phase: 'archived',
      archived: true,
      archivedAt: '2026-11-11',
    })
    const producer = {
      name: '2026-11-11-done-move',
      date: '2026-11-11',
      completedTasks: 1,
      totalTasks: 1,
      commit: null,
    }
    let archived = false
    let version = 0
    let archiveReads = 0
    let restReads = 0
    const listBody = (): Record<string, unknown> => ({
      changes: archived ? [] : [done],
      archived: [],
      counts: { active: archived ? 0 : 1, archived: archived ? 1 : 0, capabilities: 0 },
      pending: [],
      workspace: 'w',
      version,
    })
    const fetchMock = vi.fn(async (url: string, _init?: { method?: string }) => {
      const target = String(url)
      if (target.includes('archive=1')) {
        archiveReads += 1
        return response({
          changes: [],
          archived: archived ? [archivedRow] : [],
          counts: { active: archived ? 0 : 1, archived: archived ? 1 : 0, capabilities: 0 },
          pending: [],
          workspace: 'w',
          version,
        })
      }
      if (target.includes('preview=1')) {
        return response({
          changes: [],
          archived: archived ? [archivedRow] : [],
          counts: { active: 0, archived: archived ? 1 : 0, capabilities: 0 },
          pending: [],
          workspace: 'w',
          version,
        })
      }
      if (target.includes('/specs') && target.includes('rest=1')) {
        restReads += 1
        return response({
          extra: {
            purpose: 'Authenticate requests.',
            requirements: [],
            history: archived ? [producer] : [],
            commit: null,
          },
          workspace: 'w',
          version,
        })
      }
      if (target.includes('/specs')) {
        return response({
          capability: {
            id: 'auth',
            requirementCount: 0,
            body: '# auth',
            modified: '2026-10-01T00:00:00',
          },
          pending: ['requirements', 'history', 'commit'],
          workspace: 'w',
          version,
        })
      }
      return response(listBody())
    })
    vi.stubGlobal('fetch', fetchMock)
    const firstTab = fakeTab(ROOT_ADDRESS)
    const first = mount(RootBody as never, rootBodyProps({ tab: firstTab.tab }) as never)
    const secondTab = fakeTab(ROOT_ADDRESS)
    const second = mount(
      RootBody as never,
      rootBodyProps({ sessionId: 's2', tab: secondTab.tab }) as never,
    )
    const secondTree = (): unknown => RootView(viewProps(second.tree, RootView) as never)
    const activeNames = (): string[] =>
      (
        (
          viewProps(second.tree, RootView).changes as {
            value?: { changes: Array<{ name: string }> }
          }
        ).value?.changes ?? []
      ).map((entry) => entry.name)
    first.render()
    second.render()
    await settle()
    first.render()
    second.render()
    expect(activeNames()).toEqual(['done-move'])

    // The second session preloads Archive and loads a capability history.
    chooseSegment(secondTree(), 'archive')
    second.render()
    await settle()
    second.render()
    expect(archiveReads).toBe(1)
    chooseSegment(secondTree(), 'changes')
    second.render()
    const capabilityTab = fakeTab(capabilityAddress('auth'))
    const capability = mount(
      CapabilityBody as never,
      { tab: capabilityTab.tab, id: 'auth', sessionId: 's2', t, open: () => {} } as never,
    )
    capability.render()
    await settle()
    capability.render()
    expect(restReads).toBe(1)

    // The archive lands outside the panel; the first session's Refresh sees the new version.
    archived = true
    version = 1
    firstTab.commands[0]?.refresh?.()
    await settle()
    first.render()
    second.render()
    capability.render()
    await settle()
    second.render()
    capability.render()
    // The preloaded Archive and the capability history re-read without a switch.
    expect(archiveReads).toBeGreaterThan(1)
    expect(restReads).toBeGreaterThan(1)
    expect(activeNames()).toEqual([])
    chooseSegment(secondTree(), 'archive')
    second.render()
    await settle()
    second.render()
    expect(textOf(secondTree())).toContain('2026-11-11-done-move')
    ;(viewProps(capability.tree, CapabilityView).onSection as (next: string) => void)('history')
    capability.render()
    expect(textOf(CapabilityView(viewProps(capability.tree, CapabilityView) as never))).toContain(
      '2026-11-11-done-move',
    )
    expect(
      fetchMock.mock.calls.some(
        ([, init]) => (init as { method?: string } | undefined)?.method === 'POST',
      ),
    ).toBe(false)
    first.destroy()
    second.destroy()
    capability.destroy()
  })

  it('refreshes a preloaded Specs view when another session sees a newer workspace version', async () => {
    let version = 0
    const fetchMock = vi.fn(async (url: string, _init?: { method?: string }) => {
      const target = String(url)
      if (target.includes(SPECS_PATH)) {
        return response({
          capabilities: version === 0 ? [CAPABILITY_ROWS[0]] : CAPABILITY_ROWS,
          workspace: 'w',
          version,
        })
      }
      return response({
        changes: [],
        archived: [],
        counts: { active: 0, archived: 0, capabilities: version === 0 ? 1 : 2 },
        pending: [],
        workspace: 'w',
        version,
      })
    })
    vi.stubGlobal('fetch', fetchMock)
    const changesTab = fakeTab(ROOT_ADDRESS)
    const changes = mount(RootBody as never, rootBodyProps({ tab: changesTab.tab }) as never)
    const specsTab = fakeTab(ROOT_ADDRESS)
    const specs = mount(
      RootBody as never,
      rootBodyProps({ sessionId: 's2', initialSegment: 'specs', tab: specsTab.tab }) as never,
    )
    changes.render()
    specs.render()
    await settle()
    changes.render()
    specs.render()
    const specsText = (): string => textOf(RootView(viewProps(specs.tree, RootView) as never))
    expect(specsText()).toContain('admin-indicator')
    expect(specsText()).not.toContain('openspec-panel')

    // An external spec sync advances the version; the Changes session's Refresh
    // discovers it and the preloaded Specs view re-reads without a segment switch.
    version = 1
    changesTab.commands[0]?.refresh?.()
    await settle()
    changes.render()
    specs.render()
    await settle()
    specs.render()
    expect(specsText()).toContain('openspec-panel')
    expect(
      fetchMock.mock.calls.some(
        ([, init]) => (init as { method?: string } | undefined)?.method === 'POST',
      ),
    ).toBe(false)
    changes.destroy()
    specs.destroy()
  })

  it('re-reads mounted views at the announced version without forcing another Host version', async () => {
    let hostVersion = 0
    let archived = false
    const activeRow = row('done-move', 'complete', 1, 1, EMPTY_PRESENCE, { phase: 'complete' })
    const archivedRow = row('2026-11-11-done-move', 'complete', 1, 1, EMPTY_PRESENCE, {
      phase: 'archived',
      archived: true,
      archivedAt: '2026-11-11',
    })
    const fetchMock = vi.fn(async (url: string, _init?: { method?: string }) => {
      const target = new URL(String(url), 'http://host')
      const fresh = target.searchParams.get('fresh') === '1'
      const observed = target.searchParams.get('version')
      if (fresh && (observed === null || Number(observed) === hostVersion)) hostVersion += 1
      if (target.searchParams.get('archive') === '1') {
        return response({
          changes: [],
          archived: archived ? [archivedRow] : [],
          counts: { active: 0, archived: archived ? 1 : 0, capabilities: 0 },
          pending: [],
          workspace: 'w',
          version: hostVersion,
        })
      }
      if (target.searchParams.get('preview') === '1') {
        return response({
          changes: [],
          archived: archived ? [archivedRow] : [],
          counts: { active: 0, archived: archived ? 1 : 0, capabilities: 0 },
          pending: [],
          workspace: 'w',
          version: hostVersion,
        })
      }
      return response({
        changes: archived ? [] : [activeRow],
        archived: [],
        counts: { active: archived ? 0 : 1, archived: 0, capabilities: 0 },
        pending: [],
        workspace: 'w',
        version: hostVersion,
      })
    })
    vi.stubGlobal('fetch', fetchMock)
    const firstTab = fakeTab(ROOT_ADDRESS)
    const first = mount(RootBody as never, rootBodyProps({ tab: firstTab.tab }) as never)
    const secondTab = fakeTab(ROOT_ADDRESS)
    const second = mount(
      RootBody as never,
      rootBodyProps({ sessionId: 's2', tab: secondTab.tab }) as never,
    )
    first.render()
    second.render()
    await settle()
    first.render()
    second.render()
    expect(hostVersion).toBe(0)
    const secondTree = (): unknown => RootView(viewProps(second.tree, RootView) as never)
    chooseSegment(secondTree(), 'archive')
    second.render()
    await settle()
    second.render()
    chooseSegment(secondTree(), 'changes')
    second.render()

    // The external archive is first seen by a manual Refresh at the current version.
    archived = true
    const before = fetchMock.mock.calls.length
    firstTab.commands[0]?.refresh?.()
    await settle()
    first.render()
    second.render()
    await settle()
    second.render()
    await settle()
    second.render()
    const forced = fetchMock.mock.calls.filter(([url]) => String(url).includes('fresh=1'))
    expect(forced).toHaveLength(1)
    expect(hostVersion).toBe(1)
    expect(fetchMock.mock.calls.length - before).toBeLessThanOrEqual(6)
    expect(
      (
        viewProps(second.tree, RootView).changes as {
          value?: { changes: Array<{ name: string }> }
        }
      ).value?.changes,
    ).toEqual([])
    chooseSegment(secondTree(), 'archive')
    second.render()
    await settle()
    second.render()
    expect(textOf(secondTree())).toContain('2026-11-11-done-move')
    expect(
      fetchMock.mock.calls.some(
        ([, init]) => (init as { method?: string } | undefined)?.method === 'POST',
      ),
    ).toBe(false)
    first.destroy()
    second.destroy()
  })

  it('refreshes neighboring views and preloaded Archive when a row check discovers a new version', async () => {
    let archived = false
    const activeRow = row('done-move', 'complete', 1, 1, EMPTY_PRESENCE, { phase: 'complete' })
    const archivedRow = row('2026-11-11-done-move', 'complete', 1, 1, EMPTY_PRESENCE, {
      phase: 'archived',
      archived: true,
      archivedAt: '2026-11-11',
    })
    const producer = {
      name: '2026-11-11-done-move',
      date: '2026-11-11',
      completedTasks: 1,
      totalTasks: 1,
      commit: null,
    }
    let archiveReads = 0
    let restReads = 0
    let specsTotalReads = 0
    const fetchMock = vi.fn(async (url: string, _init?: { method?: string }) => {
      const target = String(url)
      if (target.includes('row=done-move')) {
        return response({ row: null, workspace: 'w', version: 1 })
      }
      if (target.includes('totals=1')) {
        const specs = target.includes('segment=specs')
        if (specs) specsTotalReads += 1
        return response({
          counts: specs ? { capabilities: archived ? 2 : 1 } : { archived: archived ? 1 : 0 },
          pending: [],
          workspace: 'w',
          version: archived ? 1 : 0,
        })
      }
      if (target.includes('archive=1')) {
        archiveReads += 1
        return response({
          changes: [],
          archived: archived ? [archivedRow] : [],
          counts: { active: 0, archived: archived ? 1 : 0, capabilities: archived ? 2 : 1 },
          pending: [],
          workspace: 'w',
          version: archived ? 1 : 0,
        })
      }
      if (target.includes('preview=1')) {
        return response({
          changes: [],
          archived: archived ? [archivedRow] : [],
          counts: { active: 0, archived: archived ? 1 : 0, capabilities: archived ? 2 : 1 },
          pending: [],
          workspace: 'w',
          version: archived ? 1 : 0,
        })
      }
      if (target.includes('/specs') && target.includes('rest=1')) {
        restReads += 1
        return response({
          extra: {
            purpose: 'Auth.',
            requirements: [],
            history: archived ? [producer] : [],
            commit: null,
          },
          workspace: 'w',
          version: archived ? 1 : 0,
        })
      }
      if (target.includes('/specs')) {
        return response({
          capability: {
            id: 'auth',
            requirementCount: 0,
            body: '# auth',
            modified: '2026-10-01T00:00:00',
          },
          pending: ['requirements', 'history', 'commit'],
          workspace: 'w',
          version: archived ? 1 : 0,
        })
      }
      return response({
        changes: archived ? [] : [activeRow],
        archived: [],
        counts: { active: archived ? 0 : 1, archived: 0, capabilities: archived ? 2 : 1 },
        pending: [],
        workspace: 'w',
        version: archived ? 1 : 0,
      })
    })
    vi.stubGlobal('fetch', fetchMock)
    const firstTab = fakeTab(ROOT_ADDRESS)
    const first = mount(RootBody as never, rootBodyProps({ tab: firstTab.tab }) as never)
    const secondTab = fakeTab(ROOT_ADDRESS)
    const second = mount(
      RootBody as never,
      rootBodyProps({ sessionId: 's2', tab: secondTab.tab }) as never,
    )
    first.render()
    second.render()
    await settle()
    first.render()
    second.render()
    const firstTree = (): unknown => RootView(viewProps(first.tree, RootView) as never)
    const secondTree = (): unknown => RootView(viewProps(second.tree, RootView) as never)
    chooseSegment(firstTree(), 'archive')
    first.render()
    await settle()
    first.render()
    chooseSegment(secondTree(), 'archive')
    second.render()
    await settle()
    second.render()
    chooseSegment(firstTree(), 'changes')
    first.render()
    chooseSegment(secondTree(), 'changes')
    second.render()
    expect(archiveReads).toBe(2)
    const capability = mount(
      CapabilityBody as never,
      {
        tab: fakeTab(capabilityAddress('auth')).tab,
        id: 'auth',
        sessionId: 's1',
        t,
        open: () => {},
      } as never,
    )
    capability.render()
    await settle()
    capability.render()
    expect(restReads).toBe(1)

    // The external archive is first discovered by a row read returning null.
    archived = true
    const observation = nodes(first.tree).find((node) => node.type === ChangeListObservation)
    if (observation === undefined) throw new Error('change-list observation missing')
    ;(observation.props.refreshRow as (name: string, fresh?: boolean) => void)('done-move', false)
    await settle()
    first.render()
    second.render()
    capability.render()
    await settle()
    first.render()
    second.render()
    capability.render()
    await settle()
    first.render()
    second.render()
    capability.render()
    expect(archiveReads).toBeGreaterThan(2)
    expect(restReads).toBeGreaterThan(1)
    expect(specsTotalReads).toBeGreaterThan(0)
    const firstLabels = (): string[] =>
      (segmented(firstTree()).props.options as Array<{ label: string }>).map(
        (option) => option.label,
      )
    expect(firstLabels()).toContain('Specs 2')
    expect(firstLabels()).toContain('Archive 1')
    expect(
      (
        viewProps(second.tree, RootView).changes as {
          value?: { changes: Array<{ name: string }> }
        }
      ).value?.changes,
    ).toEqual([])
    chooseSegment(firstTree(), 'archive')
    first.render()
    await settle()
    first.render()
    expect(textOf(firstTree())).toContain('2026-11-11-done-move')
    chooseSegment(secondTree(), 'archive')
    second.render()
    await settle()
    second.render()
    expect(textOf(secondTree())).toContain('2026-11-11-done-move')
    ;(viewProps(capability.tree, CapabilityView).onSection as (next: string) => void)('history')
    capability.render()
    expect(textOf(CapabilityView(viewProps(capability.tree, CapabilityView) as never))).toContain(
      '2026-11-11-done-move',
    )
    expect(
      fetchMock.mock.calls.some(
        ([, init]) => (init as { method?: string } | undefined)?.method === 'POST',
      ),
    ).toBe(false)
    first.destroy()
    second.destroy()
    capability.destroy()
  })

  it('reloads the capability header when the second stage arrives at a newer version', async () => {
    let version = 0
    const restHeld = deferred<Response>()
    let restCalls = 0
    let fastCalls = 0
    const producer = {
      name: '2026-11-11-add-auth',
      date: '2026-11-11',
      completedTasks: 2,
      totalTasks: 2,
      commit: null,
    }
    const fetchMock = vi.fn(async (url: string, _init?: { method?: string }) => {
      const target = String(url)
      if (target.includes('/specs') && target.includes('rest=1')) {
        restCalls += 1
        if (restCalls === 1) return restHeld.promise
        return response({
          extra: {
            purpose: 'Auth.',
            requirements: [],
            history: version === 0 ? [] : [producer],
            commit: null,
          },
          workspace: 'w',
          version,
        })
      }
      if (target.includes('/specs')) {
        fastCalls += 1
        return response({
          capability: {
            id: 'auth',
            requirementCount: 1,
            body: version === 0 ? '# A body' : '# B body',
            modified: version === 0 ? '2026-10-01T00:00:00' : '2026-10-02T00:00:00',
          },
          pending: ['requirements', 'history', 'commit'],
          workspace: 'w',
          version,
        })
      }
      return response({
        changes: [],
        archived: [],
        counts: { active: 0, archived: 0, capabilities: version === 0 ? 1 : 2 },
        pending: [],
        workspace: 'w',
        version,
      })
    })
    vi.stubGlobal('fetch', fetchMock)
    const rootTab = fakeTab(ROOT_ADDRESS)
    const root = mount(RootBody as never, rootBodyProps({ tab: rootTab.tab }) as never)
    root.render()
    await settle()
    root.render()
    const capability = mount(
      CapabilityBody as never,
      {
        tab: fakeTab(capabilityAddress('auth')).tab,
        id: 'auth',
        sessionId: 's1',
        t,
        open: () => {},
      } as never,
    )
    capability.render()
    await settle()
    capability.render()
    expect(fastCalls).toBe(1)
    expect(restCalls).toBe(1)
    expect((viewProps(capability.tree, CapabilityView).capability as CapabilityDetail).body).toBe(
      '# A body',
    )

    // Another session's Refresh discovers a synced spec while the old rest is held.
    version = 1
    rootTab.commands[0]?.refresh?.()
    await settle()
    root.render()
    restHeld.resolve(
      response({
        extra: { purpose: 'Auth.', requirements: [], history: [], commit: null },
        workspace: 'w',
        version: 0,
      }),
    )
    await settle()
    capability.render()
    await settle()
    capability.render()
    expect(fastCalls).toBeGreaterThan(1)
    expect(restCalls).toBeGreaterThan(2)
    const detail = viewProps(capability.tree, CapabilityView).capability as CapabilityDetail
    expect(detail.body).toBe('# B body')
    expect(detail.modified).toBe('2026-10-02T00:00:00')
    expect(detail.history?.some((entry) => entry.name === '2026-11-11-add-auth')).toBe(true)
    expect(
      fetchMock.mock.calls.some(
        ([, init]) => (init as { method?: string } | undefined)?.method === 'POST',
      ),
    ).toBe(false)
    root.destroy()
    capability.destroy()
  })

  it('reloads the change header when a deferred part arrives at a newer version', async () => {
    let version = 0
    const bodiesHeld = deferred<Response>()
    let bodiesCalls = 0
    let fastCalls = 0
    const fetchMock = vi.fn(async (url: string, _init?: { method?: string }) => {
      const target = String(url)
      if (target.includes('part=bodies')) {
        bodiesCalls += 1
        if (bodiesCalls === 1) return bodiesHeld.promise
        return response({
          bodies: {
            artifacts: { proposal: version === 0 ? '# A' : '# B', design: null, tasks: null },
            specs: [],
          },
          workspace: 'w',
          version,
        })
      }
      if (target.includes('part=deltas')) {
        return response({ deltas: [], workspace: 'w', version })
      }
      if (target.includes('part=tasks')) {
        return response({ taskFiles: [], workspace: 'w', version })
      }
      if (target.includes('part=commit')) {
        return response({ commit: null, workspace: 'w', version })
      }
      if (target.includes('part=progress')) {
        return response({
          progress: { status: 'in-progress', completedTasks: 0, totalTasks: 1 },
          workspace: 'w',
          version,
        })
      }
      if (target.includes('fast=1')) {
        fastCalls += 1
        return response({
          change: {
            name: 'add-auth',
            status: 'in-progress',
            completedTasks: 0,
            totalTasks: 1,
            artifacts: {
              proposal: version === 0 ? '# A' : '# B',
              design: null,
              tasks: null,
            },
            specs: [],
            modified: '2026-10-01T00:00:00',
            presence: { proposal: true, design: false, tasks: false, specs: 0 },
            initial: 'proposal',
            review: PASS_REVIEW,
          },
          pending: ['bodies', 'deltas', 'tasks', 'commit', 'progress'],
          parts: true,
          workspace: 'w',
          version,
        })
      }
      return response({
        changes: [],
        archived: [],
        counts: { active: 0, archived: 0, capabilities: 0 },
        pending: [],
        workspace: 'w',
        version,
      })
    })
    vi.stubGlobal('fetch', fetchMock)
    const rootTab = fakeTab(ROOT_ADDRESS)
    const root = mount(RootBody as never, rootBodyProps({ tab: rootTab.tab }) as never)
    root.render()
    await settle()
    root.render()
    const body = mount(ChangeBody as never, changeProps() as never)
    body.render()
    await settle()
    body.render()
    const proposal = (): unknown =>
      typed(ChangeView(viewProps(body.tree, ChangeView) as never), 'MarkdownText')[0]?.props.text
    expect(proposal()).toBe('# A')

    // Another session's Refresh discovers version 1 while the old bodies part is held.
    version = 1
    rootTab.commands[0]?.refresh?.()
    await settle()
    root.render()
    bodiesHeld.resolve(
      response({
        bodies: { artifacts: { proposal: '# A', design: null, tasks: null }, specs: [] },
        workspace: 'w',
        version: 0,
      }),
    )
    await settle()
    body.render()
    await settle()
    body.render()
    expect(fastCalls).toBeGreaterThan(1)
    expect(bodiesCalls).toBeGreaterThan(1)
    expect(proposal()).toBe('# B')
    expect(
      fetchMock.mock.calls.some(
        ([, init]) => (init as { method?: string } | undefined)?.method === 'POST',
      ),
    ).toBe(false)
    root.destroy()
    body.destroy()
  })

  it('clears the body as soon as the session loses access', () => {
    const state = { openState: 'open' as 'open' | 'loading' }
    const mounted = mount(
      OpenSpecTab as never,
      {
        useTabInfo: () => ({ tab: fakeTab(ROOT_ADDRESS).tab }),
        sessionId: 's1',
        t,
        handoff: { draft: () => {}, open: () => {} },
        useSession: (select: (snapshot: { openState: string }) => unknown) => select(state),
      } as never,
    )
    mounted.render()
    expect(nodes(mounted.tree).some((node) => node.type === RootBody)).toBe(true)
    state.openState = 'loading'
    mounted.render()
    expect(nodes(mounted.tree).some((node) => node.type === RootBody)).toBe(false)
    expect(textOf(mounted.tree)).toContain('Loading…')
    mounted.destroy()
  })

  it('shows a pending total as … and fills it without leaving Changes', async () => {
    const activeRow = row('add-auth', 'in-progress', 1, 2)
    const fetchMock = vi.fn(async (url: string) => {
      if (String(url).includes('totals=1')) {
        return response({
          counts: { active: 1, archived: 5, capabilities: 3 },
          pending: [],
          workspace: 'w',
          version: 0,
        })
      }
      return response({
        changes: [activeRow],
        archived: [],
        counts: { active: 1, archived: 0, capabilities: 0 },
        pending: ['archive', 'specs'],
        workspace: 'w',
        version: 0,
      })
    })
    vi.stubGlobal('fetch', fetchMock)
    const body = mount(RootBody as never, rootBodyProps() as never)
    body.render()
    await settle()
    body.render()
    const labels = (): unknown[] =>
      (
        segmented(RootView(viewProps(body.tree, RootView) as never)).props.options as Array<{
          label: string
        }>
      ).map((option) => option.label)
    expect(labels()).toEqual(['Changes 1', 'Specs …', 'Archive …'])
    await settle()
    body.render()
    expect(labels()).toEqual(['Changes 1', 'Specs 3', 'Archive 5'])
    expect(viewProps(body.tree, RootView).segment).toBe('changes')
    body.destroy()
  })

  it('starts a new list version’s totals from an empty set', async () => {
    let version = 0
    const fetchMock = vi.fn(async (url: string) => {
      const target = String(url)
      if (target.includes('totals=1')) {
        if (target.includes('segment=specs')) {
          return response({ counts: { capabilities: 2 }, pending: [], workspace: 'w', version })
        }
        return response({
          counts: { archived: version === 0 ? 2 : 3 },
          pending: [],
          workspace: 'w',
          version,
        })
      }
      return response({
        changes: [row('add-auth', 'in-progress', 1, 2)],
        archived: [],
        counts: { active: 1, archived: 0, capabilities: 0 },
        // Version 1's inventory is already confirmed empty; only Archive pends.
        pending: version === 0 ? ['archive', 'specs'] : ['archive'],
        workspace: 'w',
        version,
      })
    })
    vi.stubGlobal('fetch', fetchMock)
    const tab = fakeTab(ROOT_ADDRESS)
    const body = mount(RootBody as never, rootBodyProps({ tab: tab.tab }) as never)
    const labels = (): unknown[] =>
      (
        segmented(RootView(viewProps(body.tree, RootView) as never)).props.options as Array<{
          label: string
        }>
      ).map((option) => option.label)
    body.render()
    await settle()
    body.render()
    await settle()
    body.render()
    expect(labels()).toEqual(['Changes 1', 'Specs 2', 'Archive 2'])

    // A write advances the version; its empty inventory confirmed, and then the
    // Archive counter must not carry the previous version's Specs count back.
    version = 1
    tab.commands[0]?.refresh?.()
    await settle()
    body.render()
    expect(labels()).toEqual(['Changes 1', 'Specs 0', 'Archive …'])
    await settle()
    body.render()
    expect(labels()).toEqual(['Changes 1', 'Specs 0', 'Archive 3'])
    body.destroy()
  })

  it('renders a confirmed empty family as 0 rather than …', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        String(url).includes('totals=1')
          ? response({
              counts: { active: 0, archived: 0, capabilities: 0 },
              pending: [],
              workspace: 'w',
              version: 0,
            })
          : response({
              changes: [],
              archived: [],
              counts: { active: 0, archived: 0, capabilities: 0 },
              pending: ['archive', 'specs'],
              workspace: 'w',
              version: 0,
            }),
      ),
    )
    const body = mount(RootBody as never, rootBodyProps() as never)
    body.render()
    await settle()
    body.render()
    await settle()
    body.render()
    const labels = (
      segmented(RootView(viewProps(body.tree, RootView) as never)).props.options as Array<{
        label: string
      }>
    ).map((option) => option.label)
    expect(labels).toEqual(['Changes 0', 'Specs 0', 'Archive 0'])
    body.destroy()
  })

  it('previews the newest archived changes in the empty Changes view', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        String(url).includes('totals=1')
          ? response({
              counts: { active: 0, archived: 2, capabilities: 0 },
              pending: [],
              workspace: 'w',
              version: 0,
            })
          : response({
              changes: [],
              archived: [ARCHIVED_ROW, OLDER_ARCHIVED_ROW],
              counts: { active: 0, archived: 2, capabilities: 0 },
              pending: ['specs'],
              workspace: 'w',
              version: 0,
            }),
      ),
    )
    const body = mount(RootBody as never, rootBodyProps() as never)
    body.render()
    await settle()
    body.render()
    const text = textOf(RootView(viewProps(body.tree, RootView) as never))
    expect(text).toContain('Recently archived')
    expect(text).toContain(ARCHIVED_ROW.name)
    expect(text).toContain(OLDER_ARCHIVED_ROW.name)
    expect(viewProps(body.tree, RootView).segment).toBe('changes')
    body.destroy()
  })

  it('keeps the rows, filter and file time through a background failure, then Retry recovers', async () => {
    const failures = { active: false }
    const fetchMock = vi.fn(async (url: string) => {
      if (String(url).includes('/specs')) {
        if (failures.active) return response({ error: 'the inventory read failed' }, false)
        return response({ capabilities: CAPABILITY_ROWS, workspace: 'w', version: 0 })
      }
      return response({
        changes: [],
        archived: [],
        counts: { active: 0, archived: 0, capabilities: 2 },
        workspace: 'w',
        version: 0,
      })
    })
    vi.stubGlobal('fetch', fetchMock)
    const tab = fakeTab(ROOT_ADDRESS)
    const body = mount(
      RootBody as never,
      rootBodyProps({ tab: tab.tab, initialSegment: 'specs' }) as never,
    )
    body.render()
    await settle()
    body.render()
    const rootView = (): ReturnType<typeof RootView> =>
      RootView(viewProps(body.tree, RootView) as never)
    ;(viewProps(body.tree, RootView).onSpecQuery as (value: string) => void)('admin')
    body.render()
    expect(textOf(rootView())).toContain('admin-indicator')
    expect(textOf(rootView())).toContain('2026-10-27')

    failures.active = true
    tab.commands[0]?.refresh?.()
    await settle()
    body.render()
    // The rows, the filter and the file time stay; the cause and Retry appear.
    expect(textOf(rootView())).toContain('admin-indicator')
    expect(textOf(rootView())).toContain('2026-10-27')
    expect(textOf(rootView())).toContain('the inventory read failed')
    expect(buttonByText(rootView(), 'Retry')).toBeDefined()
    const filter = typed(rootView(), 'Input')[0]
    expect(filter?.props.value).toBe('admin')

    failures.active = false
    click(buttonByText(rootView(), 'Retry') as Found)
    await settle()
    body.render()
    expect(textOf(rootView())).not.toContain('the inventory read failed')
    expect(textOf(rootView())).toContain('admin-indicator')
    body.destroy()
  })

  it('cannot move the shown modification time with an older reply', async () => {
    const older = deferred<Response>()
    const newer = deferred<Response>()
    let calls = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(() => {
        calls += 1
        if (calls === 1) return Promise.resolve(response({ change: FULL }))
        return calls === 2 ? older.promise : newer.promise
      }),
    )
    const tab = fakeTab(changeAddress('add-auth'))
    const body = mount(ChangeBody as never, changeProps({ tab: tab.tab }) as never)
    body.render()
    await settle()
    body.render()
    expect(viewProps(body.tree, ChangeView).change).toMatchObject({ modified: FULL.modified })

    tab.commands[0]?.refresh?.()
    tab.commands[0]?.refresh?.()
    newer.resolve(response({ change: LATER }))
    await settle()
    body.render()
    expect((viewProps(body.tree, ChangeView).change as ChangeDetail).modified).toBe(LATER.modified)

    older.resolve(response({ change: FULL }))
    await settle()
    body.render()
    expect((viewProps(body.tree, ChangeView).change as ChangeDetail).modified).toBe(LATER.modified)
    body.destroy()
  })

  it('keeps the shown artifact through a failed background read and recovers on Retry', async () => {
    let failing = false
    const fetchMock = vi.fn(async () =>
      failing ? response({ error: 'the change read failed' }, false) : response({ change: FULL }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const tab = fakeTab(changeAddress('add-auth'))
    const body = mount(ChangeBody as never, changeProps({ tab: tab.tab }) as never)
    body.render()
    await settle()
    body.render()
    const shown = (): Record<string, unknown> => viewProps(body.tree, ChangeView)
    const bodyText = (): unknown =>
      typed(ChangeView(shown() as never), 'MarkdownText')[0]?.props.text
    expect((shown().change as ChangeDetail).name).toBe('add-auth')
    expect(bodyText()).toBe('# Why')

    // A failed background verification keeps the content, its scroll container
    // and the file time, and puts the cause and Retry beside them.
    failing = true
    tab.commands[0]?.refresh?.()
    await settle()
    body.render()
    expect(nodes(body.tree).some((node) => node.type === ChangeView)).toBe(true)
    expect((shown().change as ChangeDetail).modified).toBe(FULL.modified)
    expect(textOf(body.tree)).toContain('the change read failed')
    expect(buttonByText(body.tree, 'Retry')).toBeDefined()
    expect(
      nodes(ChangeView(shown() as never)).some(
        (node) => String(node.props.className ?? '') === 'dsh-openspec-scroll',
      ),
    ).toBe(true)

    // Retry clears the cause without unmounting the shown artifact.
    failing = false
    click(buttonByText(body.tree, 'Retry') as Found)
    await settle()
    body.render()
    expect(textOf(body.tree)).not.toContain('the change read failed')
    expect((shown().change as ChangeDetail).name).toBe('add-auth')
    body.destroy()
  })

  it('keeps a nonzero scroll position through a background failure and Retry', async () => {
    let failing = false
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        failing ? response({ error: 'the change read failed' }, false) : response({ change: FULL }),
      ),
    )
    const tab = fakeTab(changeAddress('add-auth'))
    const body = mount(ChangeBody as never, changeProps({ tab: tab.tab }) as never)
    const dom = scrollTree()
    body.render()
    await settle()
    body.render()
    dom.sync(body.tree)
    const scrolled = dom.scrollContainer()
    if (scrolled === undefined) throw new Error('scroll container missing')
    scrolled.scrollTop = 420

    // A failed background verification keeps the container and its offset.
    failing = true
    tab.commands[0]?.refresh?.()
    await settle()
    body.render()
    dom.sync(body.tree)
    expect(textOf(body.tree)).toContain('the change read failed')
    expect(dom.scrollContainer()).toBe(scrolled)
    expect(scrolled.scrollTop).toBe(420)

    // The successful Retry reuses that same container, not a new top one.
    failing = false
    click(buttonByText(body.tree, 'Retry') as Found)
    await settle()
    body.render()
    dom.sync(body.tree)
    expect(textOf(body.tree)).not.toContain('the change read failed')
    expect(dom.scrollContainer()).toBe(scrolled)
    expect(scrolled.scrollTop).toBe(420)
    body.destroy()
  })

  /** A first detail response that carries one artifact and advertises the parts. */
  function deferredChangeBody(overrides: Partial<ChangeDetail> = {}): unknown {
    return {
      change: {
        name: 'add-auth',
        status: 'in-progress',
        completedTasks: 4,
        totalTasks: 12,
        artifacts: { proposal: '# Why', design: null, tasks: null },
        specs: [],
        modified: '2026-11-05T14:03:00',
        presence: { proposal: true, design: true, tasks: true, specs: 1 },
        taskFilePaths: ['openspec/changes/add-auth/tasks.md'],
        initial: 'proposal',
        review: PASS_REVIEW,
        ...overrides,
      },
      pending: ['bodies', 'deltas', 'tasks', 'commit'],
      parts: true,
      workspace: 'w',
      version: 0,
    }
  }

  it('paints the requested artifact before its deferred peers settle', async () => {
    const bodies = deferred<Response>()
    const fetchMock = vi.fn((url: string) => {
      const target = String(url)
      if (target.includes('part=bodies')) return bodies.promise
      if (target.includes('part=commit')) return Promise.resolve(response({ commit: COMMIT }))
      return Promise.resolve(response(deferredChangeBody()))
    })
    vi.stubGlobal('fetch', fetchMock)
    const body = mount(ChangeBody as never, changeProps() as never)
    body.render()
    await settle()
    body.render()
    const view = (): Record<string, unknown> => viewProps(body.tree, ChangeView)
    expect(typed(ChangeView(view() as never), 'MarkdownText')[0]?.props.text).toBe('# Why')
    expect(view().refreshing).toBe(true)

    bodies.resolve(
      response({
        bodies: {
          artifacts: { proposal: '# Why revised', design: '# Design', tasks: null },
          specs: [],
        },
        workspace: 'w',
        version: 0,
      }),
    )
    await settle()
    body.render()
    expect(typed(ChangeView(view() as never), 'MarkdownText')[0]?.props.text).toBe('# Why revised')
    expect(view().refreshing).toBe(false)
    body.destroy()
  })

  it('never merges a deferred part read for another workspace into the painted card', async () => {
    const fastA = deferred<Response>()
    const fastB = deferred<Response>()
    const bodiesB = deferred<Response>()
    let fastCalls = 0
    let bodiesCalls = 0
    let commitCalls = 0
    const headerOf = (proposal: string, workspace: string, modified: string): unknown => ({
      change: {
        name: 'add-auth',
        status: 'in-progress',
        completedTasks: 1,
        totalTasks: 2,
        artifacts: { proposal, design: null, tasks: null },
        specs: [],
        modified,
        presence: { proposal: true, design: false, tasks: false, specs: 0 },
        initial: 'proposal',
        workspace,
        version: 0,
        review: PASS_REVIEW,
      },
      pending: ['bodies', 'commit'],
      parts: true,
      workspace,
      version: 0,
    })
    const fetchMock = vi.fn((url: string) => {
      const target = String(url)
      if (target.includes('part=bodies')) {
        bodiesCalls += 1
        if (bodiesCalls === 1) return bodiesB.promise
        return Promise.resolve(
          response({
            bodies: {
              artifacts: { proposal: '# B revised', design: null, tasks: null },
              specs: [],
            },
            workspace: 'B',
            version: 0,
          }),
        )
      }
      if (target.includes('part=commit')) {
        commitCalls += 1
        // The commit read belongs to the same root as the part it serves.
        return Promise.resolve(
          response({ commit: null, workspace: commitCalls === 1 ? 'A' : 'B', version: 0 }),
        )
      }
      fastCalls += 1
      if (fastCalls === 1) return fastA.promise
      if (fastCalls === 2) return fastB.promise
      return Promise.resolve(response(headerOf('# B proposal', 'B', '2026-10-02T00:00:00')))
    })
    vi.stubGlobal('fetch', fetchMock)
    const body = mount(ChangeBody as never, changeProps() as never)
    const view = (): Record<string, unknown> => viewProps(body.tree, ChangeView)
    body.render()
    await settle()
    body.render()
    fastA.resolve(response(headerOf('# A proposal', 'A', '2026-10-01T00:00:00')))
    await settle()
    body.render()
    expect(typed(ChangeView(view() as never), 'MarkdownText')[0]?.props.text).toBe('# A proposal')

    // The deferred bodies read belongs to another root: no B text may appear
    // under A's header, and the old card clears before the reload arrives.
    bodiesB.resolve(
      response({
        bodies: { artifacts: { proposal: '# B text', design: null, tasks: null }, specs: [] },
        workspace: 'B',
        version: 0,
      }),
    )
    await settle()
    body.render()
    expect(textOf(body.tree)).toContain('Loading…')
    expect(textOf(body.tree)).not.toContain('# A proposal')

    fastB.resolve(response(headerOf('# B proposal', 'B', '2026-10-02T00:00:00')))
    await settle()
    body.render()
    await settle()
    body.render()
    const painted = (): unknown => typed(ChangeView(view() as never), 'MarkdownText')[0]?.props.text
    expect(painted()).toBe('# B revised')
    expect(painted()).not.toBe('# B text')
    expect(painted()).not.toBe('# A proposal')
    body.destroy()
  })

  it('keeps the painted artifact when a deferred peer fails and recovers on Retry', async () => {
    let bodiesFail = true
    const fetchMock = vi.fn(async (url: string) => {
      const target = String(url)
      if (target.includes('part=bodies')) {
        return bodiesFail
          ? response({ error: 'the design artifact could not be read' }, false)
          : response({
              bodies: {
                artifacts: { proposal: '# Why revised', design: '# Design', tasks: null },
                specs: [],
              },
            })
      }
      if (target.includes('part=commit')) return response({ commit: null })
      return response(deferredChangeBody())
    })
    vi.stubGlobal('fetch', fetchMock)
    const body = mount(ChangeBody as never, changeProps() as never)
    const view = (): Record<string, unknown> => viewProps(body.tree, ChangeView)
    body.render()
    await settle()
    body.render()
    await settle()
    body.render()
    // The shown artifact stays; the failed peer states its cause beside it.
    expect(typed(ChangeView(view() as never), 'MarkdownText')[0]?.props.text).toBe('# Why')
    expect(textOf(body.tree)).toContain('the design artifact could not be read')
    expect(buttonByText(body.tree, 'Retry')).toBeDefined()

    bodiesFail = false
    click(buttonByText(body.tree, 'Retry') as Found)
    await settle()
    body.render()
    await settle()
    body.render()
    expect(textOf(body.tree)).not.toContain('the design artifact could not be read')
    expect(typed(ChangeView(view() as never), 'MarkdownText')[0]?.props.text).toBe('# Why revised')
    body.destroy()
  })

  it('reads task paths and structured deltas only when their artifact is selected', async () => {
    const urls: string[] = []
    const fetchMock = vi.fn(async (url: string) => {
      const target = String(url)
      urls.push(target)
      if (target.includes('part=bodies')) {
        return response({
          bodies: {
            artifacts: { proposal: '# Why', design: '# Design', tasks: '- [ ] one' },
            specs: [],
          },
        })
      }
      if (target.includes('part=commit')) return response({ commit: null })
      if (target.includes('part=tasks')) {
        return response({
          taskFiles: [
            {
              path: 'openspec/changes/add-auth/tasks.md',
              body: '- [ ] one',
              modified: '2026-11-05T15:00:00.000Z',
            },
          ],
        })
      }
      if (target.includes('part=deltas')) return response({ deltas: [AUTH_DELTA] })
      return response(deferredChangeBody())
    })
    vi.stubGlobal('fetch', fetchMock)
    const body = mount(ChangeBody as never, changeProps() as never)
    const view = (): Record<string, unknown> => viewProps(body.tree, ChangeView)
    body.render()
    await settle()
    body.render()
    // The proposal view requested only its own body and the commit fact.
    expect(urls.some((url) => url.includes('part=bodies'))).toBe(true)
    expect(urls.some((url) => url.includes('part=deltas'))).toBe(false)
    expect(urls.some((url) => url.includes('part=tasks'))).toBe(false)

    ;(view().onArtifact as (kind: string) => void)('tasks')
    body.render()
    await settle()
    body.render()
    expect(urls.some((url) => url.includes('part=tasks'))).toBe(true)
    // The schema-defined task file's time advances the shown modification fact.
    expect((view().change as ChangeDetail).modified).toBe('2026-11-05T15:00:00.000Z')

    ;(view().onArtifact as (kind: string) => void)('specs')
    body.render()
    await settle()
    body.render()
    expect(urls.some((url) => url.includes('part=deltas'))).toBe(true)
    body.destroy()
  })

  it('shows the loading line when the page load has no successful read yet', async () => {
    const pending = deferred<Response>()
    vi.stubGlobal(
      'fetch',
      vi.fn(() => pending.promise),
    )
    const body = mount(ChangeBody as never, changeProps() as never)
    body.render()
    expect(textOf(body.tree)).toContain('Loading…')
    expect(nodes(body.tree).some((node) => node.type === ChangeView)).toBe(false)

    pending.resolve(response({ change: FULL }))
    await settle()
    body.render()
    expect(textOf(body.tree)).not.toContain('Loading…')
    expect(viewProps(body.tree, ChangeView).change).toMatchObject({ completedTasks: 4 })
    body.destroy()
  })

  it('replaces the paint with the error state when the read fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => response({ change: FULL })),
    )
    await requestChange('s1', 'add-auth')
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => response({ error: MISSING_CLI_MESSAGE }, false)),
    )
    const body = mount(ChangeBody as never, changeProps() as never)
    body.render()
    await settle()
    body.render()
    expect(textOf(body.tree)).toContain(MISSING_CLI_MESSAGE)
    expect(nodes(body.tree).some((node) => node.type === ChangeView)).toBe(false)
    expect(buttonByText(body.tree, 'Retry')).toBeDefined()
    body.destroy()
  })

  it('sends the displayed version with the first reconcile and refreshes the affected row after a change', async () => {
    vi.useFakeTimers()
    try {
      const activeRow = row('add-auth', 'in-progress', 1, 2, EMPTY_PRESENCE, {
        deltaCapabilities: ['auth'],
      })
      let version = 0
      const fetchMock = vi.fn(async (url: string) => {
        const target = String(url)
        if (target.includes('row=')) {
          return response({ row: activeRow, workspace: 'w', version })
        }
        if (target.includes('fresh=1')) version += 1
        return response({
          changes: [activeRow],
          archived: [],
          counts: { active: 1, archived: 0, capabilities: 0 },
          workspace: 'w',
          version,
        })
      })
      vi.stubGlobal('fetch', fetchMock)
      const urlsOf = (match: (url: string) => boolean): string[] =>
        fetchMock.mock.calls.map(([url]) => String(url)).filter(match)
      const listUrls = (): string[] =>
        urlsOf((url) => url.includes(CHANGES_PATH) && !url.includes('row='))
      const rowUrls = (): string[] => urlsOf((url) => url.includes('row='))
      const body = mount(RootBody as never, rootBodyProps() as never)
      body.render()
      await settle()
      body.render()

      const observation = nodes(body.tree).find((node) => node.type === ChangeListObservation)
      if (observation === undefined) throw new Error('change-list observation missing')
      const mounted = mount(ChangeListObservation as never, observation.props as never)
      mounted.render()
      const versions: Record<string, string> = {}
      const useResource = (address: string): ResourceFacts => ({
        status: 'live',
        value: { version: versions[address] ?? 'v1' },
      })
      const watches = new Map<string, Mounted<never>>()
      const sync = (): void => {
        for (const element of nodes(mounted.tree).filter((node) => node.type === FileWatch)) {
          const address = element.props.address as string
          const props = { ...element.props, useResource }
          const existing = watches.get(address)
          if (existing === undefined) {
            const created = mount(FileWatch as never, props as never)
            created.render()
            watches.set(address, created)
          } else {
            existing.render(props as never)
          }
        }
      }
      sync()
      // The mount read is snapshot-allowed; the first observation reconcile is not.
      expect(listUrls()).toHaveLength(1)
      expect(listUrls()[0]).not.toContain('fresh=1')
      vi.advanceTimersByTime(300)
      await settle()
      body.render()
      expect(listUrls()).toHaveLength(2)
      expect(listUrls()[1]).toContain('fresh=1&version=0')

      // One later version bump refreshes the affected row with the shown version.
      const tasksAddress = fileAddress('s1', 'openspec/changes/add-auth/tasks.md')
      versions[tasksAddress] = 'v2'
      const current = nodes(body.tree).find((node) => node.type === ChangeListObservation)
      if (current === undefined) throw new Error('change-list observation missing')
      mounted.render(current.props as never)
      sync()
      vi.advanceTimersByTime(300)
      await settle()
      body.render()
      expect(rowUrls()).toHaveLength(1)
      expect(rowUrls()[0]).toContain('row=add-auth')
      expect(rowUrls()[0]).toContain('fresh=1&version=1')
      // The unnamed list was not re-read.
      expect(listUrls()).toHaveLength(2)
      for (const watch of watches.values()) watch.destroy()
      mounted.destroy()
      body.destroy()
    } finally {
      vi.useRealTimers()
    }
  })

  it('never paints a closed panel’s previous workspace after the root changed', async () => {
    const oldRow = row('old-active', 'in-progress', 1, 2, EMPTY_PRESENCE, { summary: 'Old root.' })
    const newRow = row('new-active', 'in-progress', 1, 2, EMPTY_PRESENCE, { summary: 'New root.' })
    let root = 'w1'
    const listBody = (rows: ChangeRow[], workspace: string): unknown => ({
      changes: rows,
      archived: [],
      counts: { active: rows.length, archived: 0, capabilities: 0 },
      workspace,
      version: 0,
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => response(listBody(root === 'w1' ? [oldRow] : [newRow], root))),
    )
    const text = (mounted: Mounted<never>): string =>
      textOf(RootView(viewProps(mounted.tree, RootView) as never))
    const first = mount(RootBody as never, rootBodyProps() as never)
    first.render()
    await settle()
    first.render()
    expect(text(first)).toContain('old-active')
    first.destroy()

    // The panel was closed while the session's root moved to another workspace.
    root = 'w2'
    const reopened = mount(RootBody as never, rootBodyProps() as never)
    reopened.render()
    // The first frame has no current-connection confirmation: no cached rows.
    expect(text(reopened)).toContain('Loading…')
    expect(text(reopened)).not.toContain('old-active')
    await settle()
    reopened.render()
    expect(text(reopened)).toContain('new-active')
    expect(text(reopened)).not.toContain('old-active')
    reopened.destroy()
  })

  it('rejects a late counter reply from a closed panel’s connection', async () => {
    const activeRow = row('visible-change', 'in-progress', 1, 2)
    const heldTotals = deferred<Response>()
    const reopenedChanges = deferred<Response>()
    let closed = false
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        const target = String(url)
        if (target.includes('totals=1')) return heldTotals.promise
        if (closed) return reopenedChanges.promise
        return Promise.resolve(
          response({
            changes: [activeRow],
            archived: [],
            counts: { active: 1, archived: 0, capabilities: 0 },
            pending: ['archive', 'specs'],
            workspace: 'w1',
            version: 0,
          }),
        )
      }),
    )
    const first = mount(RootBody as never, rootBodyProps() as never)
    first.render()
    await settle()
    first.render()
    expect(textOf(RootView(viewProps(first.tree, RootView) as never))).toContain('visible-change')
    first.destroy()

    // The counter replies arrive after the last view released the connection
    // and the session's root moved to another workspace.
    closed = true
    heldTotals.resolve(
      response({ counts: { archived: 0 }, pending: [], workspace: 'w1', version: 0 }),
    )
    await settle()
    expect(workspaceOf('s1')).toBeUndefined()

    const second = mount(RootBody as never, rootBodyProps() as never)
    const rootTree = (): unknown => RootView(viewProps(second.tree, RootView) as never)
    second.render()
    // A reply from the previous connection cannot re-establish the binding, so
    // the reopened panel's first frame has no cached rows for this connection.
    expect(textOf(rootTree())).toContain('Loading…')
    expect(textOf(rootTree())).not.toContain('visible-change')
    reopenedChanges.resolve(
      response({
        changes: [row('other-root', 'in-progress', 1, 2)],
        archived: [],
        counts: { active: 1, archived: 0, capabilities: 0 },
        pending: [],
        workspace: 'w2',
        version: 0,
      }),
    )
    await settle()
    second.render()
    expect(textOf(rootTree())).toContain('other-root')
    expect(textOf(rootTree())).not.toContain('visible-change')
    second.destroy()
  })

  it('keeps a failed Changes cause beside the snapshot another read confirms', async () => {
    const baseRow = row('base-change', 'in-progress', 1, 2, EMPTY_PRESENCE, {
      summary: 'Confirmed.',
    })
    let changesCalls = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const target = String(url)
        if (target.includes('session=s2') && target.includes('active=1')) {
          changesCalls += 1
          return response({ error: 'the change list read failed' }, false)
        }
        if (target.includes('session=s2') && target.includes('archive=1')) {
          return response({
            changes: [],
            archived: [ARCHIVED_ROW],
            counts: { active: 0, archived: 1, capabilities: 0 },
            pending: [],
            workspace: 'w1',
            version: 0,
          })
        }
        return response({
          changes: [baseRow],
          archived: [],
          counts: { active: 1, archived: 0, capabilities: 0 },
          pending: [],
          workspace: 'w1',
          version: 0,
        })
      }),
    )
    const first = mount(RootBody as never, rootBodyProps() as never)
    first.render()
    await settle()
    first.render()
    expect(textOf(RootView(viewProps(first.tree, RootView) as never))).toContain('base-change')
    first.destroy()

    const tab = fakeTab(ROOT_ADDRESS)
    const second = mount(
      RootBody as never,
      rootBodyProps({ sessionId: 's2', tab: tab.tab }) as never,
    )
    const secondTree = (): unknown => RootView(viewProps(second.tree, RootView) as never)
    second.render()
    await settle()
    second.render()
    // The first read failed with nothing to show: the full error card.
    expect(textOf(secondTree())).toContain('the change list read failed')
    expect(buttonByText(secondTree(), 'Retry')).toBeDefined()

    // Another read of the same workspace confirms the binding after that failure.
    chooseSegment(secondTree(), 'archive')
    second.render()
    await settle()
    second.render()
    chooseSegment(secondTree(), 'changes')
    second.render()
    // The snapshot paints with the failure's cause and Retry; the failed read
    // does not turn into an endless refreshing indicator and is not repeated.
    expect(textOf(secondTree())).toContain('base-change')
    expect(textOf(secondTree())).toContain('the change list read failed')
    expect(buttonByText(secondTree(), 'Retry')).toBeDefined()
    expect(viewProps(second.tree, RootView).refreshing).toBe(false)
    expect(changesCalls).toBe(1)
    second.destroy()
  })

  it('keeps the fresher confirmed Specs counter over an older inventory snapshot', async () => {
    const oneRow = CAPABILITY_ROWS.slice(0, 1)
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const target = String(url)
        if (target.includes(SPECS_PATH)) {
          return response({ capabilities: oneRow, workspace: 'w', version: 0 })
        }
        if (target.includes('session=s1')) {
          return response({
            changes: [],
            archived: [],
            counts: { active: 0, archived: 0, capabilities: 0 },
            pending: [],
            workspace: 'w',
            version: 0,
          })
        }
        return response({
          changes: [],
          archived: [],
          counts: { active: 0, archived: 0, capabilities: 2 },
          pending: [],
          workspace: 'w',
          version: 1,
        })
      }),
    )
    const first = mount(RootBody as never, rootBodyProps({ initialSegment: 'specs' }) as never)
    first.render()
    await settle()
    first.render()
    expect(textOf(RootView(viewProps(first.tree, RootView) as never))).toContain('admin-indicator')
    first.destroy()

    // A second session reads the same workspace at the newer version; the
    // page-memory inventory of version 0 must not hide its confirmed count.
    const second = mount(RootBody as never, rootBodyProps({ sessionId: 's2' }) as never)
    second.render()
    await settle()
    second.render()
    const labels = (
      segmented(RootView(viewProps(second.tree, RootView) as never)).props.options as Array<{
        label: string
      }>
    ).map((option) => option.label)
    expect(labels).toEqual(['Changes 0', 'Specs 2', 'Archive 0'])
    second.destroy()
  })

  it('clears the rows when a counter read reports the session is gone', async () => {
    const activeRow = row('visible-change', 'in-progress', 1, 2)
    const heldTotals = deferred<Response>()
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        const target = String(url)
        if (target.includes('totals=1')) return heldTotals.promise
        return Promise.resolve(
          response({
            changes: [activeRow],
            archived: [],
            counts: { active: 1, archived: 0, capabilities: 0 },
            pending: ['archive', 'specs'],
            workspace: 'w',
            version: 0,
          }),
        )
      }),
    )
    const body = mount(RootBody as never, rootBodyProps() as never)
    const rootTree = (): unknown => RootView(viewProps(body.tree, RootView) as never)
    body.render()
    await settle()
    body.render()
    expect(textOf(rootTree())).toContain('visible-change')

    // The session leaves the host registry; only the counter reads are refused.
    heldTotals.resolve(
      response({ error: 'The session is not live in this host.', code: 'session' }, false, 400),
    )
    await settle()
    body.render()
    await settle()
    body.render()
    expect(textOf(rootTree())).not.toContain('visible-change')
    expect(textOf(rootTree())).toContain('not live in this host')
    expect(buttonByText(rootTree(), 'Retry')).toBeDefined()
    body.destroy()
  })

  it('paints an available snapshot once another view confirms the second session', async () => {
    const baseRow = row('base-change', 'in-progress', 1, 2, EMPTY_PRESENCE, {
      summary: 'Confirmed.',
    })
    const delayed = deferred<Response>()
    const fetchMock = vi.fn((url: string) => {
      const target = String(url)
      if (target.includes('session=s3')) {
        return Promise.resolve(
          response({
            changes: [row('other-root', 'in-progress', 1, 2)],
            archived: [],
            counts: { active: 1, archived: 0, capabilities: 0 },
            workspace: 'w2',
            version: 0,
          }),
        )
      }
      if (target.includes('session=s2') && !target.includes('archive=1')) return delayed.promise
      const archived = target.includes('archive=1')
      return Promise.resolve(
        response({
          changes: archived ? [] : [baseRow],
          archived: [],
          counts: { active: archived ? 0 : 1, archived: 0, capabilities: 0 },
          pending: [],
          workspace: 'w1',
          version: 0,
        }),
      )
    })
    vi.stubGlobal('fetch', fetchMock)
    const first = mount(RootBody as never, rootBodyProps() as never)
    first.render()
    await settle()
    first.render()
    expect(textOf(RootView(viewProps(first.tree, RootView) as never))).toContain('base-change')

    // The second session of the same workspace: its Changes read is delayed.
    const tab = fakeTab(ROOT_ADDRESS)
    const second = mount(
      RootBody as never,
      rootBodyProps({ sessionId: 's2', tab: tab.tab }) as never,
    )
    const secondTree = (): unknown => RootView(viewProps(second.tree, RootView) as never)
    second.render()
    expect(textOf(secondTree())).toContain('Loading…')
    // Its Archive read confirms the workspace first.
    chooseSegment(secondTree(), 'archive')
    second.render()
    await settle()
    second.render()
    chooseSegment(secondTree(), 'changes')
    second.render()
    // The confirmed snapshot paints while its own verification is in flight.
    expect(textOf(secondTree())).toContain('base-change')
    expect(viewProps(second.tree, RootView).refreshing).toBe(true)

    // A third session on another root never paints this workspace's rows.
    const third = mount(
      RootBody as never,
      rootBodyProps({ sessionId: 's3', tab: fakeTab(ROOT_ADDRESS).tab }) as never,
    )
    third.render()
    expect(textOf(RootView(viewProps(third.tree, RootView) as never))).not.toContain('base-change')
    await settle()
    third.render()
    expect(textOf(RootView(viewProps(third.tree, RootView) as never))).toContain('other-root')

    // Tab actions stay session-local.
    tab.commands[0]?.refresh?.()
    await settle()
    expect(String(fetchMock.mock.calls.at(-1)?.[0])).toContain('session=s2')

    delayed.resolve(
      response({
        changes: [row('fresh-change', 'in-progress', 1, 2)],
        archived: [],
        counts: { active: 1, archived: 0, capabilities: 0 },
        workspace: 'w1',
        version: 0,
      }),
    )
    await settle()
    second.render()
    expect(textOf(secondTree())).toContain('fresh-change')
    expect(textOf(secondTree())).not.toContain('base-change')
    first.destroy()
    second.destroy()
    third.destroy()
  })

  it('retries every failed total, not only the last one', async () => {
    const failing = { archive: true, specs: true }
    const activeRow = row('add-auth', 'in-progress', 1, 2)
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const target = String(url)
        if (target.includes('totals=1')) {
          if (target.includes('segment=archive')) {
            return failing.archive
              ? response({ error: 'the archive counter failed' }, false)
              : response({ counts: { archived: 5 }, pending: [], workspace: 'w', version: 0 })
          }
          return failing.specs
            ? response({ error: 'the specs counter failed' }, false)
            : response({ counts: { capabilities: 3 }, pending: [], workspace: 'w', version: 0 })
        }
        return response({
          changes: [activeRow],
          archived: [],
          counts: { active: 1, archived: 0, capabilities: 0 },
          pending: ['archive', 'specs'],
          workspace: 'w',
          version: 0,
        })
      }),
    )
    const body = mount(RootBody as never, rootBodyProps() as never)
    const rootTree = (): unknown => RootView(viewProps(body.tree, RootView) as never)
    const labels = (): unknown[] =>
      (segmented(rootTree()).props.options as Array<{ label: string }>).map(
        (option) => option.label,
      )
    body.render()
    await settle()
    body.render()
    await settle()
    body.render()
    expect(labels()).toEqual(['Changes 1', 'Specs …', 'Archive …'])
    expect(textOf(rootTree())).toContain('the archive counter failed')
    expect(textOf(rootTree())).toContain('the specs counter failed')

    failing.archive = false
    failing.specs = false
    click(buttonByText(rootTree(), 'Retry') as Found)
    await settle()
    body.render()
    await settle()
    body.render()
    await settle()
    body.render()
    expect(labels()).toEqual(['Changes 1', 'Specs 3', 'Archive 5'])
    expect(textOf(rootTree())).not.toContain('counter failed')
    body.destroy()
  })

  it('keeps the loaded capability history when the second stage fails', async () => {
    const capability = {
      id: 'auth',
      requirementCount: 1,
      body: '# auth',
      modified: '2026-10-27T10:00:00',
      purpose: 'Authenticate requests.',
    }
    const extra = {
      purpose: 'Authenticate requests.',
      requirements: [SIGN_IN],
      history: [
        {
          name: '2026-10-27-add-admin-indicator',
          date: '2026-10-27',
          completedTasks: 5,
          totalTasks: 5,
          commit: null,
        },
      ],
      commit: null,
    }
    let restFails = false
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const target = String(url)
        if (target.includes('&rest=1')) {
          return restFails
            ? response({ error: 'the history read failed' }, false)
            : response({ extra, workspace: 'w', version: 0 })
        }
        return response({
          capability,
          pending: ['purpose', 'requirements', 'history', 'commit'],
          workspace: 'w',
          version: 0,
        })
      }),
    )
    const tab = fakeTab(capabilityAddress('auth'))
    const body = mount(
      CapabilityBody as never,
      { tab: tab.tab, id: 'auth', sessionId: 's1', t, open: () => {} } as never,
    )
    const view = (): Record<string, unknown> => viewProps(body.tree, CapabilityView)
    const viewText = (): string => textOf(CapabilityView(view() as never))
    body.render()
    await settle()
    body.render()
    const historyControl = nodes(CapabilityView(view() as never)).find(
      (node) => Array.isArray(node.props.options) && typeof node.props.onChange === 'function',
    )
    if (historyControl === undefined) throw new Error('capability tabs missing')
    ;(historyControl.props.onChange as (next: string) => void)('history')
    body.render()
    expect(viewText()).toContain('2026-10-27-add-admin-indicator')

    // Refresh paints the header, then the second stage fails: the history stays.
    restFails = true
    tab.commands[0]?.refresh?.()
    await settle()
    body.render()
    expect(viewText()).toContain('2026-10-27-add-admin-indicator')
    expect(viewText()).not.toContain('No archived change produced this capability.')
    expect(textOf(body.tree)).toContain('the history read failed')
    expect(buttonByText(body.tree, 'Retry')).toBeDefined()

    restFails = false
    click(buttonByText(body.tree, 'Retry') as Found)
    await settle()
    body.render()
    expect(textOf(body.tree)).not.toContain('the history read failed')
    expect(viewText()).toContain('2026-10-27-add-admin-indicator')
    body.destroy()
  })

  it('keeps the fresh selected artifact when retained parts describe an older version', async () => {
    let phase = 0
    const fast = (text: string, version: number): unknown => ({
      change: {
        ...(deferredChangeBody() as { change: Record<string, unknown> }).change,
        artifacts: { proposal: text, design: null, tasks: null },
        initial: 'proposal',
      },
      pending: ['bodies', 'deltas', 'tasks', 'commit'],
      parts: true,
      workspace: 'w',
      version,
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const target = String(url)
        if (target.includes('part=bodies')) {
          if (phase === 1) return response({ error: 'the bodies read failed' }, false)
          return response({
            bodies: {
              artifacts: { proposal: '# Why zero', design: null, tasks: null },
              specs: [],
            },
            workspace: 'w',
            version: 0,
          })
        }
        if (target.includes('part=commit')) return response({ commit: null })
        return response(fast(phase === 0 ? '# Why zero' : '# Why one', phase))
      }),
    )
    const tab = fakeTab(changeAddress('add-auth'))
    const body = mount(ChangeBody as never, changeProps({ tab: tab.tab }) as never)
    body.render()
    await settle()
    body.render()
    const proposal = (): unknown =>
      typed(ChangeView(viewProps(body.tree, ChangeView) as never), 'MarkdownText')[0]?.props.text
    expect(proposal()).toBe('# Why zero')

    phase = 1
    tab.commands[0]?.refresh?.()
    await settle()
    body.render()
    await settle()
    body.render()
    // The version-0 bodies never replace the version-1 fast artifact.
    expect(proposal()).toBe('# Why one')
    expect(textOf(body.tree)).toContain('the bodies read failed')
    body.destroy()
  })

  it('keeps the fresh selected artifact when the workspace moved', async () => {
    let phase = 0
    const fast = (text: string, workspace: string): unknown => ({
      change: {
        ...(deferredChangeBody() as { change: Record<string, unknown> }).change,
        artifacts: { proposal: text, design: null, tasks: null },
        initial: 'proposal',
      },
      pending: ['bodies', 'deltas', 'tasks', 'commit'],
      parts: true,
      workspace,
      version: 0,
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const target = String(url)
        if (target.includes('part=bodies')) {
          if (phase === 1) return response({ error: 'the bodies read failed' }, false)
          return response({
            bodies: {
              artifacts: { proposal: '# Why zero', design: null, tasks: null },
              specs: [],
            },
            workspace: 'w1',
            version: 0,
          })
        }
        if (target.includes('part=commit')) return response({ commit: null })
        return response(fast(phase === 0 ? '# Why zero' : '# Why two', phase === 0 ? 'w1' : 'w2'))
      }),
    )
    const tab = fakeTab(changeAddress('add-auth'))
    const body = mount(ChangeBody as never, changeProps({ tab: tab.tab }) as never)
    body.render()
    await settle()
    body.render()
    const proposal = (): unknown =>
      typed(ChangeView(viewProps(body.tree, ChangeView) as never), 'MarkdownText')[0]?.props.text
    expect(proposal()).toBe('# Why zero')

    // Same version, another workspace: only the binding can reject the parts.
    phase = 1
    tab.commands[0]?.refresh?.()
    await settle()
    body.render()
    await settle()
    body.render()
    expect(proposal()).toBe('# Why two')
    body.destroy()
  })

  it('asks for the selected artifact so a refresh survives a failed bodies read', async () => {
    let phase = 0
    const fastBody = (design: string | null, version: number): unknown => ({
      change: {
        ...(deferredChangeBody() as { change: Record<string, unknown> }).change,
        artifacts: { proposal: '# Why', design, tasks: null },
        initial: design === null ? 'proposal' : 'design',
      },
      pending: ['bodies', 'deltas', 'tasks', 'commit'],
      parts: true,
      workspace: 'w',
      version,
    })
    const fetchMock = vi.fn(async (url: string) => {
      const target = String(url)
      if (target.includes('part=bodies')) {
        if (phase === 1) return response({ error: 'the bodies read failed' }, false)
        return response({
          bodies: {
            artifacts: { proposal: '# Why', design: '# Design loaded', tasks: null },
            specs: [],
          },
          workspace: 'w',
          version: 0,
        })
      }
      if (target.includes('part=commit')) return response({ commit: null })
      return response(phase === 0 ? fastBody(null, 0) : fastBody('# Design one', 1))
    })
    vi.stubGlobal('fetch', fetchMock)
    const tab = fakeTab(changeAddress('add-auth'))
    const body = mount(ChangeBody as never, changeProps({ tab: tab.tab }) as never)
    body.render()
    await settle()
    body.render()
    const view = (): unknown => ChangeView(viewProps(body.tree, ChangeView) as never)
    const shownBody = (): unknown => typed(view(), 'MarkdownText')[0]?.props.text
    // The user selects the loaded Design artifact.
    ;(viewProps(body.tree, ChangeView).onArtifact as (kind: string) => void)('design')
    body.render()
    expect(shownBody()).toBe('# Design loaded')

    phase = 1
    tab.commands[0]?.refresh?.()
    await settle()
    body.render()
    await settle()
    body.render()
    // The fast request asks for the selected artifact, so its fresh body paints
    // even though the deferred bodies read failed.
    const fastUrls = fetchMock.mock.calls
      .map(([url]) => String(url))
      .filter((url) => url.includes('fast=1'))
    expect(fastUrls).toHaveLength(2)
    expect(fastUrls[1]).toContain('artifact=design')
    expect(shownBody()).toBe('# Design one')
    expect(textOf(body.tree)).toContain('the bodies read failed')
    expect(buttonByText(body.tree, 'Retry')).toBeDefined()
    body.destroy()
  })

  it('never paints a stale read error over a newer success', async () => {
    const stale = deferred<Response>()
    const newer = deferred<Response>()
    let calls = 0
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        const target = String(url)
        if (target.includes('part=bodies')) {
          return Promise.resolve(
            response({
              bodies: {
                artifacts: { proposal: '# Why loaded', design: null, tasks: null },
                specs: [],
              },
            }),
          )
        }
        if (target.includes('part=commit')) return Promise.resolve(response({ commit: null }))
        calls += 1
        if (calls === 1) {
          return Promise.resolve(
            response({
              change: { ...FULL, artifacts: { ...FULL.artifacts, proposal: '# Why loaded' } },
            }),
          )
        }
        return calls === 2 ? stale.promise : newer.promise
      }),
    )
    const tab = fakeTab(changeAddress('add-auth'))
    const body = mount(ChangeBody as never, changeProps({ tab: tab.tab }) as never)
    body.render()
    await settle()
    body.render()
    tab.commands[0]?.refresh?.()
    tab.commands[0]?.refresh?.()
    newer.resolve(
      response({ change: { ...FULL, artifacts: { ...FULL.artifacts, proposal: '# Why newest' } } }),
    )
    await settle()
    body.render()
    stale.resolve(response({ error: 'the older read failed' }, false))
    await settle()
    body.render()
    expect(textOf(body.tree)).not.toContain('the older read failed')
    expect(textOf(ChangeView(viewProps(body.tree, ChangeView) as never))).toContain('add-auth')
    body.destroy()
  })

  it('never turns an unconfirmed Specs counter into a zero', async () => {
    const specsTotal = deferred<Response>()
    let specsAttempts = 0
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        const target = String(url)
        if (target.includes('totals=1') && target.includes('segment=archive')) {
          return Promise.resolve(
            response({ counts: { archived: 2 }, pending: [], workspace: 'w', version: 0 }),
          )
        }
        if (target.includes('totals=1')) {
          specsAttempts += 1
          if (specsAttempts === 1) return specsTotal.promise
          return Promise.resolve(
            response({ counts: { capabilities: 1 }, pending: [], workspace: 'w', version: 0 }),
          )
        }
        if (target.includes('preview=1')) {
          return Promise.resolve(
            response({
              changes: [],
              archived: [ARCHIVED_ROW],
              counts: { archived: 2 },
              pending: [],
              workspace: 'w',
              version: 0,
            }),
          )
        }
        return Promise.resolve(
          response({
            changes: [],
            archived: [],
            counts: { active: 0, archived: 0, capabilities: 0 },
            pending: ['archive', 'specs'],
            workspace: 'w',
            version: 0,
          }),
        )
      }),
    )
    const body = mount(RootBody as never, rootBodyProps() as never)
    const rootTree = (): unknown => RootView(viewProps(body.tree, RootView) as never)
    const labels = (): unknown[] =>
      (segmented(rootTree()).props.options as Array<{ label: string }>).map(
        (option) => option.label,
      )
    body.render()
    await settle()
    body.render()
    await settle()
    body.render()
    // The preview confirms the archive count only; Specs stays unknown.
    expect(labels()).toEqual(['Changes 0', 'Specs …', 'Archive 2'])

    specsTotal.resolve(response({ error: 'the specs read failed' }, false))
    await settle()
    body.render()
    await settle()
    body.render()
    expect(labels()).toEqual(['Changes 0', 'Specs …', 'Archive 2'])
    expect(textOf(rootTree())).toContain('the specs read failed')

    click(buttonByText(rootTree(), 'Retry') as Found)
    await settle()
    body.render()
    await settle()
    body.render()
    expect(labels()).toEqual(['Changes 0', 'Specs 1', 'Archive 2'])
    body.destroy()
  })

  it('uses the newest confirmed archive count in both directions', async () => {
    let listVersion = 0
    let listArchived = 1
    let archiveVersion = 0
    let archiveCount = 1
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const target = String(url)
        if (target.includes('archive=1')) {
          return response({
            changes: [],
            archived: [],
            counts: { active: 0, archived: archiveCount, capabilities: 0 },
            pending: [],
            workspace: 'w',
            version: archiveVersion,
          })
        }
        return response({
          changes: [],
          archived: [],
          counts: { active: 0, archived: listArchived, capabilities: 0 },
          pending: [],
          workspace: 'w',
          version: listVersion,
        })
      }),
    )
    const tab = fakeTab(ROOT_ADDRESS)
    const body = mount(RootBody as never, rootBodyProps({ tab: tab.tab }) as never)
    const rootTree = (): unknown => RootView(viewProps(body.tree, RootView) as never)
    const labels = (): unknown[] =>
      (segmented(rootTree()).props.options as Array<{ label: string }>).map(
        (option) => option.label,
      )
    body.render()
    await settle()
    body.render()
    chooseSegment(rootTree(), 'archive')
    body.render()
    await settle()
    body.render()
    expect(labels()).toContain('Archive 1')

    // A fresher Changes read carries the newer archive count.
    chooseSegment(rootTree(), 'changes')
    body.render()
    listVersion = 1
    listArchived = 2
    tab.commands[0]?.refresh?.()
    await settle()
    body.render()
    expect(labels()).toContain('Archive 2')

    // A fresher Archive read takes over again.
    chooseSegment(rootTree(), 'archive')
    body.render()
    archiveVersion = 2
    archiveCount = 3
    tab.commands[0]?.refresh?.()
    await settle()
    body.render()
    expect(labels()).toContain('Archive 3')
    body.destroy()
  })

  it('opens the Tasks tab for a schema-defined task file the walk cannot see', async () => {
    const urls: string[] = []
    const schemaChange = {
      change: {
        name: 'schema-change',
        status: 'in-progress',
        completedTasks: 0,
        totalTasks: 1,
        artifacts: { proposal: '# Why\n\nSchema.', design: null, tasks: null },
        specs: [],
        modified: null,
        presence: { proposal: true, design: false, tasks: false, specs: 0 },
        taskFilePaths: [],
        initial: 'proposal',
        review: PASS_REVIEW,
      },
      pending: ['bodies', 'deltas', 'tasks', 'commit'],
      parts: true,
      workspace: 'w',
      version: 0,
    }
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const target = String(url)
        urls.push(target)
        if (target.includes('part=tasks')) {
          return response({
            taskFiles: [
              {
                path: 'openspec/changes/schema-change/plan.md',
                body: '- [ ] schema task',
                modified: '2026-11-05T15:00:00.000Z',
              },
            ],
          })
        }
        if (target.includes('part=bodies')) {
          return response({
            bodies: {
              artifacts: { proposal: '# Why\n\nSchema.', design: null, tasks: null },
              specs: [],
            },
          })
        }
        if (target.includes('part=commit')) return response({ commit: null })
        return response(schemaChange)
      }),
    )
    const body = mount(
      ChangeBody as never,
      changeProps({
        name: 'schema-change',
        tab: fakeTab(changeAddress('schema-change')).tab,
      }) as never,
    )
    body.render()
    await settle()
    body.render()
    expect(urls.some((url) => url.includes('part=tasks'))).toBe(false)
    const view = (): Record<string, unknown> => viewProps(body.tree, ChangeView)
    const control = nodes(ChangeView(view() as never)).find(
      (node) => Array.isArray(node.props.options) && typeof node.props.onChange === 'function',
    )
    if (control === undefined) throw new Error('artifact control missing')
    const tasks = (
      control.props.options as Array<{ value: string; disabled?: boolean; label: string }>
    ).find((option) => option.value === 'tasks')
    expect(tasks?.disabled).not.toBe(true)
    ;(control.props.onChange as (next: string) => void)('tasks')
    body.render()
    await settle()
    body.render()
    expect(urls.some((url) => url.includes('part=tasks'))).toBe(true)
    expect(textOf(ChangeView(viewProps(body.tree, ChangeView) as never))).toContain('schema task')
    body.destroy()
  })

  it('accepts a valid reply at the workspace version this page already recorded', async () => {
    invalidateWorkspaceReads('w', 1)
    const fetchMock = vi.fn(async (_url: string, _init?: { method?: string }) =>
      response({
        changes: [],
        archived: [],
        counts: { active: 0, archived: 0, capabilities: 0 },
        pending: [],
        workspace: 'w',
        version: 1,
      }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const body = mount(RootBody as never, rootBodyProps() as never)
    body.render()
    await settle()
    body.render()
    expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('active=1'))).toHaveLength(1)
    expect(textOf(RootView(viewProps(body.tree, RootView) as never))).not.toContain(
      'older workspace version',
    )
    body.destroy()
  })

  it('stops a stale-reply retry when the Host version does not advance', async () => {
    invalidateWorkspaceReads('w', 2)
    const fetchMock = vi.fn(async () =>
      response({
        changes: [],
        archived: [],
        counts: { active: 0, archived: 0, capabilities: 0 },
        pending: [],
        workspace: 'w',
        version: 1,
      }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const body = mount(RootBody as never, rootBodyProps() as never)
    body.render()
    await settle()
    body.render()
    expect(fetchMock.mock.calls.length).toBeLessThanOrEqual(3)
    const rootTree = RootView(viewProps(body.tree, RootView) as never)
    expect(textOf(rootTree)).toContain('older workspace version')
    expect(buttonByText(rootTree, 'Retry')).toBeDefined()
    body.destroy()
  })

  it('fills counters and the empty preview after a forced refresh sees an external archive and spec sync', async () => {
    let archived = false
    const fetchMock = vi.fn(async (url: string, _init?: { method?: string }) => {
      const target = String(url)
      if (target.includes('totals=1')) {
        return response({
          counts: target.includes('segment=specs')
            ? { capabilities: archived ? 1 : 0 }
            : { archived: 1 },
          pending: [],
          workspace: 'w',
          version: archived ? 1 : 0,
        })
      }
      if (target.includes('preview=1')) {
        return response({
          changes: [],
          archived: archived ? [ARCHIVED_ROW] : [],
          counts: { active: 0, archived: archived ? 1 : 0, capabilities: 0 },
          pending: [],
          workspace: 'w',
          version: archived ? 1 : 0,
        })
      }
      return response({
        changes: archived
          ? []
          : [row('add-auth', 'in-progress', 1, 2, EMPTY_PRESENCE, { summary: 'Active.' })],
        archived: [],
        counts: { active: archived ? 0 : 1, archived: 0, capabilities: 0 },
        pending: archived ? ['archive', 'specs'] : [],
        workspace: 'w',
        version: archived ? 1 : 0,
      })
    })
    vi.stubGlobal('fetch', fetchMock)
    const tab = fakeTab(ROOT_ADDRESS)
    const body = mount(RootBody as never, rootBodyProps({ tab: tab.tab }) as never)
    const rootTree = (): unknown => RootView(viewProps(body.tree, RootView) as never)
    const labels = (): unknown[] =>
      (segmented(rootTree()).props.options as Array<{ label: string }>).map(
        (option) => option.label,
      )
    body.render()
    await settle()
    body.render()
    await settle()
    body.render()
    expect(labels()).toEqual(['Changes 1', 'Specs 0', 'Archive 0'])

    // The change is archived externally; no file observation reports it.
    archived = true
    tab.commands[0]?.refresh?.()
    await settle()
    body.render()
    await settle()
    body.render()
    await settle()
    body.render()
    expect(labels()).toEqual(['Changes 0', 'Specs 1', 'Archive 1'])
    expect(textOf(rootTree())).toContain(ARCHIVED_ROW.name)
    const urls = fetchMock.mock.calls.map(([url]) => String(url))
    expect(urls.some((url) => url.includes('preview=1'))).toBe(true)
    expect(urls.filter((url) => url.includes('totals=1'))).toHaveLength(2)
    expect(
      fetchMock.mock.calls.some(
        ([, init]) => (init as { method?: string } | undefined)?.method === 'POST',
      ),
    ).toBe(false)
    body.destroy()
  })

  it('adopts the row check version so a delayed totals reply resolves the Archive counter', async () => {
    const activeRow = row('add-auth', 'in-progress', 1, 2, EMPTY_PRESENCE, { summary: 'Active.' })
    const completedRow = { ...activeRow, completedTasks: 2, status: 'complete', phase: 'complete' }
    const delayedTotals = deferred<Response>()
    let archiveTotalsCalls = 0
    const fetchMock = vi.fn((url: string) => {
      const target = String(url)
      if (target.includes('row=add-auth')) {
        return Promise.resolve(response({ row: completedRow, workspace: 'w', version: 1 }))
      }
      if (target.includes('totals=1') && target.includes('segment=archive')) {
        archiveTotalsCalls += 1
        if (archiveTotalsCalls === 1) return delayedTotals.promise
        return Promise.resolve(
          response({ counts: { archived: 3 }, pending: [], workspace: 'w', version: 1 }),
        )
      }
      if (target.includes('totals=1') && target.includes('segment=specs')) {
        return Promise.resolve(
          response({ counts: { capabilities: 0 }, pending: [], workspace: 'w', version: 1 }),
        )
      }
      return Promise.resolve(
        response({
          changes: [activeRow],
          archived: [],
          counts: { active: 1, archived: 0, capabilities: 0 },
          pending: ['archive'],
          workspace: 'w',
          version: 0,
        }),
      )
    })
    vi.stubGlobal('fetch', fetchMock)
    const body = mount(RootBody as never, rootBodyProps() as never)
    const rootTree = (): unknown => RootView(viewProps(body.tree, RootView) as never)
    const labels = (): unknown[] =>
      (segmented(rootTree()).props.options as Array<{ label: string }>).map(
        (option) => option.label,
      )
    body.render()
    await settle()
    body.render()
    expect(labels()).toEqual(['Changes 1', 'Specs 0', 'Archive …'])

    // One forced row refresh advances the shared list version while its totals reply is held.
    const observation = nodes(body.tree).find((node) => node.type === ChangeListObservation)
    if (observation === undefined) throw new Error('change-list observation missing')
    ;(observation.props.refreshRow as (name: string) => void)('add-auth')
    await settle()
    body.render()
    expect(textOf(rootTree())).toContain('100%')
    // The delayed v1 totals reply still resolves the counter once the version is adopted.
    delayedTotals.resolve(
      response({ counts: { archived: 3 }, pending: [], workspace: 'w', version: 1 }),
    )
    await settle()
    body.render()
    await settle()
    body.render()
    expect(labels()).toEqual(['Changes 1', 'Specs 0', 'Archive 3'])
    body.destroy()
  })

  it('keeps a present Design available and loads it independently of the held bodies read', async () => {
    const bodies = deferred<Response>()
    const design = deferred<Response>()
    const header = (requested: string): unknown => ({
      change: {
        name: 'add-auth',
        status: 'in-progress',
        completedTasks: 1,
        totalTasks: 2,
        artifacts: {
          proposal: requested === 'design' ? null : '# Why',
          design: requested === 'design' ? '# Design loaded' : null,
          tasks: null,
        },
        specs: [],
        modified: '2026-11-05T14:03:00',
        presence: { proposal: true, design: true, tasks: true, specs: 1 },
        initial: requested === 'design' ? 'design' : 'proposal',
        review: PASS_REVIEW,
      },
      pending: ['bodies', 'deltas', 'tasks', 'commit'],
      parts: true,
      workspace: 'w',
      version: 0,
    })
    const fetchMock = vi.fn((url: string) => {
      const target = String(url)
      if (target.includes('part=bodies')) return bodies.promise
      if (target.includes('part=commit')) return Promise.resolve(response({ commit: null }))
      if (target.includes('fast=1') && target.includes('artifact=design')) return design.promise
      return Promise.resolve(response(header('auto')))
    })
    vi.stubGlobal('fetch', fetchMock)
    const tab = fakeTab(changeAddress('add-auth'))
    const body = mount(ChangeBody as never, changeProps({ tab: tab.tab }) as never)
    const view = (): unknown => ChangeView(viewProps(body.tree, ChangeView) as never)
    body.render()
    await settle()
    body.render()
    const options = (): Array<{ value: string; label: string; disabled?: boolean }> =>
      tabControl(view()).props.options as Array<{
        value: string
        label: string
        disabled?: boolean
      }>
    const designOption = options().find((option) => option.value === 'design')
    expect(designOption?.disabled).toBe(false)
    expect(options().find((option) => option.value === 'specs')?.label).toBe('Specs (1)')
    expect(typed(view(), 'MarkdownText')[0]?.props.text).toBe('# Why')

    // Selecting Design starts its own fast artifact request while bodies is held.
    ;(tabControl(view()).props.onChange as (next: string) => void)('design')
    body.render()
    await settle()
    body.render()
    expect(
      fetchMock.mock.calls.some(([url]) => {
        const target = String(url)
        return target.includes('fast=1') && target.includes('artifact=design')
      }),
    ).toBe(true)
    expect(textOf(view())).toContain('Loading…')

    design.resolve(response(header('design')))
    await settle()
    body.render()
    expect(typed(view(), 'MarkdownText')[0]?.props.text).toBe('# Design loaded')

    // A failed bodies peer keeps Design usable and offers Retry.
    bodies.resolve(response({ error: 'the bodies read failed' }, false))
    await settle()
    body.render()
    expect(typed(view(), 'MarkdownText')[0]?.props.text).toBe('# Design loaded')
    expect(textOf(body.tree)).toContain('the bodies read failed')
    expect(options().find((option) => option.value === 'design')?.disabled).toBe(false)
    click(buttonByText(body.tree, 'Retry') as Found)
    await settle()
    expect(
      fetchMock.mock.calls.some(([url]) => {
        const target = String(url)
        return target.includes('fresh=1') && target.includes('artifact=design')
      }),
    ).toBe(true)
    body.destroy()
  })

  it('clears a sibling session’s open change after an external archive invalidation', async () => {
    let archived = false
    const fetchMock = vi.fn(async (url: string, _init?: { method?: string }) => {
      const target = String(url)
      if (archived && target.includes('session=s2')) {
        return response(
          { error: 'The change "add-auth" is not reported for this workspace.' },
          false,
          400,
        )
      }
      return response({ change: COMPLETE, workspace: 'w', version: archived ? 1 : 0 })
    })
    vi.stubGlobal('fetch', fetchMock)
    const firstTab = fakeTab(changeAddress('add-auth'))
    const first = mount(
      ChangeBody as never,
      changeProps({ sessionId: 's1', tab: firstTab.tab }) as never,
    )
    const secondTab = fakeTab(changeAddress('add-auth'))
    const second = mount(
      ChangeBody as never,
      changeProps({ sessionId: 's2', tab: secondTab.tab }) as never,
    )
    first.render()
    second.render()
    await settle()
    first.render()
    second.render()
    expect(nodes(second.tree).some((node) => node.type === ChangeView)).toBe(true)
    expect(
      buttonByText(ChangeView(viewProps(second.tree, ChangeView) as never), 'Archive'),
    ).toBeDefined()

    // The change is archived outside the panel; the first session's Refresh sees the new version.
    archived = true
    firstTab.commands[0]?.refresh?.()
    await settle()
    first.render()
    second.render()
    await settle()
    second.render()
    expect(nodes(second.tree).some((node) => node.type === ChangeView)).toBe(false)
    expect(textOf(second.tree)).toContain('not reported for this workspace')
    expect(typed(second.tree, 'Button').some((node) => node.props.children === 'Archive')).toBe(
      false,
    )
    expect(buttonByText(second.tree, 'Retry')).toBeDefined()
    expect(
      fetchMock.mock.calls.some(
        ([, init]) => (init as { method?: string } | undefined)?.method === 'POST',
      ),
    ).toBe(false)
    first.destroy()
    second.destroy()
  })

  it('repaints a still-active open change after an external workspace invalidation', async () => {
    let archivedElsewhere = false
    const fetchMock = vi.fn(async (url: string, _init?: { method?: string }) => {
      const target = String(url)
      if (target.includes('session=s1')) {
        return response({
          change: { ...COMPLETE, name: 'other', version: archivedElsewhere ? 1 : 0 },
          workspace: 'w',
          version: archivedElsewhere ? 1 : 0,
        })
      }
      return response({
        change: archivedElsewhere
          ? { ...FULL, artifacts: { ...FULL.artifacts, proposal: '# Why repainted' }, version: 1 }
          : FULL,
        workspace: 'w',
        version: archivedElsewhere ? 1 : 0,
      })
    })
    vi.stubGlobal('fetch', fetchMock)
    // The first session writes another change in the same workspace.
    const writerTab = fakeTab(changeAddress('other'))
    const writer = mount(
      ChangeBody as never,
      changeProps({ sessionId: 's1', name: 'other', tab: writerTab.tab }) as never,
    )
    const readerTab = fakeTab(changeAddress('add-auth'))
    const reader = mount(
      ChangeBody as never,
      changeProps({ sessionId: 's2', name: 'add-auth', tab: readerTab.tab }) as never,
    )
    writer.render()
    reader.render()
    await settle()
    writer.render()
    reader.render()
    expect(
      typed(ChangeView(viewProps(reader.tree, ChangeView) as never), 'MarkdownText')[0]?.props.text,
    ).toBe('# Why')

    // Another change is archived outside the panel; the writer session's Refresh sees the new version.
    const readerReads = (): number =>
      fetchMock.mock.calls.filter(([url]) => String(url).includes('session=s2')).length
    const before = readerReads()
    archivedElsewhere = true
    writerTab.commands[0]?.refresh?.()
    await settle()
    writer.render()
    reader.render()
    await settle()
    reader.render()
    expect(
      typed(ChangeView(viewProps(reader.tree, ChangeView) as never), 'MarkdownText')[0]?.props.text,
    ).toBe('# Why repainted')
    expect(readerReads()).toBeGreaterThan(before)
    expect(
      fetchMock.mock.calls.some(
        ([, init]) => (init as { method?: string } | undefined)?.method === 'POST',
      ),
    ).toBe(false)
    writer.destroy()
    reader.destroy()
  })

  it('sends a new observation token for a second save during a held row verification', async () => {
    vi.useFakeTimers()
    try {
      const activeRow = row('add-auth', 'in-progress', 1, 2, EMPTY_PRESENCE, {
        deltaCapabilities: ['auth'],
      })
      const doneRow = { ...activeRow, completedTasks: 2, status: 'complete', phase: 'complete' }
      const held = deferred<Response>()
      let rowCalls = 0
      let version = 0
      const fetchMock = vi.fn((url: string) => {
        const target = String(url)
        if (target.includes('row=add-auth')) {
          rowCalls += 1
          if (rowCalls === 1) return held.promise
          return Promise.resolve(response({ row: doneRow, workspace: 'w', version: 3 }))
        }
        if (target.includes('fresh=1')) version += 1
        return Promise.resolve(
          response({
            changes: [activeRow],
            archived: [],
            counts: { active: 1, archived: 0, capabilities: 0 },
            pending: [],
            workspace: 'w',
            version,
          }),
        )
      })
      vi.stubGlobal('fetch', fetchMock)
      const body = mount(RootBody as never, rootBodyProps() as never)
      body.render()
      await settle()
      body.render()
      const observation = nodes(body.tree).find((node) => node.type === ChangeListObservation)
      if (observation === undefined) throw new Error('change-list observation missing')
      const mounted = mount(ChangeListObservation as never, observation.props as never)
      mounted.render()
      const versions: Record<string, string> = {}
      const useResource = (address: string): ResourceFacts => ({
        status: 'live',
        value: { version: versions[address] ?? 'v1' },
      })
      const watches = new Map<string, Mounted<never>>()
      const sync = (): void => {
        for (const element of nodes(mounted.tree).filter((node) => node.type === FileWatch)) {
          const address = element.props.address as string
          const props = { ...element.props, useResource }
          const existing = watches.get(address)
          if (existing === undefined) {
            const created = mount(FileWatch as never, props as never)
            created.render()
            watches.set(address, created)
          } else {
            existing.render(props as never)
          }
        }
      }
      sync()
      vi.advanceTimersByTime(300)
      await settle()
      body.render()
      const tasksAddress = fileAddress('s1', 'openspec/changes/add-auth/tasks.md')
      versions[tasksAddress] = 'v2'
      const first = nodes(body.tree).find((node) => node.type === ChangeListObservation)
      if (first === undefined) throw new Error('change-list observation missing')
      mounted.render(first.props as never)
      sync()
      vi.advanceTimersByTime(300)
      await settle()
      body.render()
      expect(rowCalls).toBe(1)

      // The second save lands while the first row read is still held.
      versions[tasksAddress] = 'v3'
      const second = nodes(body.tree).find((node) => node.type === ChangeListObservation)
      if (second === undefined) throw new Error('change-list observation missing')
      mounted.render(second.props as never)
      sync()
      vi.advanceTimersByTime(300)
      await settle()
      body.render()
      expect(rowCalls).toBe(2)
      const rowUrls = fetchMock.mock.calls
        .map(([url]) => String(url))
        .filter((url) => url.includes('row=add-auth'))
      expect(rowUrls[0]).toContain('observe=')
      expect(rowUrls[1]).toContain('observe=')
      expect(rowUrls[1]).not.toBe(rowUrls[0])
      expect(textOf(RootView(viewProps(body.tree, RootView) as never))).toContain('100%')

      // The held first verification completes last and cannot restore 1/2.
      held.resolve(response({ row: activeRow, workspace: 'w', version: 2 }))
      await settle()
      body.render()
      await settle()
      body.render()
      expect(textOf(RootView(viewProps(body.tree, RootView) as never))).toContain('100%')
      for (const watch of watches.values()) watch.destroy()
      mounted.destroy()
      body.destroy()
    } finally {
      vi.useRealTimers()
    }
  })

  it('shows a saved schema task file before CLI progress and refreshes row and detail counts', async () => {
    vi.useFakeTimers()
    try {
      const planPath = 'openspec/changes/add-auth/plan.md'
      const planAddress = fileAddress('s1', planPath)
      let saved = false
      let rowCalls = 0
      const progress = deferred<Response>()
      const fetchMock = vi.fn((url: string) => {
        const target = String(url)
        if (target.includes('row=add-auth')) {
          rowCalls += 1
          return Promise.resolve(
            response({
              row: row('add-auth', 'complete', 2, 2, EMPTY_PRESENCE, { phase: 'complete' }),
              workspace: 'w',
              version: 1,
            }),
          )
        }
        if (target.includes(CHANGES_PATH)) {
          return Promise.resolve(
            response({
              changes: [row('add-auth', 'in-progress', 1, 2, EMPTY_PRESENCE)],
              archived: [],
              counts: { active: 1, archived: 0, capabilities: 0 },
              pending: [],
              workspace: 'w',
              version: saved ? 1 : 0,
            }),
          )
        }
        if (target.includes('part=tasks')) {
          return Promise.resolve(
            response({
              taskFiles: [
                {
                  path: planPath,
                  body: saved ? '- [x] one\n- [x] TWO-NEW\n' : '- [x] one\n- [ ] two\n',
                  modified: '2026-11-05T15:20:00',
                },
              ],
              workspace: 'w',
              version: saved ? 1 : 0,
            }),
          )
        }
        if (target.includes('part=bodies')) {
          return Promise.resolve(
            response({
              bodies: {
                artifacts: { proposal: '# Why', design: null, tasks: null },
                specs: [],
              },
              workspace: 'w',
              version: saved ? 1 : 0,
            }),
          )
        }
        if (target.includes('part=commit')) {
          return Promise.resolve(response({ commit: null, workspace: 'w', version: saved ? 1 : 0 }))
        }
        if (target.includes('part=progress')) return progress.promise
        if (target.includes('fast=1')) {
          return Promise.resolve(
            response({
              change: {
                name: 'add-auth',
                status: 'in-progress',
                completedTasks: 1,
                totalTasks: 2,
                artifacts: { proposal: '# Why', design: null, tasks: null },
                specs: [],
                modified: saved ? '2026-11-05T15:20:00' : '2026-11-05T14:03:00',
                presence: { proposal: true, design: false, tasks: false, specs: 0 },
                initial: 'tasks',
                review: PASS_REVIEW,
              },
              pending: saved
                ? ['bodies', 'deltas', 'tasks', 'commit', 'progress']
                : ['bodies', 'deltas', 'tasks', 'commit'],
              parts: true,
              workspace: 'w',
              version: saved ? 1 : 0,
            }),
          )
        }
        return Promise.resolve(response({ error: `unexpected ${target}` }, false))
      })
      vi.stubGlobal('fetch', fetchMock)
      const root = mount(
        RootBody as never,
        rootBodyProps({ tab: fakeTab(ROOT_ADDRESS, false).tab }) as never,
      )
      root.render()
      await settle()
      root.render()
      await settle()
      root.render()
      const rootText = (): string => textOf(RootView(viewProps(root.tree, RootView) as never))
      expect(rootText()).toContain('add-auth')

      const tab = fakeTab(changeAddress('add-auth'))
      const body = mount(
        ChangeBody as never,
        changeProps({ tab: tab.tab, initialArtifact: 'tasks' }) as never,
      )
      const view = (): Record<string, unknown> => viewProps(body.tree, ChangeView)
      const shown = (): ChangeDetail => view().change as ChangeDetail
      body.render()
      await settle()
      body.render()
      await settle()
      body.render()
      expect(shown().taskFiles?.[0]?.body).toBe('- [x] one\n- [ ] two\n')
      const planWatch = nodes(body.tree).find(
        (node) => node.type === FileWatch && node.props.address === planAddress,
      )
      if (planWatch === undefined) throw new Error('schema task file watch missing')

      // Save the schema-defined task file; the new text arrives before progress.
      saved = true
      ;(planWatch.props.change as (version?: string) => void)('v2')
      vi.advanceTimersByTime(300)
      await settle()
      body.render()
      await settle()
      body.render()
      expect(shown().taskFiles?.[0]?.body).toContain('TWO-NEW')
      expect(textOf(ChangeView(view() as never))).toContain('TWO-NEW')
      expect(shown().completedTasks).toBe(1)
      const savedUrls = fetchMock.mock.calls.map(([url]) => String(url))
      const savedHeaderUrl = savedUrls.find(
        (url) => url.includes('fast=1') && url.includes('observe='),
      )
      expect(savedHeaderUrl).toBeDefined()
      const savedHeader = new URL(savedHeaderUrl as string, 'http://host')
      expect(savedHeader.searchParams.get('fresh')).toBe('1')
      const saveToken = savedHeader.searchParams.get('observe')
      expect(saveToken).toMatch(/^[0-9a-f]{16}@v2$/u)
      expect(saveToken).not.toContain('openspec')
      expect(saveToken).not.toContain('add-auth')
      expect(saveToken).not.toContain('plan.md')
      const savedParts = new Map(
        savedUrls
          .map((url) => new URL(url, 'http://host'))
          .filter((url) => url.searchParams.has('part') && url.searchParams.has('observe'))
          .map((url) => [url.searchParams.get('part'), url] as const),
      )
      expect([...savedParts.keys()].sort()).toEqual(['bodies', 'commit', 'progress', 'tasks'])
      for (const [, url] of savedParts) {
        expect(url.searchParams.get('fresh')).toBe('1')
        expect(url.searchParams.get('observe')).toBe(saveToken)
      }

      // Releasing the shared active progress read updates the open detail and row.
      progress.resolve(
        response({
          progress: { status: 'complete', completedTasks: 2, totalTasks: 2, phase: 'complete' },
          workspace: 'w',
          version: 1,
        }),
      )
      await settle()
      body.render()
      await settle()
      root.render()
      await settle()
      root.render()
      expect(shown().completedTasks).toBe(2)
      expect(shown().totalTasks).toBe(2)
      expect(rowCalls).toBe(1)
      const rowUrl = String(
        fetchMock.mock.calls
          .map(([url]) => String(url))
          .find((url) => url.includes('row=add-auth')),
      )
      expect(rowUrl).not.toContain('fresh=1')
      expect(rootText()).toContain('100%')
      root.destroy()
      body.destroy()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('OpenSpec change view', () => {
  it('offers the four artifact tabs with ids and the delta count', () => {
    const chosen: string[] = []
    const tree = ChangeView(
      changeViewProps({
        change: TWO_DELTAS,
        onArtifact: (kind) => chosen.push(kind),
      }),
    )
    const control = tabControl(tree)
    const options = control.props.options as Array<{ value: string; label: string }>
    expect(options.map((option) => option.label)).toEqual(['Why', 'Design', 'Specs (2)', 'Tasks'])
    expect(options.map((option) => option.value)).toEqual(['proposal', 'design', 'specs', 'tasks'])
    const base = String(control.props.id)
    expect(base).toContain('-active-')
    const selected = options.find((option) => option.value === 'proposal')
    expect(selected).toBeDefined()
    const panel = nodes(tree).find((node) => node.props.role === 'tabpanel')
    expect(panel?.props.id).toBe(`${base}-proposal-panel`)
    expect(panel?.props['aria-labelledby']).toBe(`${base}-proposal`)
    ;(control.props.onChange as (value: string) => void)('design')
    expect(chosen).toEqual(['design'])
    expect(typed(tree, 'MarkdownText')[0]?.props.text).toBe('# Why')
    expect(typed(tree, 'MarkdownText')[0]?.props.labels).toBe(LABELS)
    const purpose = nodes(tree).find((node) =>
      String(node.props.className ?? '').includes('dsh-openspec-purpose'),
    )
    expect(String(purpose?.props.className)).not.toContain('purpose-clamp')
  })

  it('shows a missing artifact body as unavailable with its reason', () => {
    const tree = ChangeView(changeViewProps({ change: NO_DESIGN, artifact: 'design' }))
    expect(textOf(tree)).toContain('Not written yet.')
    expect(typed(tree, 'MarkdownText')).toHaveLength(0)
  })

  it('marks the missing Design tab unavailable while a written artifact is selected', () => {
    const chosen: string[] = []
    const tree = ChangeView(
      changeViewProps({
        change: NO_DESIGN,
        artifact: 'proposal',
        onArtifact: (kind) => chosen.push(kind),
      }),
    )
    const options = tabControl(tree).props.options as Array<{
      value: string
      label: string
      disabled?: boolean
      title?: string
    }>
    const design = options.find((option) => option.value === 'design')
    expect(design?.disabled).toBe(true)
    expect(design?.title).toBe('Not written yet.')
    expect(design?.label).toBe('Design')
    expect(textOf(tree)).toContain('Design: Not written yet.')
    // A disabled option cannot be selected; the view also refuses a keyboard
    // change that lands on a missing artifact kind.
    ;(tabControl(tree).props.onChange as (value: string) => void)('design')
    expect(chosen).toEqual([])
  })

  it('namespaces tab and panel ids by the active/archive family', () => {
    const idsOf = (tree: unknown): string => {
      const base = String(tabControl(tree).props.id)
      const panel = nodes(tree).find((node) => node.props.role === 'tabpanel')
      return `${base}|${String(panel?.props.id)}|${String(panel?.props['aria-labelledby'])}`
    }
    const active = idsOf(ChangeView(changeViewProps({ change: { ...FULL, name: 'same' } })))
    const archived = idsOf(ChangeView(changeViewProps({ change: { ...ARCHIVED, name: 'same' } })))
    expect(active).not.toBe(archived)
    expect(active).toContain('-active-')
    expect(archived).toContain('-archived-')
  })

  it('switches between delta capabilities and maps operation tones', () => {
    const deltas: string[] = []
    const tree = ChangeView(
      changeViewProps({
        change: TWO_DELTAS,
        artifact: 'specs',
        delta: 'auth',
        onDelta: (capability) => deltas.push(capability),
      }),
    )
    expect(textOf(tree)).toContain('2 delta specs')
    const pills = typed(tree, 'Pill')
    expect(pills.map((pill) => pill.props.children)).toEqual(['auth', 'billing'])
    expect(pills[0]?.props.active).toBe(true)
    click(pills[1])
    expect(deltas).toEqual(['billing'])
    const switched = ChangeView(
      changeViewProps({ change: TWO_DELTAS, artifact: 'specs', delta: 'billing' }),
    )
    expect(textOf(switched)).toContain('Billing window')
    expect(textOf(switched)).not.toContain('Sign-in')
    const tags = typed(tree, 'Tag')
    expect(tags.find((tag) => tag.props.children === 'ADDED')?.props.tone).toBe('info')
  })

  it('renders the RENAMED pair and keeps the other requirement groups', () => {
    const tree = ChangeView(changeViewProps({ change: RENAMED, artifact: 'specs', delta: 'auth' }))
    const text = textOf(tree)
    expect(text).toContain('RENAMED')
    expect(text).toContain('ADDED')
    expect(text).toContain('Old name')
    expect(text).toContain('New name')
    expect(text).toContain('New requirement')
    const tags = typed(tree, 'Tag')
    expect(tags.find((tag) => tag.props.children === 'RENAMED')?.props.tone).toBe('warning')
    expect(tags.find((tag) => tag.props.children === 'ADDED')?.props.tone).toBe('info')
  })

  it('opens the accepted capability from a delta', () => {
    const opened: string[] = []
    const tree = ChangeView(
      changeViewProps({
        artifact: 'specs',
        onOpenCapability: (id) => opened.push(id),
      }),
    )
    click(buttonByText(tree, 'Open accepted spec'))
    expect(opened).toEqual(['auth'])
  })

  it('renders the pre-redesign delta body as Markdown', () => {
    const tree = ChangeView(
      changeViewProps({ change: LEGACY_DELTAS, artifact: 'specs', delta: 'auth' }),
    )
    expect(typed(tree, 'MarkdownText')[0]?.props.text).toBe('# auth delta')
    expect(typed(tree, 'Tag').some((tag) => tag.props.children === 'ADDED')).toBe(false)
  })

  it('falls back to raw Markdown for a capability without a structured delta', () => {
    const opened: string[] = []
    const change: ChangeDetail = {
      ...TWO_DELTAS,
      deltas: [AUTH_DELTA],
      specs: [{ capability: 'archived-cap', body: '# archived raw', modified: '' }],
    }
    const fallback = ChangeView(
      changeViewProps({
        change,
        artifact: 'specs',
        delta: 'archived-cap',
        onOpenCapability: (id) => opened.push(id),
      }),
    )
    expect(typed(fallback, 'Pill').map((pill) => pill.props.children)).toEqual([
      'auth',
      'archived-cap',
    ])
    expect(typed(fallback, 'MarkdownText')[0]?.props.text).toBe('# archived raw')
    click(buttonByText(fallback, 'Open accepted spec'))
    expect(opened).toEqual(['archived-cap'])
    const structured = ChangeView(changeViewProps({ change, artifact: 'specs', delta: 'auth' }))
    expect(textOf(structured)).toContain('Sign-in')
    expect(typed(structured, 'MarkdownText')).toHaveLength(0)
  })

  it('parses every task file the Host reports and keeps the CLI total', () => {
    const change: ChangeDetail = {
      ...FULL,
      completedTasks: 2,
      totalTasks: 3,
      taskFiles: [
        { path: 'openspec/changes/add-auth/tasks.md', body: '## One\n- [x] a\n- [ ] b' },
        { path: 'openspec/changes/add-auth/tasks/nested.md', body: '## Two\n- [x] c' },
      ],
    }
    const tree = ChangeView(changeViewProps({ change, artifact: 'tasks' }))
    const text = textOf(tree)
    expect(text).toContain('One')
    expect(text).toContain('Two')
    expect(text).toContain('1/2')
    expect(text).toContain('1/1')
    expect(text).toContain('2/3 tasks')
    expect(text).not.toContain('tasks not parsed from the file.')
  })

  it('renders nested-only task files when the top-level tasks.md is absent', () => {
    const change: ChangeDetail = {
      ...ARCHIVED,
      artifacts: { proposal: null, design: null, tasks: null },
      completedTasks: 1,
      totalTasks: 1,
      taskFiles: [
        { path: 'openspec/changes/archive/x/tasks/nested.md', body: '## Nested\n- [x] one' },
      ],
    }
    const tree = ChangeView(changeViewProps({ change, artifact: 'tasks' }))
    expect(textOf(tree)).toContain('Nested')
    expect(textOf(tree)).not.toContain('Not written yet.')
    expect(textOf(tree)).toContain('1/1 tasks')
  })

  it('renders the grouped task checklist while keeping the header progress', () => {
    const tree = ChangeView(changeViewProps({ artifact: 'tasks' }))
    expect(textOf(tree)).toContain('4/12 tasks')
    expect(textOf(tree)).toContain('Group')
    expect(typed(tree, 'MarkdownText')).toHaveLength(0)
  })

  it('fills the apply draft through the header action and hides it when archived', () => {
    const applied: string[] = []
    const tree = ChangeView(changeViewProps({ onApply: () => applied.push('apply') }))
    click(buttonByText(tree, 'Apply change'))
    expect(applied).toEqual(['apply'])
    const archived = ChangeView(changeViewProps({ change: ARCHIVED, artifact: 'specs' }))
    expect(textOf(archived)).toContain('archived')
    expect(textOf(archived)).toContain('2026-10-27')
    expect(
      typed(archived, 'Button').some((button) => button.props.children === 'Apply change'),
    ).toBe(false)
  })

  it('omits derived status tags from an active detail header and keeps the archived tag', () => {
    const active = ChangeView(changeViewProps())
    const activeTags = typed(active, 'Tag').map((tag) => tag.props.children)
    expect(activeTags).not.toContain('applying')
    expect(activeTags).not.toContain('complete')
    expect(activeTags).not.toContain('planning')
    const archived = ChangeView(changeViewProps({ change: ARCHIVED, artifact: 'specs' }))
    expect(typed(archived, 'Tag').map((tag) => tag.props.children)).toContain('archived')
  })

  it('shows the relative last-updated fact and hides it when the route has none', () => {
    expect(textOf(ChangeView(changeViewProps()))).toContain('updated 2h ago')
    expect(
      textOf(ChangeView(changeViewProps({ change: { ...FULL, modified: null } }))),
    ).not.toContain('updated')
    expect(
      textOf(
        ChangeView(
          changeViewProps({
            change: { ...FULL, modified: '2026-11-03T17:00:00' },
          }),
        ),
      ),
    ).toContain('updated 2d ago')
  })
})

describe('OpenSpec capability view', () => {
  it('renders the accepted-spec header facts', () => {
    const tree = CapabilityView(capabilityViewProps())
    const text = textOf(tree)
    expect(text).toContain('auth')
    expect(text).toContain('Authenticate requests before they reach a capability.')
    expect(text).toContain('2 requirements')
    expect(text).toContain('1 scenarios')
    expect(text).toContain('Accepted 2026-10-27')
    expect(text).toContain('via 2026-10-27-add-admin-indicator')
    expect(text).toContain('7e87448')
    expect(tabControl(tree).props.value).toBe('requirements')
    const options = tabControl(tree).props.options as Array<{ label: string }>
    expect(options.map((option) => option.label)).toEqual(['Requirements (2)', 'History (2)'])
    expect(textOf(tree)).toContain('Sign-in')
    const purpose = nodes(tree).find((node) =>
      String(node.props.className ?? '').includes('dsh-openspec-purpose'),
    )
    expect(String(purpose?.props.className)).not.toContain('purpose-clamp')
    const producer = typed(tree, 'Tag').find((tag) =>
      String(tag.props.children).includes('via 2026-10-27-add-admin-indicator'),
    )
    expect(producer?.props.className).toBe('dsh-openspec-producer')
  })

  it('renders the commit date even when it differs from the modification date', () => {
    const tree = CapabilityView(
      capabilityViewProps({
        capability: {
          ...CAPABILITY,
          modified: '2026-10-30T10:00:00Z',
          commit: {
            short: 'bbb2222',
            at: '2026-10-05T08:00:00Z',
            subject: 'fix: earlier commit',
          },
        },
      }),
    )
    expect(textOf(tree)).toContain('bbb2222')
    expect(textOf(tree)).toContain('2026-10-05')
  })

  it('switches to the history section through the tabs', () => {
    const sections: string[] = []
    const tree = CapabilityView(
      capabilityViewProps({ onSection: (section) => sections.push(section) }),
    )
    ;(tabControl(tree).props.onChange as (value: string) => void)('history')
    expect(sections).toEqual(['history'])
    const history = CapabilityView(capabilityViewProps({ section: 'history' }))
    expect(textOf(history)).toContain('2026-10-27-add-admin-indicator')
    expect(textOf(history)).toContain('5/5')
  })

  it('orders history newest first and opens the exact archived address', () => {
    const opened: string[] = []
    const tree = CapabilityView(
      capabilityViewProps({
        section: 'history',
        onOpenArchived: (name) => opened.push(name),
      }),
    )
    const rows = cardButtons(tree)
    expect(rows).toHaveLength(2)
    expect(textOf(rows[0])).toContain('2026-10-27-add-admin-indicator')
    expect(textOf(rows[1])).toContain('2026-10-20-earlier')
    click(rows[0])
    expect(opened).toEqual(['2026-10-27-add-admin-indicator'])
    expect(archivedChangeAddress(opened[0] as string)).toBe(
      'dsh-resource://openspec/archive-change/2026-10-27-add-admin-indicator',
    )
  })

  it('states an empty history and falls back to the Markdown body without requirements', () => {
    const empty = CapabilityView(
      capabilityViewProps({
        capability: { ...CAPABILITY, history: [] },
        section: 'history',
      }),
    )
    expect(textOf(empty)).toContain('No archived change produced this capability.')
    const legacy = CapabilityView(
      capabilityViewProps({
        capability: {
          id: 'auth',
          requirementCount: 2,
          body: '# auth',
          modified: '2026-10-27T10:00:00',
        },
      }),
    )
    expect(typed(legacy, 'MarkdownText')[0]?.props.text).toBe('# auth')
  })
})

describe('OpenSpec tab bodies', () => {
  it('keeps a different artifact selection in each tab body', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => response({ change: FULL })),
    )
    const first = mount(ChangeBody as never, changeProps() as never)
    const second = mount(ChangeBody as never, changeProps() as never)
    first.render()
    second.render()
    await settle()
    first.render()
    second.render()
    const firstView = () =>
      nodes(first.tree).find((node) => node.type === ChangeView) as {
        props: Record<string, unknown>
      }
    const secondView = () =>
      nodes(second.tree).find((node) => node.type === ChangeView) as {
        props: Record<string, unknown>
      }
    expect(firstView().props.artifact).toBe('proposal')
    ;(firstView().props.onArtifact as (kind: string) => void)('design')
    first.render()
    expect(firstView().props.artifact).toBe('design')
    expect(secondView().props.artifact).toBe('proposal')
    first.destroy()
    second.destroy()
  })

  it('reads an archived change through the archived address without file observation', async () => {
    const fetchMock = vi.fn(async () => response({ change: ARCHIVED }))
    vi.stubGlobal('fetch', fetchMock)
    const body = mount(
      ChangeBody as never,
      {
        ...changeProps(),
        tab: fakeTab(archivedChangeAddress(ARCHIVED.name)).tab,
        archived: true,
        name: ARCHIVED.name,
      } as never,
    )
    body.render()
    await settle()
    body.render()
    expect(fetchMock).toHaveBeenCalledWith(
      `${CHANGE_PATH}?session=s1&name=${ARCHIVED.name}&archived=1&fast=1&artifact=auto`,
      expect.objectContaining({ credentials: 'same-origin' }),
    )
    expect(nodes(body.tree).filter((node) => node.type === FileWatch)).toHaveLength(0)
    const view = viewProps(body.tree, ChangeView)
    expect(view.change).toMatchObject({ archived: true, archivedAt: '2026-10-27' })
    expect(textOf(ChangeView(view as never))).toContain('2026-10-27')
    body.destroy()
  })

  it('keeps the canonical active change address through every artifact and Apply', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url.includes('name=add-auth')
          ? response({ change: FULL })
          : response({
              changes: [row('add-auth', 'in-progress', 4, 12)],
              archived: [],
              counts: { active: 1, archived: 0, capabilities: 0 },
            }),
      ),
    )
    const open = vi.fn()
    const root = mount(
      RootBody as never,
      {
        tab: fakeTab(ROOT_ADDRESS).tab,
        initialSegment: 'changes',
        sessionId: 's1',
        t,
        draft: () => {},
        open,
      } as never,
    )
    root.render()
    await settle()
    root.render()
    click(cardButtons(RootView(viewProps(root.tree, RootView) as never))[0])
    const firstCall = open.mock.calls[0]
    if (firstCall === undefined) throw new Error('navigation missing')
    const address: unknown = firstCall[0]
    if (typeof address !== 'string') throw new Error('navigation address missing')
    expect(address).toBe('dsh-resource://openspec/change/add-auth')
    expect(address).not.toContain('?')
    expect(openSpecTarget(address)).toEqual({ view: 'change', name: 'add-auth' })

    const tab = fakeTab(address)
    const draft = vi.fn()
    const dispatch = mount(
      OpenSpecTab as never,
      {
        useTabInfo: () => ({ tab: tab.tab }),
        sessionId: 's1',
        t,
        handoff: { draft, open },
      } as never,
    )
    dispatch.render()
    const changeBody = nodes(dispatch.tree).find((node) => node.type === ChangeBody)
    if (changeBody === undefined) throw new Error('change body missing')
    expect(changeBody.props.name).toBe('add-auth')
    expect(changeBody.props.archived).toBe(false)
    expect(open).toHaveBeenCalledTimes(1)
    expect(tab.opened).toEqual([])

    const body = mount(ChangeBody as never, changeBody.props as never)
    body.render()
    await settle()
    body.render()
    for (const artifact of ['proposal', 'design', 'specs', 'tasks'] as const) {
      ;(viewProps(body.tree, ChangeView).onArtifact as (kind: string) => void)(artifact)
      body.render()
      expect(viewProps(body.tree, ChangeView).artifact).toBe(artifact)
      expect(tab.tab.navigation.address).toBe(address)
      expect(tab.opened).toEqual([])
      expect(open).toHaveBeenCalledTimes(1)
    }
    ;(viewProps(body.tree, ChangeView).onApply as () => void)()
    expect(draft).toHaveBeenCalledWith('s1', '/openspec-apply-change add-auth')
    expect(tab.tab.navigation.address).toBe(address)
    body.destroy()
    dispatch.destroy()
    root.destroy()
  })

  it('drafts the archive command for a complete change without sending a request', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: { method?: string }) =>
      response({ change: COMPLETE }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const open = vi.fn()
    const draft = vi.fn()
    const body = mount(ChangeBody as never, { ...changeProps(), draft, open } as never)
    body.render()
    await settle()
    body.render()
    const view = (): unknown => ChangeView(viewProps(body.tree, ChangeView) as never)
    const apply = buttonByText(view(), 'Apply change')
    expect(apply.props.disabled).toBe(true)
    expect(apply.props.title).toBe('the change is complete')
    click(buttonByText(view(), 'Archive'))
    await settle()
    body.render()
    expect(draft).toHaveBeenCalledWith('/openspec-archive-change add-auth')
    expect(
      fetchMock.mock.calls.filter(
        ([, init]) => (init as { method?: string } | undefined)?.method === 'POST',
      ),
    ).toEqual([])
    expect(open).not.toHaveBeenCalled()
    expect(buttonByText(view(), 'Archive').props.disabled).toBe(false)
    body.destroy()
  })

  it('drafts Apply and Archive on an incomplete change without a write', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: { method?: string }) =>
      response({ change: FULL }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const draft = vi.fn()
    const open = vi.fn()
    const body = mount(ChangeBody as never, { ...changeProps(), draft, open } as never)
    body.render()
    await settle()
    body.render()
    const view = (): unknown => ChangeView(viewProps(body.tree, ChangeView) as never)
    expect(buttonByText(view(), 'Archive').props.disabled).toBe(false)
    click(buttonByText(view(), 'Apply change'))
    click(buttonByText(view(), 'Archive'))
    expect(draft.mock.calls).toEqual([
      ['/openspec-apply-change add-auth'],
      ['/openspec-archive-change add-auth'],
    ])
    expect(
      fetchMock.mock.calls.filter(
        ([, init]) => (init as { method?: string } | undefined)?.method === 'POST',
      ),
    ).toEqual([])
    expect(open).not.toHaveBeenCalled()
    body.destroy()
  })

  it('paints an archived change read-only without Apply or Archive actions', async () => {
    const archived: ChangeDetail = { ...COMPLETE, archived: true, archivedAt: '2026-11-11' }
    const fetchMock = vi.fn(async () => response({ change: archived }))
    vi.stubGlobal('fetch', fetchMock)
    const draft = vi.fn()
    const open = vi.fn()
    const body = mount(
      ChangeBody as never,
      { ...changeProps({ archived: true }), draft, open } as never,
    )
    body.render()
    await settle()
    body.render()
    const view = ChangeView(viewProps(body.tree, ChangeView) as never)
    expect(textOf(view)).toContain('archived')
    expect(typed(view, 'Button').some((node) => node.props.children === 'Apply change')).toBe(false)
    expect(typed(view, 'Button').some((node) => node.props.children === 'Archive')).toBe(false)
    expect(draft).not.toHaveBeenCalled()
    body.destroy()
  })

  it('drafts the archive command from a card without opening or writing', async () => {
    const done = row('done-move', 'complete', 1, 1, EMPTY_PRESENCE, { phase: 'complete' })
    const fetchMock = vi.fn(async (_url: string, _init?: { method?: string }) =>
      response(listOf([done])),
    )
    vi.stubGlobal('fetch', fetchMock)
    const draft = vi.fn()
    const open = vi.fn()
    const body = mount(RootBody as never, { ...rootBodyProps(), draft, open } as never)
    body.render()
    await settle()
    body.render()
    const card = cardButtons(RootView(viewProps(body.tree, RootView) as never))[0]
    if (card === undefined) throw new Error('card missing')
    const archive = rowButton(card, 'Archive')
    expect(archive.props.disabled).toBe(false)
    ;(archive.props.onClick as (event: { stopPropagation(): void }) => void)({
      stopPropagation: () => {},
    })
    await settle()
    body.render()
    expect(draft).toHaveBeenCalledWith('/openspec-archive-change done-move')
    expect(open).not.toHaveBeenCalled()
    expect(
      fetchMock.mock.calls.filter(
        ([, init]) => (init as { method?: string } | undefined)?.method === 'POST',
      ),
    ).toEqual([])
    body.destroy()
  })

  it('fills the archive draft for each of two cards in turn', async () => {
    const first = row('done-one', 'complete', 1, 1, EMPTY_PRESENCE, { phase: 'complete' })
    const second = row('done-two', 'complete', 1, 1, EMPTY_PRESENCE, { phase: 'complete' })
    const fetchMock = vi.fn(async (_url: string, _init?: { method?: string }) =>
      response(listOf([first, second])),
    )
    vi.stubGlobal('fetch', fetchMock)
    const draft = vi.fn()
    const body = mount(RootBody as never, { ...rootBodyProps(), draft } as never)
    body.render()
    await settle()
    body.render()
    const archiveButton = (name: string): Found => {
      const card = cardButtons(RootView(viewProps(body.tree, RootView) as never)).find((entry) =>
        textOf(entry).includes(name),
      )
      if (card === undefined) throw new Error(`card ${name} missing`)
      return rowButton(card, 'Archive')
    }
    const activate = (button: Found): void => {
      ;(button.props.onClick as (event: { stopPropagation(): void }) => void)({
        stopPropagation: () => {},
      })
    }
    activate(archiveButton('done-one'))
    activate(archiveButton('done-two'))
    expect(draft.mock.calls).toEqual([
      ['/openspec-archive-change done-one'],
      ['/openspec-archive-change done-two'],
    ])
    expect(
      fetchMock.mock.calls.filter(
        ([, init]) => (init as { method?: string } | undefined)?.method === 'POST',
      ),
    ).toEqual([])
    body.destroy()
  })

  it('opens a card from Enter and Space but not from its nested action', () => {
    const onOpenChange = vi.fn()
    const complete = row('done-key', 'complete', 1, 1, EMPTY_PRESENCE, { phase: 'complete' })
    const tree = RootView(
      rootProps({
        changes: { phase: 'ready', value: listOf([complete]) },
        onOpenChange,
      }),
    )
    const card = cardButtons(tree)[0]
    if (card === undefined) throw new Error('card missing')
    const keydown = card.props.onKeyDown as (event: {
      target: unknown
      currentTarget: unknown
      key: string
      preventDefault(): void
    }) => void
    const prevent = vi.fn()
    keydown({ target: card, currentTarget: card, key: 'Enter', preventDefault: prevent })
    keydown({ target: card, currentTarget: card, key: ' ', preventDefault: prevent })
    expect(onOpenChange).toHaveBeenCalledTimes(2)
    expect(onOpenChange).toHaveBeenCalledWith('done-key', false)
    expect(prevent).toHaveBeenCalledTimes(2)
    keydown({ target: {}, currentTarget: card, key: 'Enter', preventDefault: prevent })
    expect(onOpenChange).toHaveBeenCalledTimes(2)
  })

  it('offers both actions on each card and stops their click from opening the row', () => {
    const onOpenChange = vi.fn()
    const onApply = vi.fn()
    const onArchive = vi.fn()
    const complete = row('done-change', 'complete', 2, 2, EMPTY_PRESENCE, { phase: 'complete' })
    const working = row('add-auth', 'in-progress', 1, 2)
    const tree = RootView(
      rootProps({
        changes: { phase: 'ready', value: listOf([complete, working]) },
        onOpenChange,
        onApply,
        onArchive,
      }),
    )
    const cards = cardButtons(tree)
    const doneCard = cards.find((card) => textOf(card).includes('done-change'))
    const workingCard = cards.find((card) => textOf(card).includes('add-auth'))
    if (doneCard === undefined || workingCard === undefined) throw new Error('card missing')
    // Archive drafts on every active card; Apply is gated by the card state.
    expect(rowButton(doneCard, 'Apply').props.disabled).toBe(true)
    expect(rowButton(workingCard, 'Archive').props.disabled).toBe(false)
    const stop = vi.fn()
    const archiveButton = rowButton(doneCard, 'Archive')
    ;(archiveButton.props.onClick as (event: { stopPropagation(): void }) => void)({
      stopPropagation: stop,
    })
    expect(stop).toHaveBeenCalledTimes(1)
    expect(onArchive).toHaveBeenCalledWith('done-change')
    expect(onOpenChange).not.toHaveBeenCalled()
    ;(
      rowButton(workingCard, 'Archive').props.onClick as (event: {
        stopPropagation(): void
      }) => void
    )({
      stopPropagation: () => {},
    })
    expect(onArchive).toHaveBeenCalledWith('add-auth')
    const applyButton = rowButton(workingCard, 'Apply')
    ;(applyButton.props.onClick as (event: { stopPropagation(): void }) => void)({
      stopPropagation: () => {},
    })
    expect(onApply).toHaveBeenCalledWith('add-auth')
    click(doneCard)
    expect(onOpenChange).toHaveBeenCalledWith('done-change', false)
  })

  it('dispatches the archived tab address to the archived change body', () => {
    const tree = OpenSpecTab({
      useTabInfo: () => ({ tab: fakeTab(archivedChangeAddress(ARCHIVED.name)).tab }),
      sessionId: 's1',
      t,
      handoff: { draft: () => {}, open: () => {} },
    } as never)
    const changeBody = nodes(tree).find((node) => node.type === ChangeBody)
    expect(changeBody?.props.archived).toBe(true)
    expect(changeBody?.props.name).toBe(ARCHIVED.name)
    const root = OpenSpecTab({
      useTabInfo: () => ({ tab: fakeTab(ROOT_ADDRESS).tab }),
      sessionId: 's1',
      t,
      handoff: { draft: () => {}, open: () => {} },
    } as never)
    expect(nodes(root).some((node) => node.type === RootBody)).toBe(true)
  })

  it('waits for the session to open before rendering a body', () => {
    const base = {
      useTabInfo: () => ({ tab: fakeTab(ROOT_ADDRESS).tab }),
      sessionId: 's1',
      t,
      handoff: { draft: () => {}, open: () => {} },
    }
    const useStateOf = (openState: string) => (select: (snapshot: unknown) => unknown) =>
      select({ openState })
    const waiting = OpenSpecTab({ ...base, useSession: useStateOf('loading') } as never)
    expect(nodes(waiting).some((node) => node.type === RootBody)).toBe(false)
    expect(textOf(waiting)).toContain('Loading…')
    const opened = OpenSpecTab({ ...base, useSession: useStateOf('open') } as never)
    expect(nodes(opened).some((node) => node.type === RootBody)).toBe(true)
  })

  it('registers one refresh command, re-reads once per refresh and on show, then disposes', async () => {
    const fetchMock = vi.fn(async () => response({ change: FULL }))
    vi.stubGlobal('fetch', fetchMock)
    const timeout = vi.spyOn(globalThis, 'setTimeout')
    const interval = vi.spyOn(globalThis, 'setInterval')
    const fake = fakeTab(changeAddress('add-auth'))
    const props = changeProps({ tab: fake.tab })
    const body = mount(ChangeBody as never, props as never)
    body.render()
    await settle()
    body.render()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fake.commands).toHaveLength(1)
    fake.commands[0]?.refresh?.()
    await settle()
    body.render()
    expect(fetchMock).toHaveBeenCalledTimes(2)
    body.render({ ...props, tab: { ...fake.tab, visible: false } } as never)
    body.render({ ...props, tab: { ...fake.tab, visible: true } } as never)
    await settle()
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(fake.releases[0]).not.toHaveBeenCalled()
    body.destroy()
    expect(fake.releases[0]).toHaveBeenCalledTimes(1)
    expect(timeout).not.toHaveBeenCalled()
    expect(interval).not.toHaveBeenCalled()
    timeout.mockRestore()
    interval.mockRestore()
  })

  it('keeps the shown list while a background re-read is in flight', async () => {
    const list = response({
      changes: [row('add-auth', 'in-progress', 1, 2)],
      archived: [],
      counts: { active: 1, archived: 0, capabilities: 0 },
    })
    const pending: Array<() => void> = []
    vi.stubGlobal(
      'fetch',
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            pending.push(() => resolve(list))
          }),
      ),
    )
    const fake = fakeTab(ROOT_ADDRESS)
    const body = mount(RootBody as never, rootBodyProps({ tab: fake.tab }) as never)
    body.render()
    pending[0]?.()
    await settle()
    body.render()
    const view = (): unknown => RootView(viewProps(body.tree, RootView) as never)
    expect(textOf(view())).toContain('add-auth')
    fake.commands[0]?.refresh?.()
    body.render()
    // In flight: the card and its progress stay, with one spinner beside the group label.
    expect(textOf(view())).toContain('add-auth')
    expect(textOf(view())).toContain('In progress')
    expect(textOf(view())).not.toContain('Loading…')
    expect(typed(view(), 'IconLoadingOutlineRegular')).toHaveLength(1)
    pending[1]?.()
    await settle()
    body.render()
    expect(typed(view(), 'IconLoadingOutlineRegular')).toHaveLength(0)
    expect(textOf(view())).toContain('add-auth')
    body.destroy()
  })

  it('retries a failed root read after the cause is fixed', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(response({ error: MISSING_CLI_MESSAGE }, false))
      .mockResolvedValueOnce(
        response({
          changes: [row('add-auth', 'in-progress', 1, 2)],
          archived: [],
          counts: { active: 1, archived: 0, capabilities: 0 },
        }),
      )
    vi.stubGlobal('fetch', fetchMock)
    const body = mount(
      RootBody as never,
      {
        tab: fakeTab(ROOT_ADDRESS).tab,
        initialSegment: 'changes',
        sessionId: 's1',
        t,
        draft: () => {},
        open: () => {},
      } as never,
    )
    body.render()
    await settle()
    body.render()
    const view = (): unknown => RootView(viewProps(body.tree, RootView) as never)
    expect(textOf(view())).toContain(MISSING_CLI_MESSAGE)
    click(buttonByText(view(), 'Retry'))
    await settle()
    body.render()
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(textOf(view())).toContain('add-auth')
    body.destroy()
  })

  it('verifies the source on Retry instead of joining a stale-version snapshot', async () => {
    const stale = row('add-auth', 'in-progress', 0, 1)
    const fresh = row('add-auth', 'in-progress', 1, 1)
    let failVerify = true
    const listBody = (entry: ChangeRow, version: number): unknown => ({
      changes: [entry],
      archived: [],
      counts: { active: 1, archived: 0, capabilities: 0 },
      workspace: 'w',
      version,
    })
    const fetchMock = vi.fn(async (url: string) => {
      const target = String(url)
      if (target.includes('fresh=1&version=')) {
        // The old join shape would answer the pre-fix cached 0/1.
        return response(listBody(stale, 1))
      }
      if (target.includes('fresh=1')) {
        return failVerify
          ? response({ error: 'the change list read failed' }, false)
          : response(listBody(fresh, 1))
      }
      return response(listBody(stale, 0))
    })
    vi.stubGlobal('fetch', fetchMock)
    const tab = fakeTab(ROOT_ADDRESS)
    const body = mount(RootBody as never, rootBodyProps({ tab: tab.tab }) as never)
    const view = (): unknown => RootView(viewProps(body.tree, RootView) as never)
    const listUrls = (): string[] =>
      fetchMock.mock.calls.map(([url]) => String(url)).filter((url) => url.includes('active=1'))
    body.render()
    await settle()
    body.render()
    expect(textOf(view())).toContain('0%')

    // The verify fails with the displayed version at 0; another session's read
    // then lands at version 1 with 0/1, while the CLI moves to 1/1.
    tab.commands[0]?.refresh?.()
    await settle()
    body.render()
    expect(textOf(view())).toContain('the change list read failed')
    failVerify = false
    const before = listUrls().length
    click(buttonByText(view(), 'Retry'))
    await settle()
    body.render()
    const urls = listUrls()
    expect(urls.length).toBeGreaterThan(before)
    // Retry checks the source: no remembered version may join the stale read.
    expect(urls.at(-1)).toContain('fresh=1')
    expect(urls.at(-1)).not.toContain('version=')
    expect(textOf(view())).not.toContain('the change list read failed')
    expect(textOf(view())).toContain('1/1')
    body.destroy()
  })

  it('starts the Specs segment for the specs root address', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url.includes('/specs')
          ? response({ capabilities: CAPABILITY_ROWS })
          : response({
              changes: [],
              archived: [],
              counts: { active: 0, archived: 0, capabilities: 2 },
            }),
      ),
    )
    const body = mount(
      RootBody as never,
      {
        tab: fakeTab(SPECS_ADDRESS).tab,
        initialSegment: 'specs',
        sessionId: 's1',
        t,
        draft: () => {},
        open: () => {},
      } as never,
    )
    body.render()
    await settle()
    body.render()
    const view = (): unknown => RootView(viewProps(body.tree, RootView) as never)
    expect(segmented(view()).props.value).toBe('specs')
    expect(textOf(view())).toContain('admin-indicator')
    body.destroy()
  })
})

describe('OpenSpec live observation', () => {
  type WatchMount = Mounted<never>

  function watchesOf(tree: unknown): Found[] {
    return nodes(tree).filter((node) => node.type === FileWatch)
  }

  function watchElement(tree: unknown, address: string): Found {
    const element = watchesOf(tree).find((node) => node.props.address === address)
    if (element === undefined) throw new Error(`watch ${address} missing`)
    return element
  }

  /** Mount or update one hidden watch from the tree's current props. */
  function mountWatch(
    element: Found,
    watches: Map<string, WatchMount>,
    useResource: (address: string) => ResourceFacts,
    parent?: Mounted<never>,
  ): void {
    const address = element.props.address
    if (typeof address !== 'string') throw new Error('watch address missing')
    const props = { ...element.props, useResource }
    const existing = watches.get(address)
    if (existing === undefined) {
      const created = mount(FileWatch as never, props as never)
      created.render()
      watches.set(address, created)
      parent?.adopt(created)
    } else {
      existing.render(props as never)
    }
  }

  function syncWatches(
    tree: unknown,
    watches: Map<string, WatchMount>,
    useResource: (address: string) => ResourceFacts,
    parent?: Mounted<never>,
  ): void {
    for (const element of watchesOf(tree)) mountWatch(element, watches, useResource, parent)
  }

  function destroyWatches(watches: Map<string, WatchMount>): void {
    for (const watch of watches.values()) watch.destroy()
  }

  const liveV1 = (): ResourceFacts => ({ status: 'live', value: { version: 'v1' } })

  function observationOf(tree: unknown): Found {
    const found = nodes(tree).find((node) => node.type === ChangeListObservation)
    if (found === undefined) throw new Error('change-list observation missing')
    return found
  }

  it('mounts one watch per file of the active rows and none outside the Changes segment', async () => {
    const activeRow = row('add-auth', 'in-progress', 1, 2, EMPTY_PRESENCE, {
      deltaCapabilities: ['auth', 'identity/auth'],
    })
    const archivedRow = row('mixed-archived', 'complete', 1, 1, EMPTY_PRESENCE, {
      archived: true,
      deltaCapabilities: ['old'],
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        response({
          changes: [activeRow, archivedRow],
          archived: [ARCHIVED_ROW],
          counts: { active: 2, archived: 1, capabilities: 0 },
        }),
      ),
    )
    const body = mount(RootBody as never, rootBodyProps() as never)
    body.render()
    await settle()
    body.render()
    const mounted = mount(ChangeListObservation as never, observationOf(body.tree).props as never)
    mounted.render()
    const addresses = watchesOf(mounted.tree).map((watch) => watch.props.address)
    const expected = [
      ...changeListWatchAddresses('s1', [activeRow]),
      ...changeListDirectoryAddresses('s1', [activeRow]),
    ]
    expect(addresses).toEqual(expected)
    expect(addresses).toHaveLength(11)
    expect(addresses).toContain(fileAddress('s1', 'openspec/changes'))
    expect(addresses).toContain(fileAddress('s1', 'openspec/changes/add-auth/specs'))
    expect(addresses).not.toContain(
      fileAddress('s1', 'openspec/changes/mixed-archived/proposal.md'),
    )
    ;(
      segmented(RootView(viewProps(body.tree, RootView) as never)).props.onChange as (
        next: string,
      ) => void
    )('specs')
    body.render()
    expect(nodes(body.tree).some((node) => node.type === ChangeListObservation)).toBe(false)
    ;(
      segmented(RootView(viewProps(body.tree, RootView) as never)).props.onChange as (
        next: string,
      ) => void
    )('archive')
    body.render()
    expect(nodes(body.tree).some((node) => node.type === ChangeListObservation)).toBe(false)
    mounted.destroy()
    body.destroy()
  })

  it('forwards the tab resource hook through the root body to the list watches', async () => {
    const activeRow = row('add-auth', 'in-progress', 1, 2, EMPTY_PRESENCE, {
      deltaCapabilities: ['auth'],
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        response({
          changes: [activeRow],
          archived: [],
          counts: { active: 1, archived: 0, capabilities: 0 },
        }),
      ),
    )
    const resource = vi.fn((_address: string): ResourceFacts => ({ status: 'none' }))
    const tree = OpenSpecTab({
      useTabInfo: () => ({ tab: fakeTab(ROOT_ADDRESS).tab }),
      sessionId: 's1',
      t,
      handoff: { draft: () => {}, open: () => {} },
      useResource: resource,
    } as never)
    const root = nodes(tree).find((node) => node.type === RootBody)
    if (root === undefined) throw new Error('root body missing')
    expect(root.props.useResource).toBe(resource)
    const body = mount(RootBody as never, root.props as never)
    body.render()
    await settle()
    body.render()
    const observation = observationOf(body.tree)
    expect(observation.props.useResource).toBe(resource)
    const mounted = mount(ChangeListObservation as never, observation.props as never)
    mounted.render()
    const addresses: string[] = []
    for (const element of watchesOf(mounted.tree)) {
      expect(element.props.useResource).toBe(resource)
      const watch = mount(FileWatch as never, element.props as never)
      watch.render()
      addresses.push(element.props.address as string)
      watch.destroy()
    }
    expect(addresses).toEqual([
      ...changeListWatchAddresses('s1', [activeRow]),
      ...changeListDirectoryAddresses('s1', [activeRow]),
    ])
    expect(resource.mock.calls.map(([address]) => address)).toEqual(addresses)
    mounted.destroy()
    body.destroy()
  })

  it('keeps the observation alive across a list re-read while the shown rows stay', async () => {
    vi.useFakeTimers()
    try {
      const activeRow = row('add-auth', 'in-progress', 1, 2, EMPTY_PRESENCE, {
        deltaCapabilities: ['auth'],
      })
      const fetchMock = vi.fn(async () =>
        response({
          changes: [activeRow],
          archived: [],
          counts: { active: 1, archived: 0, capabilities: 0 },
        }),
      )
      vi.stubGlobal('fetch', fetchMock)
      const body = mount(RootBody as never, rootBodyProps() as never)
      body.render()
      await settle()
      body.render()
      expect(fetchMock).toHaveBeenCalledTimes(1)
      const mounted = mount(ChangeListObservation as never, observationOf(body.tree).props as never)
      mounted.render()
      const watches = new Map<string, WatchMount>()
      syncWatches(mounted.tree, watches, liveV1)
      expect(vi.getTimerCount()).toBe(1)
      vi.advanceTimersByTime(300)
      // The list is re-reading; the observation and its shown rows stay mounted.
      body.render()
      expect(observationOf(body.tree).props.rows).toEqual([activeRow])
      expect(watchesOf(mounted.tree)).toHaveLength(10)
      await settle()
      body.render()
      expect(fetchMock).toHaveBeenCalledTimes(2)
      expect(vi.getTimerCount()).toBe(0)
      const ready = observationOf(body.tree)
      expect(ready.props.rows).toEqual([activeRow])
      mounted.render(ready.props as never)
      syncWatches(mounted.tree, watches, liveV1)
      expect(vi.getTimerCount()).toBe(0)
      expect(fetchMock).toHaveBeenCalledTimes(2)
      mounted.destroy()
      body.destroy()
    } finally {
      vi.useRealTimers()
    }
  })

  it('refreshes only the affected row per observed file change and never polls it', async () => {
    vi.useFakeTimers()
    try {
      const interval = vi.spyOn(globalThis, 'setInterval')
      const activeRow = row('add-auth', 'in-progress', 1, 2, EMPTY_PRESENCE, {
        deltaCapabilities: ['auth'],
      })
      const fetchMock = vi.fn(async (url: string) => {
        const target = String(url)
        if (target.includes('row=add-auth')) {
          return response({ row: activeRow, workspace: 'w', version: 0 })
        }
        return response({
          changes: [activeRow],
          archived: [],
          counts: { active: 1, archived: 0, capabilities: 0 },
          workspace: 'w',
          version: 0,
        })
      })
      const listCalls = (): number =>
        fetchMock.mock.calls.filter(([url]) => !String(url).includes('row=')).length
      const rowCalls = (): number =>
        fetchMock.mock.calls.filter(([url]) => String(url).includes('row=add-auth')).length
      vi.stubGlobal('fetch', fetchMock)
      const body = mount(RootBody as never, rootBodyProps() as never)
      body.render()
      await settle()
      body.render()
      const mounted = mount(ChangeListObservation as never, observationOf(body.tree).props as never)
      mounted.render()
      const tasksAddress = fileAddress('s1', 'openspec/changes/add-auth/tasks.md')
      let files: Record<string, ResourceFacts> = {}
      const useResource = (address: string): ResourceFacts =>
        files[address] ?? { status: 'live', value: { version: 'v1' } }
      const watches = new Map<string, WatchMount>()
      syncWatches(mounted.tree, watches, useResource)
      // The change list itself is never polled.
      expect(listCalls()).toBe(1)
      // The first settlement of the initial set schedules one reconciliation read.
      expect(vi.getTimerCount()).toBe(1)
      vi.advanceTimersByTime(300)
      await settle()
      body.render()
      expect(listCalls()).toBe(2)
      expect(vi.getTimerCount()).toBe(0)
      // An unchanged version schedules nothing.
      mounted.render(observationOf(body.tree).props as never)
      syncWatches(mounted.tree, watches, useResource)
      expect(vi.getTimerCount()).toBe(0)
      expect(listCalls()).toBe(2)
      // One version bump on tasks.md schedules exactly one row refresh after 300 ms.
      files = { [tasksAddress]: { status: 'live', value: { version: 'v2' } } }
      syncWatches(mounted.tree, watches, useResource)
      expect(vi.getTimerCount()).toBe(1)
      vi.advanceTimersByTime(299)
      await settle()
      body.render()
      expect(rowCalls()).toBe(0)
      vi.advanceTimersByTime(1)
      await settle()
      body.render()
      expect(rowCalls()).toBe(1)
      // The unnamed list was not re-read: only the affected row was enriched.
      expect(listCalls()).toBe(2)
      expect(vi.getTimerCount()).toBe(0)
      // An observed absence and a later appearance each schedule one row refresh.
      files = { [tasksAddress]: { status: 'failed' } }
      syncWatches(mounted.tree, watches, useResource)
      expect(vi.getTimerCount()).toBe(1)
      vi.advanceTimersByTime(300)
      await settle()
      body.render()
      expect(rowCalls()).toBe(2)
      files = { [tasksAddress]: { status: 'live', value: { version: 'v3' } } }
      syncWatches(mounted.tree, watches, useResource)
      expect(vi.getTimerCount()).toBe(1)
      vi.advanceTimersByTime(300)
      await settle()
      body.render()
      expect(rowCalls()).toBe(3)
      expect(listCalls()).toBe(2)
      expect(vi.getTimerCount()).toBe(0)
      // The change list has no polling timer of its own; an idle segment issues
      // no change-list request even after the liveness interval would have fired.
      expect(interval).not.toHaveBeenCalled()
      vi.advanceTimersByTime(1500)
      await settle()
      expect(listCalls()).toBe(2)
      expect(vi.getTimerCount()).toBe(0)
      mounted.destroy()
      body.destroy()
    } finally {
      vi.useRealTimers()
    }
  })

  it('refreshes the affected row once for a burst and keeps the newest write', async () => {
    vi.useFakeTimers()
    try {
      const activeRow = row('add-auth', 'in-progress', 1, 2, EMPTY_PRESENCE, {
        deltaCapabilities: ['auth'],
      })
      const newer = { ...activeRow, completedTasks: 2, totalTasks: 3, summary: 'Newer write' }
      const older = { ...activeRow, completedTasks: 1, totalTasks: 3, summary: 'Older write' }
      const pendingRows: Array<{ resolve: (row: unknown) => void }> = []
      const fetchMock = vi.fn((url: string) => {
        const target = String(url)
        if (target.includes('row=')) {
          return new Promise<Response>((resolve) => {
            pendingRows.push({
              resolve: (row) => resolve(response({ row, workspace: 'w', version: 0 })),
            })
          })
        }
        return Promise.resolve(
          response({
            changes: [activeRow],
            archived: [],
            counts: { active: 1, archived: 0, capabilities: 0 },
            workspace: 'w',
            version: 0,
          }),
        )
      })
      vi.stubGlobal('fetch', fetchMock)
      const listCalls = (): number =>
        fetchMock.mock.calls.filter(([url]) => !String(url).includes('row=')).length
      const body = mount(RootBody as never, rootBodyProps() as never)
      body.render()
      await settle()
      body.render()
      const mounted = mount(ChangeListObservation as never, observationOf(body.tree).props as never)
      mounted.render()
      const versions: Record<string, string> = {}
      const useResource = (address: string): ResourceFacts => ({
        status: 'live',
        value: { version: versions[address] ?? 'v1' },
      })
      const watches = new Map<string, WatchMount>()
      syncWatches(mounted.tree, watches, useResource)
      vi.advanceTimersByTime(300)
      await settle()
      body.render()
      expect(listCalls()).toBe(2)

      // A burst of two observed saves schedules exactly one row refresh.
      versions[fileAddress('s1', 'openspec/changes/add-auth/proposal.md')] = 'v2'
      versions[fileAddress('s1', 'openspec/changes/add-auth/tasks.md')] = 'v2'
      syncWatches(mounted.tree, watches, useResource)
      expect(vi.getTimerCount()).toBe(1)
      vi.advanceTimersByTime(300)
      await settle()
      expect(pendingRows).toHaveLength(1)

      // A second write while the first row read is pending asks again.
      versions[fileAddress('s1', 'openspec/changes/add-auth/tasks.md')] = 'v3'
      syncWatches(mounted.tree, watches, useResource)
      vi.advanceTimersByTime(300)
      await settle()
      expect(pendingRows).toHaveLength(2)
      // The newer reply lands first; the older, obsolete reply must change nothing.
      pendingRows[1]?.resolve(newer)
      await settle()
      body.render()
      expect(textOf(RootView(viewProps(body.tree, RootView) as never))).toContain('Newer write')
      expect(textOf(RootView(viewProps(body.tree, RootView) as never))).toContain('66%')
      pendingRows[0]?.resolve(older)
      await settle()
      body.render()
      expect(textOf(RootView(viewProps(body.tree, RootView) as never))).toContain('Newer write')
      expect(textOf(RootView(viewProps(body.tree, RootView) as never))).not.toContain('Older write')
      expect(textOf(RootView(viewProps(body.tree, RootView) as never))).not.toContain('33%')
      // No archive, Specs or unnamed-list read ran for the writes.
      expect(listCalls()).toBe(2)
      destroyWatches(watches)
      mounted.destroy()
      body.destroy()
    } finally {
      vi.useRealTimers()
    }
  })

  it('discovers a new change for both sessions and keeps observation per view', async () => {
    vi.useFakeTimers()
    try {
      const activeRow = row('add-auth', 'in-progress', 1, 2, EMPTY_PRESENCE, {
        deltaCapabilities: ['auth'],
      })
      const createdRow = row('new-change', 'no-tasks', 0, 0, EMPTY_PRESENCE, {
        deltaCapabilities: ['new-cap'],
      })
      let family: ChangeRow[] = [activeRow]
      const fetchMock = vi.fn(async (url: string) => {
        const target = String(url)
        if (target.includes('row=')) return response({ row: null, workspace: 'w', version: 1 })
        return response({
          changes: family,
          archived: [],
          counts: { active: family.length, archived: 0, capabilities: 0 },
          workspace: 'w',
          version: family.length,
        })
      })
      vi.stubGlobal('fetch', fetchMock)
      const mountSession = (sessionId: string): Mounted<never> => {
        const body = mount(RootBody as never, rootBodyProps({ sessionId }) as never)
        body.render()
        return body
      }
      const one = mountSession('s1')
      const two = mountSession('s2')
      await settle()
      one.render()
      two.render()
      const observations = [one, two].map((body) =>
        mount(ChangeListObservation as never, observationOf(body.tree).props as never),
      )
      const versions: Record<string, string> = {}
      const useResource = (address: string): ResourceFacts => {
        if (address === 'dsh-resource://file/session/s1/openspec/changes') {
          return { status: 'live', value: { version: versions.s1 ?? 'v1' } }
        }
        if (address === 'dsh-resource://file/session/s2/openspec/changes') {
          return { status: 'live', value: { version: versions.s2 ?? 'v1' } }
        }
        return { status: 'live', value: { version: 'v1' } }
      }
      const watchMaps = observations.map(() => new Map<string, WatchMount>())
      for (const [index, observation] of observations.entries()) {
        observation.render()
        syncWatches(observation.tree, watchMaps[index] as Map<string, WatchMount>, useResource)
      }
      vi.advanceTimersByTime(300)
      await settle()
      one.render()
      two.render()
      const rootText = (body: Mounted<never>): string =>
        textOf(RootView(viewProps(body.tree, RootView) as never))
      expect(rootText(one)).not.toContain('new-change')
      // A directory membership event for both sessions starts their reconciliation.
      family = [activeRow, createdRow]
      versions.s1 = 'v2'
      versions.s2 = 'v2'
      for (const [index, observation] of observations.entries()) {
        observation.render()
        syncWatches(observation.tree, watchMaps[index] as Map<string, WatchMount>, useResource)
      }
      vi.advanceTimersByTime(300)
      await settle()
      one.render()
      two.render()
      // The new name comes from the CLI membership read, never from the directory entry.
      expect(rootText(one)).toContain('new-change')
      expect(rootText(two)).toContain('new-change')
      // The new change installs its own file and delta-directory subscriptions.
      const updated = mount(ChangeListObservation as never, observationOf(one.tree).props as never)
      updated.render()
      const addresses =
        updated.tree === null ? [] : watchesOf(updated.tree).map((w) => w.props.address)
      expect(addresses).toContain(fileAddress('s1', 'openspec/changes/new-change/specs'))
      // Leaving one view disposes only its own observation.
      observations[0]?.destroy()
      watchMaps[0]?.clear()
      versions.s2 = 'v3'
      observations[1]?.render()
      syncWatches(observations[1]?.tree, watchMaps[1] as Map<string, WatchMount>, useResource)
      expect(vi.getTimerCount()).toBeGreaterThan(0)
      vi.advanceTimersByTime(300)
      await settle()
      expect(vi.getTimerCount()).toBe(0)
      updated.destroy()
      observations[1]?.destroy()
      one.destroy()
      two.destroy()
    } finally {
      vi.useRealTimers()
    }
  })

  it('falls back to native refresh when directory delivery is unavailable', async () => {
    vi.useFakeTimers()
    try {
      const activeRow = row('add-auth', 'in-progress', 1, 2, EMPTY_PRESENCE)
      const createdRow = row('new-change', 'no-tasks')
      let family: ChangeRow[] = [activeRow]
      const fetchMock = vi.fn(async () =>
        response({
          changes: family,
          archived: [],
          counts: { active: family.length, archived: 0, capabilities: 0 },
          workspace: 'w',
          version: 1,
        }),
      )
      vi.stubGlobal('fetch', fetchMock)
      const tab = fakeTab(ROOT_ADDRESS)
      const body = mount(RootBody as never, rootBodyProps({ tab: tab.tab }) as never)
      body.render()
      await settle()
      body.render()
      const mounted = mount(ChangeListObservation as never, observationOf(body.tree).props as never)
      mounted.render()
      const watches = new Map<string, WatchMount>()
      syncWatches(mounted.tree, watches, (): ResourceFacts => ({ status: 'none' }))
      expect(vi.getTimerCount()).toBe(0)
      family = [activeRow, createdRow]
      // No directory event arrives; the native Refresh still checks the source.
      tab.commands[0]?.refresh?.()
      await settle()
      body.render()
      expect(textOf(RootView(viewProps(body.tree, RootView) as never))).toContain('new-change')
      destroyWatches(watches)
      mounted.destroy()
      body.destroy()
    } finally {
      vi.useRealTimers()
    }
  })

  it('ends the observation when Changes is left and reconciles once on return', async () => {
    vi.useFakeTimers()
    try {
      const activeRow = row('add-auth', 'in-progress', 1, 2, EMPTY_PRESENCE, {
        deltaCapabilities: ['auth'],
      })
      const fetchMock = vi.fn(async () =>
        response({
          changes: [activeRow],
          archived: [],
          counts: { active: 1, archived: 0, capabilities: 0 },
        }),
      )
      vi.stubGlobal('fetch', fetchMock)
      const body = mount(RootBody as never, rootBodyProps() as never)
      body.render()
      await settle()
      body.render()
      expect(fetchMock).toHaveBeenCalledTimes(1)
      const mounted = mount(ChangeListObservation as never, observationOf(body.tree).props as never)
      mounted.render()
      const watches = new Map<string, WatchMount>()
      syncWatches(mounted.tree, watches, liveV1)
      expect(vi.getTimerCount()).toBe(1)
      // Let the first post-subscription check confirm the observed versions.
      vi.advanceTimersByTime(300)
      await settle()
      body.render()
      expect(fetchMock).toHaveBeenCalledTimes(2)
      const leave = (segment: string): void => {
        ;(
          segmented(RootView(viewProps(body.tree, RootView) as never)).props.onChange as (
            next: string,
          ) => void
        )(segment)
        body.render()
      }
      leave('archive')
      expect(nodes(body.tree).some((node) => node.type === ChangeListObservation)).toBe(false)
      // Leaving Changes unmounts the observation: its pending debounce is cancelled.
      mounted.destroy()
      expect(vi.getTimerCount()).toBe(0)
      vi.advanceTimersByTime(300)
      await settle()
      // Opening Archive loaded its cards; the list itself was not re-read.
      expect(fetchMock).toHaveBeenCalledTimes(3)
      // Returning with matching remembered versions proves continuity: no check.
      leave('changes')
      const again = mount(ChangeListObservation as never, observationOf(body.tree).props as never)
      again.render()
      const returned = new Map<string, WatchMount>()
      syncWatches(again.tree, returned, liveV1)
      expect(vi.getTimerCount()).toBe(0)
      await settle()
      expect(fetchMock).toHaveBeenCalledTimes(3)
      // A membership directory that moved while the view was away rechecks once.
      const changesDirectory = fileAddress('s1', 'openspec/changes')
      const bumped = (address: string): ResourceFacts =>
        address === changesDirectory ? { status: 'live', value: { version: 'v2' } } : liveV1()
      syncWatches(again.tree, returned, bumped)
      expect(vi.getTimerCount()).toBe(1)
      vi.advanceTimersByTime(300)
      await settle()
      body.render()
      expect(fetchMock).toHaveBeenCalledTimes(4)
      expect(vi.getTimerCount()).toBe(0)
      again.destroy()
      body.destroy()
    } finally {
      vi.useRealTimers()
    }
  })

  it('disposes the change-list observation and its subscriptions with the body', async () => {
    vi.useFakeTimers()
    try {
      const activeRow = row('add-auth', 'in-progress', 1, 2, EMPTY_PRESENCE, {
        deltaCapabilities: ['auth'],
      })
      const fetchMock = vi.fn(async () =>
        response({
          changes: [activeRow],
          archived: [],
          counts: { active: 1, archived: 0, capabilities: 0 },
        }),
      )
      vi.stubGlobal('fetch', fetchMock)
      const body = mount(RootBody as never, rootBodyProps() as never)
      body.render()
      await settle()
      body.render()
      const subscribed = new Set<string>()
      const observed: string[] = []
      const useResource = (address: string): ResourceFacts => {
        observed.push(address)
        registerEffect(() => {
          subscribed.add(address)
          return () => {
            subscribed.delete(address)
          }
        }, [address])
        return { status: 'live', value: { version: 'v1' } }
      }
      const mounted = mount(ChangeListObservation as never, observationOf(body.tree).props as never)
      mounted.render()
      const watches = new Map<string, WatchMount>()
      syncWatches(mounted.tree, watches, useResource, mounted)
      const expected = [
        ...changeListWatchAddresses('s1', [activeRow]),
        ...changeListDirectoryAddresses('s1', [activeRow]),
      ]
      expect([...subscribed].sort()).toEqual([...expected].sort())
      expect(vi.getTimerCount()).toBe(1)
      const captured = watchesOf(mounted.tree).map((element) => element.props)
      body.destroy()
      mounted.destroy()
      expect(subscribed.size).toBe(0)
      expect(vi.getTimerCount()).toBe(0)
      for (const props of captured) {
        ;(props.change as () => void)()
        ;(props.settle as (address: string, observable: boolean) => void)(
          props.address as string,
          true,
        )
      }
      expect(vi.getTimerCount()).toBe(0)
      vi.advanceTimersByTime(300)
      expect(fetchMock).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('settles the first observation, then reports changes, absences, and appearances', () => {
    const address = 'dsh-resource://file/session/s1/openspec/changes/add-auth/tasks.md'
    let file: ResourceFacts = { status: 'live', value: { version: 'v1' } }
    const settled = vi.fn()
    const changed = vi.fn()
    const watch = mount(
      FileWatch as never,
      {
        address,
        useResource: () => file,
        settle: settled,
        change: changed,
      } as never,
    )
    watch.render()
    expect(settled).toHaveBeenCalledTimes(1)
    expect(settled).toHaveBeenCalledWith(address, true, false)
    expect(changed).not.toHaveBeenCalled()
    watch.render()
    expect(settled).toHaveBeenCalledTimes(1)
    expect(changed).not.toHaveBeenCalled()
    file = { status: 'live', value: { version: 'v2' } }
    watch.render()
    expect(changed).toHaveBeenCalledTimes(1)
    file = { status: 'failed' }
    watch.render()
    expect(changed).toHaveBeenCalledTimes(2)
    file = { status: 'live', value: { version: 'v2' } }
    watch.render()
    expect(changed).toHaveBeenCalledTimes(3)
    watch.destroy()
  })

  it('settles a missing file as not observable and reports its appearance', () => {
    const address = 'dsh-resource://file/session/s1/openspec/changes/add-auth/design.md'
    let file: ResourceFacts = { status: 'failed' }
    const settled = vi.fn()
    const changed = vi.fn()
    const watch = mount(
      FileWatch as never,
      { address, useResource: () => file, settle: settled, change: changed } as never,
    )
    watch.render()
    expect(settled).toHaveBeenCalledWith(address, false, false)
    expect(changed).not.toHaveBeenCalled()
    file = { status: 'live', value: { version: 'v1' } }
    watch.render()
    expect(changed).toHaveBeenCalledTimes(1)
    watch.destroy()
  })

  it('settles a provider-absent file without reporting a change', () => {
    const settled = vi.fn()
    const changed = vi.fn()
    const watch = mount(
      FileWatch as never,
      {
        address: 'dsh-resource://file/session/s1/openspec/specs/auth/spec.md',
        useResource: (): ResourceFacts => ({ status: 'none' }),
        settle: settled,
        change: changed,
      } as never,
    )
    watch.render()
    watch.render()
    expect(settled).toHaveBeenCalledTimes(1)
    expect(settled.mock.calls[0]?.[1]).toBe(false)
    expect(changed).not.toHaveBeenCalled()
    watch.destroy()
  })

  it('schedules one reconciliation read after all first reports and not again for unchanged versions', async () => {
    vi.useFakeTimers()
    try {
      const fetchMock = vi.fn(async () => response({ change: NO_DELTAS }))
      vi.stubGlobal('fetch', fetchMock)
      const body = mount(ChangeBody as never, changeProps() as never)
      body.render()
      await settle()
      body.render()
      expect(fetchMock).toHaveBeenCalledTimes(1)
      const watches = new Map<string, WatchMount>()
      syncWatches(body.tree, watches, liveV1)
      expect(vi.getTimerCount()).toBe(1)
      vi.advanceTimersByTime(300)
      await settle()
      body.render()
      expect(fetchMock).toHaveBeenCalledTimes(2)
      expect(vi.getTimerCount()).toBe(0)
      syncWatches(body.tree, watches, liveV1)
      expect(vi.getTimerCount()).toBe(0)
      expect(fetchMock).toHaveBeenCalledTimes(2)
      destroyWatches(watches)
      body.destroy()
    } finally {
      vi.useRealTimers()
    }
  })

  it('collapses staggered first reports into exactly one reconciliation read', async () => {
    vi.useFakeTimers()
    try {
      const fetchMock = vi.fn(async () => response({ change: NO_DELTAS }))
      vi.stubGlobal('fetch', fetchMock)
      const body = mount(ChangeBody as never, changeProps() as never)
      body.render()
      await settle()
      body.render()
      expect(fetchMock).toHaveBeenCalledTimes(1)
      const addresses = watchesOf(body.tree).map((node) => node.props.address as string)
      expect(addresses).toHaveLength(8)
      const watches = new Map<string, WatchMount>()

      // Every address but the last settles without a check: the batch is open.
      for (const address of addresses.slice(0, -1)) {
        mountWatch(watchElement(body.tree, address), watches, liveV1)
        expect(vi.getTimerCount()).toBe(0)
        vi.advanceTimersByTime(300)
        await settle()
        body.render()
        expect(fetchMock).toHaveBeenCalledTimes(1)
        expect(vi.getTimerCount()).toBe(0)
      }

      mountWatch(watchElement(body.tree, addresses.at(-1) as string), watches, liveV1)
      expect(vi.getTimerCount()).toBe(1)
      vi.advanceTimersByTime(300)
      await settle()
      body.render()
      expect(fetchMock).toHaveBeenCalledTimes(2)
      expect(vi.getTimerCount()).toBe(0)

      syncWatches(body.tree, watches, liveV1)
      expect(vi.getTimerCount()).toBe(0)
      expect(fetchMock).toHaveBeenCalledTimes(2)
      destroyWatches(watches)
      body.destroy()
    } finally {
      vi.useRealTimers()
    }
  })

  it('re-reads when the file changes before its first observation', async () => {
    vi.useFakeTimers()
    try {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(response({ change: FULL }))
        .mockResolvedValueOnce(response({ change: LATER }))
      vi.stubGlobal('fetch', fetchMock)
      const body = mount(ChangeBody as never, changeProps() as never)
      body.render()
      await settle()
      body.render()
      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(viewProps(body.tree, ChangeView).change).toEqual(FULL)
      const watches = new Map<string, WatchMount>()
      syncWatches(
        body.tree,
        watches,
        (): ResourceFacts => ({
          status: 'live',
          value: { version: 'v-b' },
        }),
      )
      expect(vi.getTimerCount()).toBe(1)
      vi.advanceTimersByTime(300)
      await settle()
      body.render()
      expect(fetchMock).toHaveBeenCalledTimes(2)
      const change = viewProps(body.tree, ChangeView).change as ChangeDetail
      expect(change.artifacts.proposal).toBe('# Why, revised')
      syncWatches(
        body.tree,
        watches,
        (): ResourceFacts => ({
          status: 'live',
          value: { version: 'v-b' },
        }),
      )
      expect(vi.getTimerCount()).toBe(0)
      expect(fetchMock).toHaveBeenCalledTimes(2)
      destroyWatches(watches)
      body.destroy()
    } finally {
      vi.useRealTimers()
    }
  })

  it('re-reads once after a live version bump and only then', async () => {
    vi.useFakeTimers()
    try {
      const fetchMock = vi.fn(async () => response({ change: NO_DELTAS }))
      vi.stubGlobal('fetch', fetchMock)
      const body = mount(ChangeBody as never, changeProps() as never)
      body.render()
      await settle()
      body.render()
      expect(fetchMock).toHaveBeenCalledTimes(1)
      const bumped = watchesOf(body.tree)[0]?.props.address
      if (typeof bumped !== 'string') throw new Error('bump address missing')
      let version = 'v1'
      const useResource = (address: string): ResourceFacts => ({
        status: 'live',
        value: { version: address === bumped ? version : 'v1' },
      })
      const watches = new Map<string, WatchMount>()
      syncWatches(body.tree, watches, useResource)
      expect(vi.getTimerCount()).toBe(1)
      vi.advanceTimersByTime(300)
      await settle()
      body.render()
      expect(fetchMock).toHaveBeenCalledTimes(2)
      expect(vi.getTimerCount()).toBe(0)
      version = 'v2'
      syncWatches(body.tree, watches, useResource)
      expect(vi.getTimerCount()).toBe(1)
      vi.advanceTimersByTime(300)
      await settle()
      body.render()
      expect(fetchMock).toHaveBeenCalledTimes(3)
      expect(vi.getTimerCount()).toBe(0)
      syncWatches(body.tree, watches, useResource)
      expect(vi.getTimerCount()).toBe(0)
      expect(fetchMock).toHaveBeenCalledTimes(3)
      destroyWatches(watches)
      body.destroy()
    } finally {
      vi.useRealTimers()
    }
  })

  it('debounces normal changes into one re-read and clears the timer on unmount', async () => {
    vi.useFakeTimers()
    try {
      const fetchMock = vi.fn(async () => response({ change: NO_DELTAS }))
      vi.stubGlobal('fetch', fetchMock)
      const body = mount(ChangeBody as never, changeProps() as never)
      body.render()
      await settle()
      body.render()
      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(vi.getTimerCount()).toBe(0)
      const changes = watchesOf(body.tree).map((element) => element.props.change)
      ;(changes[0] as () => void)()
      ;(changes[1] as () => void)()
      expect(vi.getTimerCount()).toBe(1)
      vi.advanceTimersByTime(299)
      await settle()
      body.render()
      expect(fetchMock).toHaveBeenCalledTimes(1)
      vi.advanceTimersByTime(1)
      await settle()
      body.render()
      expect(fetchMock).toHaveBeenCalledTimes(2)
      expect(vi.getTimerCount()).toBe(0)
      ;(changes[0] as () => void)()
      expect(vi.getTimerCount()).toBe(1)
      body.destroy()
      expect(vi.getTimerCount()).toBe(0)
      vi.advanceTimersByTime(300)
      expect(fetchMock).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('rechecks a saved file when unmount cancels the pending debounce before reconciliation', async () => {
    vi.useFakeTimers()
    try {
      let saved = false
      const fetchMock = vi.fn(async (url: string) => {
        const target = String(url)
        const fresh = saved && target.includes('fresh=1') && !target.includes('observe=')
        const change: ChangeDetail = {
          ...FULL,
          artifacts: { ...FULL.artifacts, proposal: fresh ? '# Why saved' : '# Why' },
          version: fresh ? 1 : 0,
        }
        return response({ change, workspace: 'w', version: fresh ? 1 : 0 })
      })
      vi.stubGlobal('fetch', fetchMock)
      const proposalAddress = fileAddress('s1', 'openspec/changes/add-auth/proposal.md')
      const body = mount(ChangeBody as never, changeProps() as never)
      body.render()
      await settle()
      body.render()
      let file: ResourceFacts = { status: 'live', value: { version: 'v1' } }
      const useResource = (address: string): ResourceFacts =>
        address === proposalAddress ? file : liveV1()
      const watches = new Map<string, WatchMount>()
      syncWatches(body.tree, watches, useResource)
      expect(vi.getTimerCount()).toBe(1)
      vi.advanceTimersByTime(300)
      await settle()
      body.render()
      const settledReads = fetchMock.mock.calls.length

      // The save bumps the live version; the view closes before the 300 ms debounce.
      saved = true
      file = { status: 'live', value: { version: 'v2' } }
      syncWatches(body.tree, watches, useResource)
      expect(vi.getTimerCount()).toBeGreaterThan(0)
      destroyWatches(watches)
      body.destroy()
      expect(vi.getTimerCount()).toBe(0)
      vi.advanceTimersByTime(300)
      await settle()
      expect(fetchMock.mock.calls.length).toBe(settledReads)

      // Reopening may paint the remembered pre-save text, but continuity is unproven:
      // one post-subscription check fetches the saved version.
      const reopened = mount(ChangeBody as never, changeProps() as never)
      reopened.render()
      await settle()
      reopened.render()
      const watchesAgain = new Map<string, WatchMount>()
      syncWatches(reopened.tree, watchesAgain, useResource)
      expect(vi.getTimerCount()).toBeGreaterThan(0)
      vi.advanceTimersByTime(300)
      await settle()
      reopened.render()
      await settle()
      reopened.render()
      expect((viewProps(reopened.tree, ChangeView).change as ChangeDetail).artifacts.proposal).toBe(
        '# Why saved',
      )
      expect(
        fetchMock.mock.calls.some(([url]) => {
          const target = String(url)
          return target.includes('fresh=1') && !target.includes('observe=')
        }),
      ).toBe(true)
      destroyWatches(watchesAgain)
      reopened.destroy()
    } finally {
      vi.useRealTimers()
    }
  })

  it('clears an open change when a vanished file reveals another page archived it', async () => {
    vi.useFakeTimers()
    try {
      let archivedElsewhere = false
      const fetchMock = vi.fn(async (url: string) => {
        const target = String(url)
        if (archivedElsewhere && target.includes('name=add-auth')) {
          return response(
            {
              error: 'The change "add-auth" is not reported for this workspace.',
              code: 'absent',
            },
            false,
            400,
          )
        }
        return response({ change: { ...COMPLETE, version: 0 }, workspace: 'w', version: 0 })
      })
      vi.stubGlobal('fetch', fetchMock)
      const body = mount(ChangeBody as never, changeProps() as never)
      body.render()
      await settle()
      body.render()
      expect(nodes(body.tree).some((node) => node.type === ChangeView)).toBe(true)

      // Another browser profile archives the change; this page receives no
      // invalidation notice, only the disappearance of its observed file.
      archivedElsewhere = true
      const proposalAddress = fileAddress('s1', 'openspec/changes/add-auth/proposal.md')
      const listing = watchesOf(body.tree).find((node) => node.props.address === proposalAddress)
      if (listing === undefined) throw new Error('proposal watch missing')
      ;(listing.props.change as (version?: string, previous?: string) => void)(undefined, 'v1')
      vi.advanceTimersByTime(300)
      await settle()
      body.render()
      await settle()
      body.render()
      expect(nodes(body.tree).some((node) => node.type === ChangeView)).toBe(false)
      expect(textOf(body.tree)).toContain('not reported for this workspace')
      expect(buttonByText(body.tree, 'Retry')).toBeDefined()
      expect(
        fetchMock.mock.calls.some(([url]) => {
          const target = new URL(String(url), 'http://host')
          const observe = target.searchParams.get('observe')
          return (
            target.searchParams.get('fresh') === '1' &&
            observe !== null &&
            observe.includes('@absent:v1') &&
            !observe.includes('openspec/changes') &&
            !observe.includes('proposal.md')
          )
        }),
      ).toBe(true)
      body.destroy()
    } finally {
      vi.useRealTimers()
    }
  })

  it('rechecks membership when subscriptions fail after another session archived the change', async () => {
    vi.useFakeTimers()
    try {
      let archivedElsewhere = false
      const fetchMock = vi.fn(async (url: string) => {
        const target = String(url)
        if (archivedElsewhere && target.includes('name=add-auth')) {
          return response(
            {
              error: 'The change "add-auth" is not reported for this workspace.',
              code: 'absent',
            },
            false,
            400,
          )
        }
        return response({ change: { ...COMPLETE, version: 0 }, workspace: 'w', version: 0 })
      })
      vi.stubGlobal('fetch', fetchMock)
      const body = mount(ChangeBody as never, changeProps() as never)
      body.render()
      await settle()
      body.render()
      expect(nodes(body.tree).some((node) => node.type === ChangeView)).toBe(true)
      const watches = new Map<string, WatchMount>()
      let status: ResourceFacts = { status: 'loading' }
      syncWatches(body.tree, watches, () => status)
      expect(vi.getTimerCount()).toBe(0)

      // The archive lands between the first read and subscription readiness.
      archivedElsewhere = true
      status = { status: 'failed' }
      syncWatches(body.tree, watches, () => status)
      expect(vi.getTimerCount()).toBe(1)
      vi.advanceTimersByTime(300)
      await settle()
      body.render()
      await settle()
      body.render()
      expect(nodes(body.tree).some((node) => node.type === ChangeView)).toBe(false)
      expect(textOf(body.tree)).toContain('not reported for this workspace')
      expect(buttonByText(body.tree, 'Retry')).toBeDefined()
      destroyWatches(watches)
      body.destroy()
    } finally {
      vi.useRealTimers()
    }
  })

  it('rechecks a saved capability when unmount cancels its first subscription check', async () => {
    vi.useFakeTimers()
    try {
      const fetchMock = vi.fn(async (url: string) => {
        const target = String(url)
        const fresh = target.includes('fresh=1') && !target.includes('observe=')
        return response({
          capability: {
            id: 'auth',
            requirementCount: 0,
            body: fresh ? '# B body' : '# A body',
            modified: '2026-11-05T14:03:00',
          },
          workspace: 'w',
          version: fresh ? 1 : 0,
        })
      })
      vi.stubGlobal('fetch', fetchMock)
      const props = {
        tab: fakeTab(capabilityAddress('auth')).tab,
        id: 'auth',
        sessionId: 's1',
        t,
        open: () => {},
      }
      const body = mount(CapabilityBody as never, props as never)
      body.render()
      await settle()
      body.render()
      const text = (): unknown =>
        typed(CapabilityView(viewProps(body.tree, CapabilityView) as never), 'MarkdownText')[0]
          ?.props.text
      expect(text()).toBe('# A body')
      const watchAddress = fileAddress('s1', 'openspec/specs/auth/spec.md')
      const file = (): ResourceFacts => ({ status: 'live', value: { version: 'v2' } })
      const mountWatch = (): Mounted<never> => {
        const element = watchesOf(body.tree).find((node) => node.props.address === watchAddress)
        if (element === undefined) throw new Error('capability watch missing')
        const watch = mount(FileWatch as never, { ...element.props, useResource: file } as never)
        watch.render()
        return watch
      }
      const firstWatch = mountWatch()
      expect(vi.getTimerCount()).toBe(1)
      // Closing before the first subscription check completes keeps no claimed continuity.
      firstWatch.destroy()
      body.destroy()
      expect(vi.getTimerCount()).toBe(0)
      vi.advanceTimersByTime(300)
      await settle()

      const reopened = mount(CapabilityBody as never, props as never)
      reopened.render()
      await settle()
      reopened.render()
      const element = watchesOf(reopened.tree).find((node) => node.props.address === watchAddress)
      if (element === undefined) throw new Error('capability watch missing after reopen')
      const secondWatch = mount(
        FileWatch as never,
        { ...element.props, useResource: file } as never,
      )
      secondWatch.render()
      expect(vi.getTimerCount()).toBe(1)
      vi.advanceTimersByTime(300)
      await settle()
      reopened.render()
      await settle()
      reopened.render()
      expect(
        typed(CapabilityView(viewProps(reopened.tree, CapabilityView) as never), 'MarkdownText')[0]
          ?.props.text,
      ).toBe('# B body')
      const forced = fetchMock.mock.calls
        .map(([url]) => new URL(String(url), 'http://host'))
        .filter((url) => url.searchParams.get('fresh') === '1' && !url.searchParams.has('observe'))
      expect(forced).toHaveLength(1)
      secondWatch.destroy()
      reopened.destroy()
    } finally {
      vi.useRealTimers()
    }
  })

  it('re-reads when a watched file appears after an observed absence', async () => {
    vi.useFakeTimers()
    try {
      const fetchMock = vi.fn(async () => response({ change: NO_DELTAS }))
      vi.stubGlobal('fetch', fetchMock)
      const body = mount(ChangeBody as never, changeProps() as never)
      body.render()
      await settle()
      body.render()
      expect(fetchMock).toHaveBeenCalledTimes(1)
      const element = watchesOf(body.tree)[0]
      if (element === undefined) throw new Error('watch missing')
      let file: ResourceFacts = { status: 'failed' }
      const watch = mount(
        FileWatch as never,
        { ...element.props, useResource: () => file } as never,
      )
      watch.render()
      expect(vi.getTimerCount()).toBe(0)
      file = { status: 'live', value: { version: 'v1' } }
      watch.render()
      expect(vi.getTimerCount()).toBe(1)
      vi.advanceTimersByTime(300)
      await settle()
      body.render()
      expect(fetchMock).toHaveBeenCalledTimes(2)
      watch.destroy()
      body.destroy()
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps a disappeared delta subscription mounted and re-reads when it returns', async () => {
    vi.useFakeTimers()
    try {
      const authOnly: ChangeDetail = {
        ...TWO_DELTAS,
        deltas: [AUTH_DELTA],
      }
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(response({ change: TWO_DELTAS }))
        .mockResolvedValueOnce(response({ change: authOnly }))
        .mockResolvedValueOnce(response({ change: TWO_DELTAS }))
      vi.stubGlobal('fetch', fetchMock)
      const body = mount(ChangeBody as never, changeProps() as never)
      body.render()
      await settle()
      body.render()
      expect(fetchMock).toHaveBeenCalledTimes(1)
      const billingAddress = fileAddress('s1', 'openspec/changes/add-auth/specs/billing/spec.md')
      const initial = watchesOf(body.tree).find((watch) => watch.props.address === billingAddress)
      if (initial === undefined) throw new Error('billing watch missing')
      let file: ResourceFacts = { status: 'live', value: { version: 'v1' } }
      const watch = mount(
        FileWatch as never,
        { ...initial.props, useResource: () => file } as never,
      )
      const rerenderWatch = (): void => {
        const current = watchesOf(body.tree).find(
          (candidate) => candidate.props.address === billingAddress,
        )
        if (current === undefined) throw new Error('billing watch unmounted')
        watch.render({ ...current.props, useResource: () => file } as never)
      }

      watch.render()
      expect(vi.getTimerCount()).toBe(0)

      file = { status: 'failed' }
      rerenderWatch()
      expect(vi.getTimerCount()).toBe(1)
      vi.advanceTimersByTime(300)
      body.render()
      // The re-read keeps every discovered delta subscribed.
      expect(
        watchesOf(body.tree).some((candidate) => candidate.props.address === billingAddress),
      ).toBe(true)
      await settle()
      body.render()
      expect(fetchMock).toHaveBeenCalledTimes(2)
      expect(vi.getTimerCount()).toBe(0)
      expect(
        watchesOf(body.tree).some((candidate) => candidate.props.address === billingAddress),
      ).toBe(true)

      file = { status: 'live', value: { version: 'v2' } }
      rerenderWatch()
      expect(vi.getTimerCount()).toBe(1)
      vi.advanceTimersByTime(300)
      await settle()
      body.render()
      expect(fetchMock).toHaveBeenCalledTimes(3)

      file = { status: 'live', value: { version: 'v3' } }
      rerenderWatch()
      expect(vi.getTimerCount()).toBe(1)
      body.destroy()
      expect(vi.getTimerCount()).toBe(0)
      vi.advanceTimersByTime(300)
      expect(fetchMock).toHaveBeenCalledTimes(3)
      watch.destroy()
    } finally {
      vi.useRealTimers()
    }
  })

  it('updates the capability body after its spec file changes', async () => {
    vi.useFakeTimers()
    try {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(
          response({
            capability: {
              id: 'auth',
              requirementCount: 2,
              body: '# a',
              modified: '2026-11-05T14:03:00',
            },
          }),
        )
        .mockResolvedValueOnce(
          response({
            capability: {
              id: 'auth',
              requirementCount: 2,
              body: '# a2',
              modified: '2026-11-05T15:20:00',
            },
          }),
        )
      vi.stubGlobal('fetch', fetchMock)
      const body = mount(
        CapabilityBody as never,
        {
          tab: fakeTab(capabilityAddress('auth')).tab,
          id: 'auth',
          sessionId: 's1',
          t,
          open: () => {},
        } as never,
      )
      body.render()
      await settle()
      body.render()
      expect(fetchMock).toHaveBeenCalledTimes(1)
      const element = watchesOf(body.tree)[0]
      if (element === undefined) throw new Error('watch missing')
      expect(element.props.address).toBe(fileAddress('s1', 'openspec/specs/auth/spec.md'))
      ;(element.props.change as () => void)()
      expect(vi.getTimerCount()).toBe(1)
      vi.advanceTimersByTime(300)
      await settle()
      body.render()
      expect(fetchMock).toHaveBeenCalledTimes(2)
      const capability = viewProps(body.tree, CapabilityView).capability as CapabilityDetail
      expect(capability.body).toBe('# a2')
      expect(capability.modified).toBe('2026-11-05T15:20:00')
      body.destroy()
    } finally {
      vi.useRealTimers()
    }
  })

  it('disposes every file subscription and its bookkeeping with the body', async () => {
    vi.useFakeTimers()
    try {
      const fetchMock = vi.fn(async () => response({ change: TWO_DELTAS }))
      vi.stubGlobal('fetch', fetchMock)
      const observed: string[] = []
      const subscribed = new Set<string>()
      const disposals = new Map<string, number>()
      const useResource = (address: string): ResourceFacts => {
        observed.push(address)
        registerEffect(() => {
          subscribed.add(address)
          return () => {
            subscribed.delete(address)
            disposals.set(address, (disposals.get(address) ?? 0) + 1)
          }
        }, [address])
        return { status: 'live', value: { version: 'v1' } }
      }
      const body = mount(ChangeBody as never, changeProps() as never)
      body.render()
      await settle()
      body.render()
      const expected = [
        'openspec/changes/add-auth/proposal.md',
        'openspec/changes/add-auth/design.md',
        'openspec/changes/add-auth/tasks.md',
        'openspec/changes/add-auth/reviews/spec-review.md',
        'openspec/changes/add-auth/reviews/integration-review.md',
        'openspec/changes/add-auth/reviews',
        'openspec/changes/add-auth/design/approved',
        'openspec/changes/add-auth/specs/auth/spec.md',
        'openspec/changes/add-auth/specs/billing/spec.md',
        'openspec/changes/add-auth/specs',
      ].map((path) => fileAddress('s1', path))
      const watches = new Map<string, WatchMount>()
      syncWatches(body.tree, watches, useResource, body)
      expect([...subscribed].sort()).toEqual([...expected].sort())
      expect(vi.getTimerCount()).toBe(1)
      const captured = watchesOf(body.tree).map((element) => element.props)
      const observedBefore = observed.length

      // One tree destroy: the body's cleanups run, then its adopted watch
      // children unmount and release their subscriptions.
      body.destroy()

      expect(subscribed.size).toBe(0)
      for (const address of expected) expect(disposals.get(address)).toBe(1)
      expect(vi.getTimerCount()).toBe(0)
      for (const props of captured) {
        ;(props.change as () => void)()
        ;(props.settle as (address: string, observable: boolean) => void)(
          props.address as string,
          true,
        )
      }
      expect(vi.getTimerCount()).toBe(0)
      vi.advanceTimersByTime(300)
      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(subscribed.size).toBe(0)
      expect(observed).toHaveLength(observedBefore)
    } finally {
      vi.useRealTimers()
    }
  })

  it('advances the relative last-updated fact after a live re-read', async () => {
    vi.useFakeTimers()
    try {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(response({ change: FULL }))
        .mockResolvedValueOnce(response({ change: LATER }))
      vi.stubGlobal('fetch', fetchMock)
      const body = mount(ChangeBody as never, changeProps() as never)
      body.render()
      await settle()
      body.render()
      const now = NOW
      const before = viewProps(body.tree, ChangeView)
      expect(textOf(ChangeView({ ...before, now } as never))).toContain('updated 2h ago')
      const element = watchesOf(body.tree)[0]
      if (element === undefined) throw new Error('watch missing')
      ;(element.props.change as () => void)()
      vi.advanceTimersByTime(300)
      await settle()
      body.render()
      const after = viewProps(body.tree, ChangeView)
      expect(textOf(ChangeView({ ...after, now } as never))).toContain('updated 1h ago')
      body.destroy()
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps native refresh and visibility re-reads on a host without the provider', async () => {
    const fetchMock = vi.fn(async () => response({ change: FULL }))
    vi.stubGlobal('fetch', fetchMock)
    const fake = fakeTab(changeAddress('add-auth'))
    const useResource = (): ResourceFacts => ({ status: 'none' })
    const props = { ...changeProps(), tab: fake.tab, useResource }
    const body = mount(ChangeBody as never, props as never)
    body.render()
    await settle()
    body.render()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(nodes(body.tree).some((node) => node.type === ChangeView)).toBe(true)
    expect(watchesOf(body.tree).every((watch) => watch.props.useResource === useResource)).toBe(
      true,
    )
    fake.commands[0]?.refresh?.()
    await settle()
    body.render()
    expect(fetchMock).toHaveBeenCalledTimes(2)
    body.render({ ...props, tab: { ...fake.tab, visible: false } } as never)
    body.render({ ...props, tab: { ...fake.tab, visible: true } } as never)
    await settle()
    body.render()
    expect(fetchMock).toHaveBeenCalledTimes(3)
    body.destroy()
  })

  it('skips the source check on a continuous return, rechecks after a gap, and verifies on manual Refresh', async () => {
    vi.useFakeTimers()
    try {
      const fetchMock = vi.fn(async (_url: string) =>
        response({ change: FULL, workspace: 'w', version: 0 }),
      )
      vi.stubGlobal('fetch', fetchMock)
      const fake = fakeTab(changeAddress('add-auth'))
      const props = changeProps({ tab: fake.tab, useResource: liveV1 })
      const body = mount(ChangeBody as never, props as never)
      body.render()
      await settle()
      body.render()
      expect(fetchMock).toHaveBeenCalledTimes(1)
      const watches = new Map<string, WatchMount>()
      syncWatches(body.tree, watches, liveV1, body)
      // The first observation settles without proven continuity: one reconcile.
      vi.advanceTimersByTime(300)
      await settle()
      body.render()
      expect(fetchMock).toHaveBeenCalledTimes(2)

      // Returning to a continuously observed view with matching versions runs no CLI check.
      body.render({ ...props, tab: { ...fake.tab, visible: false } } as never)
      body.render({ ...props, tab: { ...fake.tab, visible: true } } as never)
      await settle()
      body.render()
      expect(fetchMock).toHaveBeenCalledTimes(2)

      // Manual Refresh still verifies the source.
      fake.commands[0]?.refresh?.()
      await settle()
      body.render()
      expect(fetchMock).toHaveBeenCalledTimes(3)
      expect(String(fetchMock.mock.calls[2]?.[0])).toContain('fresh=1')

      // Losing observation while hidden makes the return recheck its source.
      body.render({ ...props, tab: { ...fake.tab, visible: false } } as never)
      const lost = (): ResourceFacts => ({ status: 'none' })
      syncWatches(body.tree, watches, lost, body)
      body.render({ ...props, useResource: lost, tab: { ...fake.tab, visible: true } } as never)
      await settle()
      body.render()
      expect(fetchMock.mock.calls.length).toBe(4)
      expect(String(fetchMock.mock.calls[3]?.[0])).toContain('fresh=1')
      destroyWatches(watches)
      body.destroy()
    } finally {
      vi.useRealTimers()
    }
  })

  it('skips the list source check on a continuous return and rechecks after a gap', async () => {
    vi.useFakeTimers()
    try {
      const activeRow = row('add-auth', 'in-progress', 1, 2, EMPTY_PRESENCE, {
        deltaCapabilities: ['auth'],
      })
      const fetchMock = vi.fn(async (_url: string) =>
        response({
          changes: [activeRow],
          archived: [],
          counts: { active: 1, archived: 0, capabilities: 0 },
          pending: [],
          workspace: 'w',
          version: 0,
        }),
      )
      vi.stubGlobal('fetch', fetchMock)
      const tab = fakeTab(ROOT_ADDRESS)
      const props = rootBodyProps({ tab: tab.tab })
      const body = mount(RootBody as never, props as never)
      body.render()
      await settle()
      body.render()
      expect(fetchMock).toHaveBeenCalledTimes(1)
      const obs = mount(ChangeListObservation as never, observationOf(body.tree).props as never)
      obs.render()
      const watches = new Map<string, WatchMount>()
      syncWatches(obs.tree, watches, liveV1, body)
      vi.advanceTimersByTime(300)
      await settle()
      body.render()
      expect(fetchMock).toHaveBeenCalledTimes(2)

      body.render({ ...props, tab: { ...tab.tab, visible: false } } as never)
      body.render({ ...props, tab: { ...tab.tab, visible: true } } as never)
      await settle()
      expect(fetchMock).toHaveBeenCalledTimes(2)

      tab.commands[0]?.refresh?.()
      await settle()
      body.render()
      expect(fetchMock).toHaveBeenCalledTimes(3)

      body.render({ ...props, tab: { ...tab.tab, visible: false } } as never)
      const lost = (): ResourceFacts => ({ status: 'none' })
      syncWatches(obs.tree, watches, lost, body)
      body.render({ ...props, useResource: lost, tab: { ...tab.tab, visible: true } } as never)
      await settle()
      body.render()
      expect(fetchMock.mock.calls.length).toBe(4)
      expect(String(fetchMock.mock.calls[3]?.[0])).toContain('fresh=1')
      // The pending loss debounce was superseded by the visible-return check.
      vi.advanceTimersByTime(300)
      await settle()
      expect(fetchMock.mock.calls.length).toBe(4)
      destroyWatches(watches)
      obs.destroy()
      body.destroy()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('OpenSpec panel capability body', () => {
  it('keeps the capability body through a failed background read and recovers on Retry', async () => {
    let failing = false
    const fetchMock = vi.fn(async () =>
      failing
        ? response({ error: 'the capability read failed' }, false)
        : response({ capability: CAPABILITY }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const tab = fakeTab(capabilityAddress('auth'))
    const body = mount(
      CapabilityBody as never,
      { tab: tab.tab, id: 'auth', sessionId: 's1', t, open: () => {} } as never,
    )
    body.render()
    await settle()
    body.render()
    expect(nodes(body.tree).some((node) => node.type === CapabilityView)).toBe(true)

    failing = true
    tab.commands[0]?.refresh?.()
    await settle()
    body.render()
    // The accepted body stays; the failed verification states its cause.
    expect(nodes(body.tree).some((node) => node.type === CapabilityView)).toBe(true)
    expect(textOf(body.tree)).toContain('the capability read failed')
    expect(buttonByText(body.tree, 'Retry')).toBeDefined()

    failing = false
    click(buttonByText(body.tree, 'Retry') as Found)
    await settle()
    body.render()
    expect(textOf(body.tree)).not.toContain('the capability read failed')
    expect(nodes(body.tree).some((node) => node.type === CapabilityView)).toBe(true)
    body.destroy()
  })

  it('reads the capability and renders it', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        response({
          capability: {
            id: 'auth',
            requirementCount: 2,
            body: '# a',
            modified: '2026-11-05T14:03:00',
          },
        }),
      ),
    )
    const body = mount(
      CapabilityBody as never,
      {
        tab: fakeTab(capabilityAddress('auth')).tab,
        id: 'auth',
        sessionId: 's1',
        t,
        open: () => {},
      } as never,
    )
    body.render()
    await settle()
    body.render()
    const view = nodes(body.tree).find((node) => node.type === CapabilityView)
    expect(view).toBeDefined()
    body.destroy()
  })

  it('filters a capability with more than twelve requirements through the mounted body', async () => {
    const requirements = Array.from({ length: 13 }, (_value, index) => ({
      name: `Requirement ${String(index + 1)}`,
      text: `The system SHALL do step ${String(index + 1)}.`,
      scenarios: [],
    }))
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        response({
          capability: {
            ...CAPABILITY,
            requirementCount: 13,
            requirements,
          },
        }),
      ),
    )
    const body = mount(
      CapabilityBody as never,
      {
        tab: fakeTab(capabilityAddress('auth')).tab,
        id: 'auth',
        sessionId: 's1',
        t,
        open: () => {},
      } as never,
    )
    body.render()
    await settle()
    body.render()
    const view = (): ReactNode => CapabilityView(viewProps(body.tree, CapabilityView) as never)
    expect(typed(view(), 'Input')).toHaveLength(1)
    typeInto(inputOf(view()), 'Requirement 7')
    body.render()
    expect(textOf(view())).toContain('Requirement 7')
    expect(textOf(view())).not.toContain('Requirement 8')
    typeInto(inputOf(view()), 'zzz')
    body.render()
    expect(textOf(view())).toContain('No requirements match this filter.')
    body.destroy()
  })

  it('opens an archived change from the history section', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => response({ capability: CAPABILITY })),
    )
    const opened: string[] = []
    const body = mount(
      CapabilityBody as never,
      {
        tab: fakeTab(capabilityAddress('auth')).tab,
        id: 'auth',
        sessionId: 's1',
        t,
        open: (address: string) => opened.push(address),
      } as never,
    )
    body.render()
    await settle()
    body.render()
    ;(viewProps(body.tree, CapabilityView).onSection as (section: string) => void)('history')
    body.render()
    const view = CapabilityView(viewProps(body.tree, CapabilityView) as never)
    click(cardButtons(view)[0])
    expect(opened).toEqual([
      'dsh-resource://openspec/archive-change/2026-10-27-add-admin-indicator',
    ])
    body.destroy()
  })

  it('never moves another workspace’s spec data into a same-named capability', async () => {
    const aRequirement: Requirement = {
      name: 'A requirement',
      text: 'A workspace text.',
      scenarios: [],
    }
    const aHistory: HistoryEntry = {
      name: '2026-10-01-a-producer',
      date: '2026-10-01',
      completedTasks: 1,
      totalTasks: 1,
      commit: null,
    }
    let switched = false
    const aExtra = {
      purpose: 'A purpose.',
      requirements: [aRequirement],
      history: [aHistory],
      commit: null,
    }
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const target = String(url)
        if (target.includes('rest=1')) {
          return switched
            ? response({ error: 'the show read failed' }, false)
            : response({ extra: aExtra, workspace: 'A', version: 0 })
        }
        return response({
          capability: switched
            ? { id: 'auth', requirementCount: 1, body: '# B body', modified: '2026-10-02T00:00:00' }
            : {
                id: 'auth',
                requirementCount: 1,
                body: '# A body',
                modified: '2026-10-01T00:00:00',
              },
          pending: ['purpose', 'requirements', 'history', 'commit'],
          workspace: switched ? 'B' : 'A',
          version: switched ? 1 : 0,
        })
      }),
    )
    const tab = fakeTab(capabilityAddress('auth'))
    const body = mount(
      CapabilityBody as never,
      { tab: tab.tab, id: 'auth', sessionId: 's1', t, open: () => {} } as never,
    )
    const view = (): unknown => CapabilityView(viewProps(body.tree, CapabilityView) as never)
    body.render()
    await settle()
    body.render()
    expect(textOf(view())).toContain('A workspace text.')
    expect(textOf(view())).toContain('A purpose.')

    // The session's root moves to a workspace with a spec of the same name.
    switched = true
    tab.commands[0]?.refresh?.()
    await settle()
    body.render()
    await settle()
    body.render()
    // The successful fast read stored its own binding; the failed second stage
    // leaves the new body with no foreign requirements, purpose or history.
    const shown = viewProps(body.tree, CapabilityView).capability as CapabilityDetail
    expect(shown).toMatchObject({ body: '# B body', workspace: 'B' })
    expect(typed(view(), 'MarkdownText')[0]?.props.text).toBe('# B body')
    expect(textOf(view())).not.toContain('A workspace text.')
    expect(textOf(view())).not.toContain('A purpose.')
    expect(textOf(body.tree)).toContain('the show read failed')
    expect(buttonByText(body.tree, 'Retry')).toBeDefined()
    ;(viewProps(body.tree, CapabilityView).onSection as (next: string) => void)('history')
    body.render()
    expect(textOf(view())).toContain('No archived change produced this capability.')
    expect(textOf(view())).not.toContain('2026-10-01-a-producer')
    body.destroy()
  })

  it('shows the new accepted body when the file changed before the second stage fails', async () => {
    const history: HistoryEntry = {
      name: '2026-10-27-add-admin-indicator',
      date: '2026-10-27',
      completedTasks: 5,
      totalTasks: 5,
      commit: null,
    }
    let edited = false
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const target = String(url)
        if (target.includes('rest=1')) {
          return edited
            ? response({ error: 'the requirements read failed' }, false)
            : response({
                extra: {
                  purpose: 'Authenticate requests.',
                  requirements: [SIGN_IN],
                  history: [history],
                  commit: null,
                },
                workspace: 'w',
                version: 0,
              })
        }
        return response({
          capability: {
            id: 'auth',
            requirementCount: 1,
            body: edited
              ? '# auth\n\n### Requirement: Edited\n\nThe system SHALL use the new text.\n'
              : '# auth',
            modified: edited ? '2026-11-05T15:20:00' : '2026-11-05T14:03:00',
          },
          pending: ['purpose', 'requirements', 'history', 'commit'],
          workspace: 'w',
          version: edited ? 1 : 0,
        })
      }),
    )
    const tab = fakeTab(capabilityAddress('auth'))
    const body = mount(
      CapabilityBody as never,
      { tab: tab.tab, id: 'auth', sessionId: 's1', t, open: () => {} } as never,
    )
    const view = (): unknown => CapabilityView(viewProps(body.tree, CapabilityView) as never)
    body.render()
    await settle()
    body.render()
    expect(textOf(view())).toContain('Sign-in')
    expect(textOf(view())).toContain('2026-11-05')

    // The spec file changed: the new body and date paint even though the
    // second stage fails; old requirements never sit under the new date.
    edited = true
    tab.commands[0]?.refresh?.()
    await settle()
    body.render()
    await settle()
    body.render()
    expect(typed(view(), 'MarkdownText')[0]?.props.text).toContain('### Requirement: Edited')
    expect(textOf(view())).not.toContain('Sign-in')
    expect(textOf(view())).toContain('2026-11-05')
    expect(textOf(body.tree)).toContain('the requirements read failed')
    ;(viewProps(body.tree, CapabilityView).onSection as (next: string) => void)('history')
    body.render()
    expect(textOf(view())).toContain('2026-10-27-add-admin-indicator')
    body.destroy()
  })

  it('drops deferred requirements and purpose when a forced refresh moves the capability version', async () => {
    const newRequirement: Requirement = {
      name: 'New requirement',
      text: 'The system SHALL use the new path.',
      scenarios: [],
    }
    const heldRest = deferred<Response>()
    let refreshed = false
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const target = String(url)
        if (target.includes('rest=1')) {
          if (!refreshed) {
            return response({
              extra: {
                purpose: 'Old purpose.',
                requirements: [SIGN_IN],
                history: [],
                commit: null,
              },
              workspace: 'w',
              version: 0,
            })
          }
          return heldRest.promise
        }
        // The modification time is unchanged; only the workspace version moved.
        return response({
          capability: {
            id: 'auth',
            requirementCount: 1,
            body: refreshed
              ? '# auth\n\n### Requirement: New\n\nThe system SHALL use the new path.\n'
              : '# auth old',
            modified: '2026-10-01T00:00:00',
          },
          pending: ['purpose', 'requirements', 'history', 'commit'],
          workspace: 'w',
          version: refreshed ? 1 : 0,
        })
      }),
    )
    const tab = fakeTab(capabilityAddress('auth'))
    const body = mount(
      CapabilityBody as never,
      { tab: tab.tab, id: 'auth', sessionId: 's1', t, open: () => {} } as never,
    )
    const view = (): unknown => CapabilityView(viewProps(body.tree, CapabilityView) as never)
    body.render()
    await settle()
    body.render()
    expect(textOf(view())).toContain('Sign-in')
    expect(textOf(view())).toContain('Old purpose.')

    refreshed = true
    tab.commands[0]?.refresh?.()
    await settle()
    body.render()
    // The new body paints; the previous version's deferred requirements and
    // purpose do not survive under it while the new second stage is held.
    expect(typed(view(), 'MarkdownText')[0]?.props.text).toContain('use the new path')
    expect(textOf(view())).not.toContain('Sign-in')
    expect(textOf(view())).not.toContain('Old purpose.')

    heldRest.resolve(
      response({
        extra: {
          purpose: 'New purpose.',
          requirements: [newRequirement],
          history: [],
          commit: null,
        },
        workspace: 'w',
        version: 1,
      }),
    )
    await settle()
    body.render()
    expect(textOf(view())).toContain('New requirement')
    expect(textOf(view())).toContain('New purpose.')
    expect(textOf(view())).not.toContain('Sign-in')
    body.destroy()
  })

  it('never merges a second stage read for another binding', async () => {
    const aExtra = {
      purpose: 'A purpose.',
      requirements: [SIGN_IN],
      history: [],
      commit: null,
    }
    let switched = false
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const target = String(url)
        if (target.includes('rest=1'))
          return response({ extra: aExtra, workspace: 'A', version: 0 })
        return response({
          capability: switched
            ? { id: 'auth', requirementCount: 1, body: '# B body', modified: '2026-10-02T00:00:00' }
            : {
                id: 'auth',
                requirementCount: 1,
                body: '# A body',
                modified: '2026-10-01T00:00:00',
              },
          pending: ['purpose', 'requirements', 'history', 'commit'],
          workspace: switched ? 'B' : 'A',
          version: switched ? 1 : 0,
        })
      }),
    )
    const tab = fakeTab(capabilityAddress('auth'))
    const body = mount(
      CapabilityBody as never,
      { tab: tab.tab, id: 'auth', sessionId: 's1', t, open: () => {} } as never,
    )
    const view = (): unknown => CapabilityView(viewProps(body.tree, CapabilityView) as never)
    body.render()
    await settle()
    body.render()
    expect(textOf(view())).toContain('Sign-in')

    // The fresh header is B; the late second stage still describes A.
    switched = true
    tab.commands[0]?.refresh?.()
    await settle()
    body.render()
    await settle()
    body.render()
    expect(typed(view(), 'MarkdownText')[0]?.props.text).toBe('# B body')
    expect(textOf(view())).not.toContain('Sign-in')
    expect(textOf(view())).not.toContain('A purpose.')
    body.destroy()
  })

  it('clears the old root when the second stage read confirms another workspace', async () => {
    const fastA = deferred<Response>()
    const fastB = deferred<Response>()
    const restB = deferred<Response>()
    let fastCalls = 0
    let restCalls = 0
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        const target = String(url)
        if (target.includes('rest=1')) {
          restCalls += 1
          if (restCalls === 1) return restB.promise
          return Promise.resolve(
            response({
              extra: { purpose: 'B purpose.', requirements: [], history: [], commit: null },
              workspace: 'B',
              version: 0,
            }),
          )
        }
        fastCalls += 1
        if (fastCalls === 1) return fastA.promise
        if (fastCalls === 2) return fastB.promise
        return Promise.resolve(
          response({
            capability: {
              id: 'auth',
              requirementCount: 0,
              body: '# B body',
              modified: '2026-10-02T00:00:00',
            },
            pending: ['requirements', 'history', 'commit'],
            workspace: 'B',
            version: 0,
          }),
        )
      }),
    )
    const tab = fakeTab(capabilityAddress('auth'))
    const body = mount(
      CapabilityBody as never,
      { tab: tab.tab, id: 'auth', sessionId: 's1', t, open: () => {} } as never,
    )
    const view = (): unknown => CapabilityView(viewProps(body.tree, CapabilityView) as never)
    const bodyText = (): unknown => typed(view(), 'MarkdownText')[0]?.props.text
    body.render()
    await settle()
    body.render()
    fastA.resolve(
      response({
        capability: {
          id: 'auth',
          requirementCount: 0,
          body: '# A body',
          modified: '2026-10-01T00:00:00',
        },
        pending: ['requirements', 'history', 'commit'],
        workspace: 'A',
        version: 0,
      }),
    )
    await settle()
    body.render()
    expect(bodyText()).toBe('# A body')

    // The rest reply belongs to another root: A's Markdown must be gone before
    // the reload's own reply arrives.
    restB.resolve(
      response({
        extra: { purpose: 'B purpose.', requirements: [], history: [], commit: null },
        workspace: 'B',
        version: 0,
      }),
    )
    await settle()
    body.render()
    expect(textOf(body.tree)).toContain('Loading…')
    expect(textOf(body.tree)).not.toContain('# A body')

    fastB.resolve(
      response({
        capability: {
          id: 'auth',
          requirementCount: 0,
          body: '# B body',
          modified: '2026-10-02T00:00:00',
        },
        pending: ['requirements', 'history', 'commit'],
        workspace: 'B',
        version: 0,
      }),
    )
    await settle()
    body.render()
    await settle()
    body.render()
    expect(bodyText()).toBe('# B body')
    body.destroy()
  })
})

describe('OpenSpec panel visual contract', () => {
  it('renders a completion-percentage gutter separated from the body by a hairline', () => {
    const tree = RootView(
      rootProps({
        changes: {
          phase: 'ready',
          value: listOf([
            row(
              'add-auth',
              'in-progress',
              6,
              9,
              { proposal: true, design: true, tasks: true, specs: 2 },
              { phase: 'applying', requirementCount: 2 },
            ),
          ]),
        },
        now: NOW,
      }),
    )
    const card = cardButtons(tree)[0]
    if (card === undefined) throw new Error('card missing')
    const order = nodes(card)
    const gutter = order.find((node) => node.props.className === 'dsh-openspec-change-gutter')
    const body = order.find((node) => node.props.className === 'dsh-openspec-change-body')
    const nav = order.find((node) => node.props.className === 'dsh-openspec-change-nav')
    if (gutter === undefined || body === undefined || nav === undefined) {
      throw new Error('card layout missing')
    }
    expect(textOf(gutter)).toContain('66%')
    expect(textOf(gutter)).toContain('tasks')
    expect(textOf(gutter)).toContain('6/9 tasks')
    expect(
      nodes(gutter).some((node) => node.props.className === 'dsh-openspec-change-gutter-label'),
    ).toBe(false)
    const percent = nodes(gutter).find(
      (node) => node.props.className === 'dsh-openspec-change-percent',
    )
    expect(percent?.props.title).toBe('6/9 tasks')
    const srCount = nodes(gutter).find(
      (node) => node.props.className === 'dsh-openspec-visually-hidden',
    )
    expect(textOf(srCount)).toBe('6/9 tasks')
    expect(textOf(card)).toContain('add-auth')
    expect(textOf(card)).not.toContain('applying')
    expect(textOf(card)).not.toContain('complete')
    expect(textOf(card)).not.toContain('reviewed by AI')
    // The gutter percentage is a fact, not a tracking bar.
    expect(nodes(card).filter((node) => node.props.role === 'progressbar')).toHaveLength(0)
    // One navigation row carries the artifact entries beside both actions.
    expect(
      nodes(nav)
        .filter(isButtonNode)
        .map((node) => textOf(node)),
    ).toEqual(['proposal', 'design', 'specs 2', 'tasks 9', 'Apply', 'Archive'])
    expect(rowButton(card, 'Archive').props.title).toBeUndefined()
    expect(rowButton(card, 'Archive').props.disabled).toBe(false)
    // The fixed-width gutter is separated from the body by a hairline; no review layout remains.
    const rowCss = /\.dsh-openspec-change-row \{([^}]*)\}/.exec(PANEL_CSS)?.[1] ?? ''
    expect(rowCss).toContain('grid-template-columns: 72px minmax(0, 1fr)')
    const bodyCss = /\.dsh-openspec-change-body \{([^}]*)\}/.exec(PANEL_CSS)?.[1] ?? ''
    expect(bodyCss).toContain('border-left: 1px solid var(--dsw-alias-border-l1)')
    expect(PANEL_CSS).not.toContain('.dsh-openspec-change-row-review')
    expect(PANEL_CSS).not.toContain('.dsh-openspec-change-row-progress')
    const percentCss = /\.dsh-openspec-change-percent \{([^}]*)\}/.exec(PANEL_CSS)?.[1] ?? ''
    expect(percentCss).toContain('font: var(--dsw-font-m-18)')
    const gutterCss = /\.dsh-openspec-change-gutter \{([^}]*)\}/.exec(PANEL_CSS)?.[1] ?? ''
    expect(gutterCss).toContain('align-items: center')
    expect(PANEL_CSS).toContain('.dsh-openspec-visually-hidden')
    expect(PANEL_CSS).not.toContain('.dsh-openspec-change-gutter-label')
    expect(PANEL_CSS).not.toContain('.dsh-openspec-change-dot')
    expect(PANEL_CSS).not.toContain('.dsh-openspec-change-phase')
    expect(PANEL_CSS).not.toContain('.dsh-openspec-change-verdict')
    // One gap for every fact: a fixed phase column would widen the gap after a short label.
    const factsCss = /\.dsh-openspec-change-facts \{([^}]*)\}/.exec(PANEL_CSS)?.[1] ?? ''
    expect(factsCss).toContain('gap: 2px 12px')
  })

  it('shows floored completion percentages for every task state', () => {
    const cases: ReadonlyArray<{
      row: ChangeRow
      text: string
      counts?: string
      state?: string
    }> = [
      {
        row: row('no-tasks', 'no-tasks', 0, 0, EMPTY_PRESENCE, { phase: 'planning' }),
        text: '—',
        state: 'empty',
      },
      {
        row: row('ready', 'in-progress', 0, 12, EMPTY_PRESENCE, { phase: 'ready-to-apply' }),
        text: '0%',
        counts: '0/12 tasks',
        state: 'progress',
      },
      {
        row: row('partial', 'in-progress', 199, 200, EMPTY_PRESENCE, { phase: 'applying' }),
        text: '99%',
        counts: '199/200 tasks',
        state: 'progress',
      },
      {
        row: row('done', 'complete', 9, 9, EMPTY_PRESENCE, { phase: 'complete' }),
        text: '100%',
        counts: '9/9 tasks',
        state: 'complete',
      },
      {
        row: row('hundred', 'complete', 100, 100, EMPTY_PRESENCE, { phase: 'complete' }),
        text: '100%',
        counts: '100/100 tasks',
        state: 'complete',
      },
    ]
    for (const entry of cases) {
      const tree = RootView(
        rootProps({
          changes: { phase: 'ready', value: listOf([entry.row]) },
          now: NOW,
        }),
      )
      const card = cardButtons(tree)[0]
      if (card === undefined) throw new Error('card missing')
      const gutter = nodes(card).find(
        (node) => node.props.className === 'dsh-openspec-change-gutter',
      )
      if (gutter === undefined) throw new Error('gutter missing')
      expect(textOf(gutter)).toContain(entry.text)
      expect(
        nodes(gutter).some((node) => node.props.className === 'dsh-openspec-change-gutter-label'),
      ).toBe(false)
      const percent = nodes(gutter).find(
        (node) => node.props.className === 'dsh-openspec-change-percent',
      )
      expect(percent?.props['data-state']).toBe(entry.state)
      expect(percent?.props.title).toBe(entry.counts)
      const srCount = nodes(gutter).find(
        (node) => node.props.className === 'dsh-openspec-visually-hidden',
      )
      expect(textOf(srCount)).toBe(entry.counts ?? '')
      expect(nodes(gutter).some((node) => node.props.className === 'dsh-openspec-change-dot')).toBe(
        false,
      )
      expect(textOf(card)).not.toContain('reviewed by AI')
      expect(textOf(card)).not.toContain('applying')
      expect(textOf(card)).not.toContain('ready to apply')
      expect(nodes(card).filter((node) => node.props.role === 'progressbar')).toHaveLength(0)
    }
  })

  it('offers Finish plan as a repair action beside tasks not written yet', () => {
    const repaired: string[] = []
    const tree = RootView(
      rootProps({
        changes: {
          phase: 'ready',
          value: listOf([
            row('add-auth', 'no-tasks', 0, 0, EMPTY_PRESENCE, {
              phase: 'planning',
              summary: 'A change that still needs its plan.',
            }),
          ]),
        },
        now: NOW,
        onRepair: (_name, action) => repaired.push(action),
      }),
    )
    const card = cardButtons(tree)[0]
    if (card === undefined) throw new Error('card missing')
    const facts = nodes(card).find((node) => node.props.className === 'dsh-openspec-change-facts')
    expect(textOf(facts)).toContain('tasks not written yet')
    const repair = nodes(card).find(
      (node) => node.type === 'button' && textOf(node) === 'Finish plan',
    )
    if (repair === undefined) throw new Error('Finish plan action missing')
    expect(String(repair.props.className)).toContain('dsh-openspec-change-repair-action')
    expect(repair.props.title).toBe('Click to ask the agent to finish the plan')
    ;(repair.props.onClick as (event: { stopPropagation(): void }) => void)({
      stopPropagation: () => {},
    })
    expect(repaired).toEqual(['finish-planning'])
    expect(textOf(card)).not.toContain('planning')
    expect(repairDraft('finish-planning', 'add-auth')).toBe(
      'Finish the plan for the OpenSpec change add-auth: complete its design, delta specs and tasks so it is ready to apply.',
    )
  })

  it('floors task percentages and caps counts at the total', () => {
    expect(taskPercent({ completedTasks: 0, totalTasks: 12 })).toBe(0)
    expect(taskPercent({ completedTasks: 4, totalTasks: 12 })).toBe(33)
    expect(taskPercent({ completedTasks: 6, totalTasks: 9 })).toBe(66)
    expect(taskPercent({ completedTasks: 29, totalTasks: 50 })).toBe(58)
    expect(taskPercent({ completedTasks: 29, totalTasks: 100 })).toBe(29)
    expect(taskPercent({ completedTasks: 57, totalTasks: 100 })).toBe(57)
    expect(taskPercent({ completedTasks: 58, totalTasks: 100 })).toBe(58)
    expect(taskPercent({ completedTasks: 199, totalTasks: 200 })).toBe(99)
    expect(taskPercent({ completedTasks: 9, totalTasks: 9 })).toBe(100)
    expect(taskPercent({ completedTasks: 12, totalTasks: 9 })).toBe(100)
    expect(taskPercent({ completedTasks: 1, totalTasks: 0 })).toBeNull()
  })

  it('keeps the row focusable and wraps facts without horizontal scrolling at narrow widths', () => {
    const tree = RootView(
      rootProps({
        changes: {
          phase: 'ready',
          value: listOf([
            row(
              'add-auth',
              'in-progress',
              6,
              9,
              { proposal: true, design: true, tasks: true, specs: 2 },
              { phase: 'applying', requirementCount: 2 },
            ),
          ]),
        },
        now: NOW,
      }),
    )
    const card = cardButtons(tree)[0]
    if (card === undefined) throw new Error('card missing')
    expect(card.props.role).toBe('button')
    expect(card.props.tabIndex).toBe(0)
    const rowCss = /\.dsh-openspec-change-row \{([^}]*)\}/.exec(PANEL_CSS)?.[1] ?? ''
    expect(rowCss).toContain('grid-template-columns: 72px minmax(0, 1fr)')
    expect(rowCss).toContain('min-width: 0')
    const bodyCss = /\.dsh-openspec-change-body \{([^}]*)\}/.exec(PANEL_CSS)?.[1] ?? ''
    expect(bodyCss).toContain('min-width: 0')
    const factsCss = /\.dsh-openspec-change-facts \{([^}]*)\}/.exec(PANEL_CSS)?.[1] ?? ''
    expect(factsCss).toContain('flex-wrap: wrap')
    const navCss = /\.dsh-openspec-change-nav \{([^}]*)\}/.exec(PANEL_CSS)?.[1] ?? ''
    expect(navCss).toContain('flex-wrap: wrap')
    expect(navCss).toContain('min-width: 0')
    const actionsCss = /\.dsh-openspec-change-actions \{([^}]*)\}/.exec(PANEL_CSS)?.[1] ?? ''
    expect(actionsCss).toContain('min-width: 0')
    expect(PANEL_CSS).not.toMatch(/outline\s*:\s*none/)
  })

  it('ships no literal colour in the panel CSS and uses the theme tokens', () => {
    expect(PANEL_CSS).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(PANEL_CSS).not.toMatch(/\brgba?\(/)
    expect(PANEL_CSS).not.toMatch(/\bhsla?\(/)
    for (const token of [
      '--dsw-alias-bg-layer-1',
      '--dsw-alias-border-l2',
      '--dsw-radius-md',
      '--dsw-font-s-strong-14',
      '--dsw-font-xs-13',
      '--dsw-font-xxs-12',
      '--dsw-alias-label-primary',
      '--dsw-alias-label-secondary',
      '--dsw-alias-label-tertiary',
      '--dsw-alias-state-business-primary',
      '--dsw-alias-bg-module-platform',
      '--dsw-alias-interactive-bg-hover',
    ]) {
      expect(PANEL_CSS).toContain(token)
    }
    expect(PANEL_CSS).toContain('prefers-reduced-motion')
    expect(PANEL_CSS).toContain('-webkit-line-clamp: 3')
    expect(PANEL_CSS).toContain('flex-wrap: wrap')
    expect(PANEL_CSS).not.toContain('.dsh-openspec-purpose-toggle')
  })
})

describe('spec-review regression fixes', () => {
  it('waits for CLI-confirmed detail names before creating file subscriptions', async () => {
    const pending = deferred<Response>()
    vi.stubGlobal(
      'fetch',
      vi.fn(() => pending.promise),
    )
    const tab = fakeTab(changeAddress('add-auth'))
    const body = mount(ChangeBody as never, changeProps({ tab: tab.tab }) as never)
    body.render()
    await settle()
    body.render()
    expect(nodes(body.tree).filter((node) => node.type === FileWatch)).toHaveLength(0)
    pending.resolve(response({ error: 'not reported' }, false, 400))
    await settle()
    body.render()
    expect(nodes(body.tree).filter((node) => node.type === FileWatch)).toHaveLength(0)
    expect(textOf(body.tree)).toContain('not reported')
    body.destroy()

    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        response({
          change: {
            ...FULL,
            workspace: 'w',
            version: 0,
          },
          pending: [],
          parts: false,
          workspace: 'w',
          version: 0,
        }),
      ),
    )
    const confirmed = mount(
      ChangeBody as never,
      changeProps({ tab: fakeTab(changeAddress('add-auth')).tab }) as never,
    )
    confirmed.render()
    await settle()
    confirmed.render()
    expect(nodes(confirmed.tree).filter((node) => node.type === FileWatch).length).toBeGreaterThan(
      0,
    )
    confirmed.destroy()
  })

  it('does not subscribe an unconfirmed capability after a refused direct open', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => response({ error: 'capability not reported' }, false, 400)),
    )
    const tab = fakeTab(capabilityAddress('auth'))
    const body = mount(
      CapabilityBody as never,
      { tab: tab.tab, id: 'auth', sessionId: 's1', t, open: () => {} } as never,
    )
    body.render()
    await settle()
    body.render()
    expect(nodes(body.tree).filter((node) => node.type === FileWatch)).toHaveLength(0)
    expect(textOf(body.tree)).toContain('capability not reported')
    body.destroy()
  })

  it('keeps a schema task-file subscription through a failed task refresh and recovers', async () => {
    vi.useFakeTimers()
    try {
      const planPath = 'openspec/changes/add-auth/plan.md'
      const planAddress = fileAddress('s1', planPath)
      let version = 0
      let tasksCall = 0
      let failTasks = false
      const fetchMock = vi.fn((url: string) => {
        const target = String(url)
        if (target.includes('fast=1')) {
          if (target.includes('observe=')) version += 1
          return Promise.resolve(
            response({
              change: {
                ...FULL,
                artifacts: { proposal: '# Why', design: null, tasks: null },
                taskFiles: undefined,
                modified: '2026-11-05T14:03:00',
                presence: { proposal: true, design: false, tasks: false, specs: 0 },
                initial: 'tasks',
              },
              pending: ['bodies', 'deltas', 'tasks', 'commit'],
              parts: true,
              workspace: 'w',
              version,
            }),
          )
        }
        if (target.includes('part=tasks')) {
          tasksCall += 1
          if (failTasks) {
            failTasks = false
            return Promise.resolve(response({ error: 'task refresh failed' }, false))
          }
          return Promise.resolve(
            response({
              taskFiles: [
                {
                  path: planPath,
                  body: tasksCall === 1 ? '- [ ] before\n' : '- [x] after recovery\n',
                  modified: tasksCall === 1 ? '2026-11-05T15:20:00' : '2026-11-05T16:30:00',
                },
              ],
              workspace: 'w',
              version,
            }),
          )
        }
        if (target.includes('part=bodies')) {
          return Promise.resolve(
            response({
              bodies: { artifacts: { proposal: '# Why', design: null, tasks: null }, specs: [] },
              workspace: 'w',
              version,
            }),
          )
        }
        if (target.includes('part=deltas'))
          return Promise.resolve(response({ deltas: [], workspace: 'w', version }))
        if (target.includes('part=commit'))
          return Promise.resolve(response({ commit: null, workspace: 'w', version }))
        return Promise.resolve(response({ error: `unexpected ${target}` }, false))
      })
      vi.stubGlobal('fetch', fetchMock)
      const tab = fakeTab(changeAddress('add-auth'))
      const body = mount(
        ChangeBody as never,
        changeProps({ tab: tab.tab, initialArtifact: 'tasks' }) as never,
      )
      body.render()
      await settle()
      body.render()
      const findPlanWatch = (): Found | undefined =>
        nodes(body.tree).find(
          (node) => node.type === FileWatch && node.props.address === planAddress,
        )
      expect(findPlanWatch()).toBeDefined()
      failTasks = true
      const firstWatch = findPlanWatch()
      if (firstWatch === undefined) throw new Error('plan watch missing')
      ;(firstWatch.props.change as (version?: string) => void)('v2')
      vi.advanceTimersByTime(300)
      await settle()
      body.render()
      expect(textOf(body.tree)).toContain('task refresh failed')
      const retained = viewProps(body.tree, ChangeView).change as ChangeDetail
      expect(retained.taskFiles?.[0]?.body).toContain('before')
      expect(retained.modified).toBe('2026-11-05T15:20:00')
      expect(textOf(ChangeView(viewProps(body.tree, ChangeView) as never))).toContain('before')
      expect(findPlanWatch()).toBeDefined()
      const secondWatch = findPlanWatch()
      if (secondWatch === undefined) throw new Error('plan watch missing')
      ;(secondWatch.props.change as (version?: string) => void)('v3')
      vi.advanceTimersByTime(300)
      await settle()
      body.render()
      expect(textOf(ChangeView(viewProps(body.tree, ChangeView) as never))).toContain(
        'after recovery',
      )
      const recovered = viewProps(body.tree, ChangeView).change as ChangeDetail
      expect(recovered.modified).toBe('2026-11-05T16:30:00')
      body.destroy()
    } finally {
      vi.useRealTimers()
    }
  })

  it('forgets continuity when a remounted FileWatch first reports failed', () => {
    const address = fileAddress('s1', 'openspec/changes/add-auth/proposal.md')
    const first = mount(
      FileWatch as never,
      {
        address,
        useResource: () => ({ status: 'live', value: { version: 'v1' } }),
        settle: () => {},
        change: () => {},
      } as never,
    )
    first.render()
    expect(observationContinuous([address])).toBe(true)
    first.destroy()
    const failed = mount(
      FileWatch as never,
      {
        address,
        useResource: () => ({ status: 'failed' }),
        settle: () => {},
        change: () => {},
      } as never,
    )
    failed.render()
    expect(observationContinuous([address])).toBe(false)
    failed.destroy()
  })

  it('keeps confirmed totals through a row save and refreshes Archive after a removed row', async () => {
    let rowResponse: unknown = null
    let archiveCalls = 0
    let specsCalls = 0
    let removed = false
    const archivedTotal = (): number => (removed ? 2 : 1)
    const fetchMock = vi.fn(async (url: string) => {
      const target = String(url)
      if (target.includes('row=add-auth')) return response(rowResponse)
      if (target.includes('totals=1') && target.includes('segment=archive')) {
        archiveCalls += 1
        return response({
          counts: { archived: archivedTotal() },
          pending: [],
          workspace: 'w',
          version: versionOfList,
        })
      }
      if (target.includes('totals=1') && target.includes('segment=specs')) {
        specsCalls += 1
        return response({
          counts: { capabilities: 3 },
          pending: [],
          workspace: 'w',
          version: versionOfList,
        })
      }
      if (target.includes('preview=1')) {
        return response({
          changes: [],
          archived: [],
          counts: { archived: 2 },
          pending: [],
          preview: true,
          workspace: 'w',
          version: versionOfList,
        })
      }
      return response({
        changes: [row('add-auth', 'in-progress', 1, 2, EMPTY_PRESENCE)],
        archived: [],
        counts: { active: 1, archived: 0, capabilities: 0 },
        pending: archiveCalls === 0 ? ['archive', 'specs'] : [],
        workspace: 'w',
        version: 0,
      })
    })
    let versionOfList = 0
    vi.stubGlobal('fetch', fetchMock)
    const body = mount(RootBody as never, rootBodyProps() as never)
    const labels = (): string[] =>
      (
        segmented(RootView(viewProps(body.tree, RootView) as never)).props.options as Array<{
          label: string
        }>
      ).map((option) => option.label)
    body.render()
    await settle()
    body.render()
    await settle()
    body.render()
    await settle()
    body.render()
    expect(labels()).toEqual(['Changes 1', 'Specs 3', 'Archive 1'])
    const observation = nodes(body.tree).find((node) => node.type === ChangeListObservation)
    if (observation === undefined) throw new Error('observation missing')
    versionOfList = 1
    rowResponse = {
      row: row('add-auth', 'in-progress', 2, 2, EMPTY_PRESENCE),
      workspace: 'w',
      version: 1,
    }
    ;(observation.props.refreshRow as (name: string) => void)('add-auth')
    await settle()
    body.render()
    await settle()
    expect(labels()).toEqual(['Changes 1', 'Specs 3', 'Archive 1'])
    const archivesAfterSave = archiveCalls
    const specsAfterSave = specsCalls
    expect(archivesAfterSave).toBe(1)
    expect(specsAfterSave).toBe(1)

    removed = true
    versionOfList = 2
    rowResponse = { row: null, workspace: 'w', version: 2 }
    const again = nodes(body.tree).find((node) => node.type === ChangeListObservation)
    if (again === undefined) throw new Error('observation missing')
    ;(again.props.refreshRow as (name: string) => void)('add-auth')
    await settle()
    body.render()
    await settle()
    body.render()
    await settle()
    body.render()
    expect(archiveCalls).toBeGreaterThan(archivesAfterSave)
    expect(specsCalls).toBeGreaterThan(specsAfterSave)
    expect(labels()).toEqual(['Changes 0', 'Specs 3', 'Archive 2'])
    body.destroy()
  })

  it('reconciles a newer counter version after Retry instead of keeping the counter pending', async () => {
    let archiveCalls = 0
    let failed = true
    const fetchMock = vi.fn(async (url: string) => {
      const target = String(url)
      if (target.includes('totals=1') && target.includes('segment=archive')) {
        archiveCalls += 1
        if (failed) return response({ error: 'archive count failed' }, false)
        return response({ counts: { archived: 4 }, pending: [], workspace: 'w', version: 1 })
      }
      if (target.includes('totals=1') && target.includes('segment=specs')) {
        return response({ counts: { capabilities: 0 }, pending: [], workspace: 'w', version: 0 })
      }
      return response({
        changes: [row('add-auth', 'in-progress', 1, 2, EMPTY_PRESENCE)],
        archived: [],
        counts: { active: 1, archived: archiveCalls === 0 ? 0 : 4, capabilities: 0 },
        pending: archiveCalls === 0 ? ['archive'] : [],
        workspace: 'w',
        version: archiveCalls === 0 ? 0 : 1,
      })
    })
    vi.stubGlobal('fetch', fetchMock)
    const body = mount(RootBody as never, rootBodyProps() as never)
    const labelText = (): string => textOf(RootView(viewProps(body.tree, RootView) as never))
    body.render()
    await settle()
    body.render()
    await settle()
    body.render()
    await settle()
    body.render()
    expect(labelText()).toContain('archive count failed')
    failed = false
    ;(viewProps(body.tree, RootView).onRetryBackground as () => void)()
    await settle()
    body.render()
    await settle()
    body.render()
    await settle()
    body.render()
    const labels = (
      segmented(RootView(viewProps(body.tree, RootView) as never)).props.options as Array<{
        label: string
      }>
    ).map((option) => option.label)
    expect(labels).toEqual(['Changes 1', 'Specs 0', 'Archive 4'])
    expect(labelText()).not.toContain('archive count failed')
    body.destroy()
  })

  it('loads an independently confirmed Specs artifact when the shared bodies read fails', async () => {
    let specText = ''
    const fetchMock = vi.fn(async (url: string) => {
      const target = String(url)
      if (target.includes('part=bodies')) return response({ error: 'bodies failed' }, false)
      if (target.includes('part=deltas')) return response({ error: 'deltas failed' }, false)
      if (target.includes('part=commit'))
        return response({ commit: null, workspace: 'w', version: 0 })
      if (target.includes('fast=1') && target.includes('artifact=specs')) {
        specText = '# Delta specs'
        return response({
          change: {
            ...FULL,
            artifacts: { proposal: null, design: null, tasks: null },
            specs: [{ capability: 'auth', body: '# Delta specs' }],
            deltas: [],
            initial: 'specs',
            presence: { proposal: false, design: true, tasks: false, specs: 1 },
          },
          pending: ['bodies', 'deltas', 'tasks', 'commit'],
          parts: true,
          workspace: 'w',
          version: 0,
        })
      }
      if (target.includes('fast=1') && target.includes('artifact=design')) {
        return response({
          change: {
            ...FULL,
            artifacts: { proposal: null, design: '# Design loaded', tasks: null },
            specs: [],
            deltas: [],
            initial: 'design',
            presence: { proposal: false, design: true, tasks: false, specs: 1 },
          },
          pending: ['bodies', 'deltas', 'tasks', 'commit'],
          parts: true,
          workspace: 'w',
          version: 0,
        })
      }
      return response({
        change: {
          ...FULL,
          artifacts: { proposal: null, design: null, tasks: null },
          specs: [],
          deltas: [],
          initial: 'proposal',
          presence: { proposal: false, design: true, tasks: false, specs: 1 },
        },
        pending: ['bodies', 'deltas', 'tasks', 'commit'],
        parts: true,
        workspace: 'w',
        version: 0,
      })
    })
    vi.stubGlobal('fetch', fetchMock)
    const tab = fakeTab(changeAddress('add-auth'))
    const body = mount(
      ChangeBody as never,
      changeProps({ tab: tab.tab, initialArtifact: undefined }) as never,
    )
    body.render()
    await settle()
    body.render()
    const view = (): unknown => ChangeView(viewProps(body.tree, ChangeView) as never)
    ;(tabControl(view()).props.onChange as (value: string) => void)('specs')
    body.render()
    await settle()
    body.render()
    await settle()
    expect(
      fetchMock.mock.calls.some(
        ([url]) => String(url).includes('fast=1') && String(url).includes('artifact=specs'),
      ),
    ).toBe(true)
    expect(specText).toBe('# Delta specs')
    expect((viewProps(body.tree, ChangeView).change as ChangeDetail).specs[0]?.body).toBe(
      '# Delta specs',
    )
    ;(tabControl(view()).props.onChange as (value: string) => void)('design')
    body.render()
    await settle()
    body.render()
    await settle()
    expect(
      fetchMock.mock.calls.some(
        ([url]) => String(url).includes('fast=1') && String(url).includes('artifact=design'),
      ),
    ).toBe(true)
    expect((viewProps(body.tree, ChangeView).change as ChangeDetail).artifacts.design).toBe(
      '# Design loaded',
    )
    body.destroy()
  })

  it('reconciles the list and re-runs the preview when Retry returns a newer version', async () => {
    let listCalls = 0
    let previewCalls = 0
    const fetchMock = vi.fn(async (url: string) => {
      const target = String(url)
      if (target.includes('preview=1')) {
        previewCalls += 1
        if (previewCalls === 1) return response({ error: 'preview failed' }, false)
        return response({
          changes: [],
          archived: [ARCHIVED_ROW],
          counts: { active: 0, archived: 1, capabilities: 0 },
          pending: [],
          preview: true,
          workspace: 'w',
          version: 1,
        })
      }
      listCalls += 1
      return response({
        changes: [],
        archived: [],
        counts: { active: 0, archived: listCalls === 1 ? 0 : 1, capabilities: 0 },
        pending: [],
        workspace: 'w',
        version: listCalls === 1 ? 0 : 1,
      })
    })
    vi.stubGlobal('fetch', fetchMock)
    const body = mount(RootBody as never, rootBodyProps() as never)
    body.render()
    await settle()
    body.render()
    await settle()
    body.render()
    await settle()
    expect(textOf(RootView(viewProps(body.tree, RootView) as never))).toContain('preview failed')
    ;(viewProps(body.tree, RootView).onRetryBackground as () => void)()
    await settle()
    body.render()
    await settle()
    body.render()
    await settle()
    body.render()
    const rendered = textOf(RootView(viewProps(body.tree, RootView) as never))
    expect(previewCalls).toBeGreaterThan(1)
    expect(rendered).not.toContain('preview failed')
    expect(rendered).toContain(ARCHIVED_ROW.name)
    body.destroy()
  })
})

describe('section1 follow-up fixes', () => {
  it('does not forward manual Refresh freshness to detail parts', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      const target = String(url)
      if (target.includes('fast=1')) {
        return response({
          change: {
            ...FULL,
            artifacts: { proposal: '# Why', design: null, tasks: null },
            specs: [],
            deltas: [],
            initial: 'proposal',
            presence: { proposal: true, design: false, tasks: false, specs: 0 },
          },
          pending: ['bodies', 'deltas', 'tasks', 'commit'],
          parts: true,
          workspace: 'w',
          version: 0,
        })
      }
      if (target.includes('part=bodies')) {
        return response({
          bodies: {
            artifacts: { proposal: '# Why', design: null, tasks: null },
            specs: [],
          },
          workspace: 'w',
          version: 0,
        })
      }
      if (target.includes('part=deltas'))
        return response({ deltas: [], workspace: 'w', version: 0 })
      if (target.includes('part=tasks'))
        return response({ taskFiles: [], workspace: 'w', version: 0 })
      if (target.includes('part=commit'))
        return response({ commit: null, workspace: 'w', version: 0 })
      return response({ error: `unexpected ${target}` }, false)
    })
    vi.stubGlobal('fetch', fetchMock)
    const tab = fakeTab(changeAddress('add-auth'))
    const body = mount(ChangeBody as never, changeProps({ tab: tab.tab }) as never)
    body.render()
    await settle()
    body.render()
    await settle()
    const before = fetchMock.mock.calls.length
    tab.commands[0]?.refresh?.()
    await settle()
    body.render()
    await settle()
    body.render()
    const refreshedCalls = fetchMock.mock.calls.slice(before).map(([url]) => String(url))
    expect(refreshedCalls.some((url) => url.includes('fast=1') && url.includes('fresh=1'))).toBe(
      true,
    )
    const partUrls = refreshedCalls.filter((url) => url.includes('part='))
    expect(partUrls.length).toBeGreaterThan(0)
    for (const partUrl of partUrls) {
      expect(partUrl).not.toContain('fresh=1')
      expect(partUrl).not.toContain('observe=')
    }
    body.destroy()
  })

  it('distinguishes separate disappearances with the last observed file version', () => {
    const tasks = fileAddress('s1', 'openspec/changes/add-auth/tasks.md')
    const absentAfterV1 = observationFreshness([[tasks, undefined, 'v1']])
    const absentAfterV2 = observationFreshness([[tasks, undefined, 'v2']])
    expect(absentAfterV1).toEqual({ observe: expect.stringContaining('@absent:v1') })
    expect(absentAfterV2).toEqual({ observe: expect.stringContaining('@absent:v2') })
    expect(absentAfterV1).not.toEqual(absentAfterV2)
    expect(absentAfterV1).not.toEqual(observationFreshness([[tasks, undefined]]))
    const changed = vi.fn()
    const watch = mount(
      FileWatch as never,
      {
        address: tasks,
        useResource: () => ({ status: 'live', value: { version: 'v2' } }),
        settle: () => {},
        change: changed,
      } as never,
    )
    watch.render()
    watch.render({
      address: tasks,
      useResource: () => ({ status: 'failed' }),
      settle: () => {},
      change: changed,
    } as never)
    expect(changed).toHaveBeenCalledWith(undefined, 'v2')
    watch.destroy()
  })

  it('reopens Archive for a removed row even when the removal keeps the row version', async () => {
    let rowCalls = 0
    let archiveCalls = 0
    let previewCalls = 0
    const fetchMock = vi.fn(async (url: string) => {
      const target = String(url)
      if (target.includes('row=add-auth')) {
        rowCalls += 1
        return response({
          row: rowCalls === 1 ? row('add-auth', 'in-progress', 2, 2, EMPTY_PRESENCE) : null,
          workspace: 'w',
          version: 1,
        })
      }
      if (target.includes('totals=1') && target.includes('segment=archive')) {
        archiveCalls += 1
        return response({
          counts: { archived: archiveCalls === 1 ? 1 : 3 },
          pending: [],
          workspace: 'w',
          version: 1,
        })
      }
      if (target.includes('totals=1') && target.includes('segment=specs')) {
        return response({
          counts: { capabilities: 0 },
          pending: [],
          workspace: 'w',
          version: 1,
        })
      }
      if (target.includes('preview=1')) {
        previewCalls += 1
        return response({
          changes: [],
          archived: [ARCHIVED_ROW],
          counts: { archived: 3 },
          pending: [],
          preview: true,
          workspace: 'w',
          version: 1,
        })
      }
      return response({
        changes: [row('add-auth', 'in-progress', 1, 2, EMPTY_PRESENCE)],
        archived: [],
        counts: { active: 1, archived: 0, capabilities: 0 },
        pending: ['archive'],
        workspace: 'w',
        version: 1,
      })
    })
    vi.stubGlobal('fetch', fetchMock)
    const body = mount(RootBody as never, rootBodyProps() as never)
    const labels = (): string[] =>
      (
        segmented(RootView(viewProps(body.tree, RootView) as never)).props.options as Array<{
          label: string
        }>
      ).map((option) => option.label)
    body.render()
    await settle()
    body.render()
    await settle()
    body.render()
    await settle()
    body.render()
    expect(labels()).toEqual(['Changes 1', 'Specs 0', 'Archive 1'])
    expect(archiveCalls).toBe(1)
    expect(previewCalls).toBe(0)
    const first = nodes(body.tree).find((node) => node.type === ChangeListObservation)
    if (first === undefined) throw new Error('observation missing')
    ;(first.props.refreshRow as (name: string) => void)('add-auth')
    await settle()
    body.render()
    await settle()
    body.render()
    await settle()
    body.render()
    expect(labels()).toEqual(['Changes 1', 'Specs 0', 'Archive 1'])
    expect(archiveCalls).toBe(1)
    expect(previewCalls).toBe(0)
    const second = nodes(body.tree).find((node) => node.type === ChangeListObservation)
    if (second === undefined) throw new Error('observation missing')
    ;(second.props.refreshRow as (name: string) => void)('add-auth')
    await settle()
    body.render()
    await settle()
    body.render()
    await settle()
    body.render()
    expect(archiveCalls).toBe(2)
    expect(previewCalls).toBe(1)
    expect(labels()).toEqual(['Changes 0', 'Specs 0', 'Archive 3'])
    body.destroy()
  })

  it('recovers a previously refused change detail through Retry with a forced fresh read', async () => {
    let calls = 0
    const urls: string[] = []
    const fetchMock = vi.fn(async (url: string) => {
      const target = String(url)
      urls.push(target)
      calls += 1
      if (calls === 1) return response({ error: 'not reported' }, false, 400)
      return response({
        change: {
          ...FULL,
          artifacts: { proposal: '# Restored proposal', design: null, tasks: null },
          specs: [],
          deltas: [],
          initial: 'proposal',
          presence: { proposal: true, design: false, tasks: false, specs: 0 },
        },
        pending: [],
        parts: false,
        workspace: 'w',
        version: 0,
      })
    })
    vi.stubGlobal('fetch', fetchMock)
    const tab = fakeTab(changeAddress('add-auth'))
    const body = mount(ChangeBody as never, changeProps({ tab: tab.tab }) as never)
    body.render()
    await settle()
    body.render()
    expect(textOf(body.tree)).toContain('not reported')
    click(buttonByText(body.tree, 'Retry') as Found)
    await settle()
    body.render()
    await settle()
    body.render()
    expect(urls.at(-1)).toContain('fresh=1')
    expect(urls.at(-1)).not.toContain('version=')
    expect(nodes(body.tree).some((node) => node.type === ChangeView)).toBe(true)
    body.destroy()
  })
})
