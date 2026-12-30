/**
 * OpenSpec client: one read-only right-sidebar tab type (counted Changes |
 * Specs | Archive segments, structured change and capability views, and no
 * write but composer drafts and authorized Archive) plus a read-only rulebook
 * on the plugin row's settings page.
 *
 * shortcut: the structural sidebar, slot, and locale faces below are copied
 * from a supported DSH release; re-verify them when the supported DSH version
 * moves. A host without the needed services registers nothing.
 */

import type {
  MarkdownLabels,
  SegmentedControlOption,
  TagTone,
} from '@deepseek-ai/dsh-client-ui-primitives'
import * as primitives from '@deepseek-ai/dsh-client-ui-primitives'
import {
  Button,
  MarkdownText,
  Pill,
  SegmentedControl,
  StateDot,
  Tag,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { ReactNode } from 'react'
import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import type { DeliveryFact } from '../host/delivery-record.ts'
import {
  isReviewerId,
  REVIEW_KINDS,
  REVIEWER_LABELS,
  REVIEWER_TOOLS,
  type ReviewerRoute,
  type ReviewerSettingsView,
} from '../host/reviewers.ts'
import {
  AbsentItemError,
  ARTIFACT_KINDS,
  type ArtifactKind,
  applyDraft,
  archivedChangeAddress,
  type CapabilityDetail,
  type CapabilityExtraResponse,
  type CapabilityHeaderResponse,
  type CapabilityInventory,
  type CapabilitySummary,
  type ChangeBodies,
  type ChangeCliProgress,
  type ChangeDetail,
  type ChangeExtraResponse,
  type ChangeHeaderResponse,
  type ChangeListResponse,
  type ChangeParts,
  type ChangeRow,
  type CommitFact,
  type CountsResponse,
  canOpenOpenSpec,
  capabilityAddress,
  capabilitySpecPath,
  changeAddress,
  changeListDirectoryAddresses,
  changeListWatchAddresses,
  changeWatchPaths,
  confirmedSnapshot,
  type Delta,
  type DeltaSpec,
  defaultSegmentStorage,
  deltaCapabilities,
  EXPLORE_DRAFT,
  fileAddress,
  forgetObservedVersion,
  type HistoryEntry,
  hasArtifact,
  hasObservedVersion,
  holdSessionBinding,
  initialArtifact,
  initialRootSegment,
  isComplete,
  isoDate,
  LOADING,
  matchesQuery,
  mergeCapabilityDetail,
  mergeChangeDetail,
  mergeChangeParts,
  notifyAdmissionChanged,
  notifyRowChanged,
  OPENSPEC_ID,
  OPENSPEC_KIND,
  type OpenSpecRulebookInfo,
  observationContinuous,
  observationFreshness,
  observedChange,
  onBindingNotice,
  openSpecTarget,
  openSpecTitle,
  type PartRead,
  PROPOSE_DRAFT,
  parseTaskGroups,
  parseTaskLines,
  phaseOf,
  type ReadFreshness,
  type ReadState,
  type ReadView,
  type RepairAction,
  type Requirement,
  type ReviewAction,
  ROOT_ADDRESS,
  ROOT_SEGMENTS,
  type RootSegment,
  RULES_PATH,
  type RulebookRuntimeInfo,
  type RulebookWorkflowInfo,
  type RuntimeStatusInfo,
  readSegment,
  relativeLabel,
  rememberObservedVersion,
  repairDraft,
  requestActiveRow,
  requestArchive,
  requestArchiveList,
  requestCapabilities,
  requestCapabilityFast,
  requestCapabilityRest,
  requestChangeBodies,
  requestChangeCommit,
  requestChangeDeltas,
  requestChangeFast,
  requestChangeList,
  requestChangeProgress,
  requestChangeRest,
  requestChangeTasks,
  requestLifeLine,
  requestPreview,
  requestReviewAction,
  requestTotalSegment,
  type SegmentStorage,
  SessionLostError,
  StaleBindingError,
  sortArchived,
  sortChanges,
  sortHistory,
  summaryText,
  type TaskFile,
  type TaskLine,
  type TotalsSegment,
  taskPercent,
  type WorkflowAvailabilityInfo,
  type WorkspaceCounts,
  workspaceOf,
  writeSegment,
} from './panel.ts'
import {
  buildReviewerSettingsOps,
  type ReviewerSettingsDraft,
  type ReviewerSettingsOp,
  reviewerDraftFromValues,
  sameReviewerDraft,
} from './reviewer-settings.ts'

/**
 * Document-relative form of the Host route that lists the session workspace's
 * changes. It stays relative so the desktop shell page and the Web page address
 * the same `/api` Fetch route.
 */
export { CHANGES_PATH } from './panel.ts'

/** Client services the panel handoff needs; a host without them stays inert. */
export const inject = ['sessions', 'conversation']

interface AgentContextLike {
  readonly remote: unknown
}

interface Sessions {
  scope(id: string): AgentContextLike | undefined
  binding?(id: string): unknown
}

interface ComposerSnapshot {
  readonly draft: string
  readonly draftRev: number
  readonly phase: string
  readonly attachmentIds: readonly unknown[]
  readonly occurrences: readonly unknown[]
}

interface ComposerInputFacade {
  setDraft(text: string): void
  readonly state?: { getSnapshot(): ComposerSnapshot }
  readonly actions?: {
    setDraft(text: string): void
    submit(): void
    captureInsertion(): { readonly draftRev: number }
  }
}

interface Conversation {
  readonly input: {
    for(actx: AgentContextLike): ComposerInputFacade
    requestDraftInitialization?(
      binding: unknown,
      options: {
        readonly prompt: string
        readonly whenDraftExists?: 'replace' | 'append' | 'keep'
      },
    ): 'applied' | 'preserved' | 'blocked'
  }
}

interface ClientContext {
  get(name: string): unknown
  effect(callback: () => () => void): () => void
  inject(deps: readonly string[], callback: (ctx: ClientContext) => void): () => void
}

export function apply(ctx: ClientContext): void {
  ctx.inject(PANEL_SERVICES, (panelCtx) => {
    registerPanel(panelCtx)
  })
}

/**
 * OpenSpec panel: a read-only right-sidebar tab for the session workspace's
 * changes, archived changes, and accepted capability specs.
 */

/** Services the retained right-sidebar panel needs; absent means no panel. */
const PANEL_SERVICES = ['sidebarRight', 'sidebarRightTabs', 'slots', 'locale', 'resources']

/** Panel copy, registered into the Client locale registry. */
const NS = 'dsh-studio-openspec-panel'

const EN: Record<string, string> = {
  'guide.title': 'OpenSpec',
  'guide.description': 'Browse OpenSpec changes, archive, and capability specs',
  'segment.label': 'OpenSpec view',
  'segment.changes': 'Changes',
  'segment.specs': 'Specs',
  'segment.archive': 'Archive',
  'root.explore': 'Explore',
  'root.propose': 'Propose',
  'root.exploreBody': 'Outline a change before proposing it.',
  'root.proposeBody': 'Write a new change proposal.',
  'actions.seeArchive': 'See all archive',
  'group.inProgress': 'In progress',
  'group.complete': 'Complete',
  'group.recentlyArchived': 'Recently archived',
  'state.loading': 'Loading…',
  'state.refreshing': 'Updating…',
  'state.retry': 'Retry',
  'status.runtime': 'Runtime',
  'status.starting': 'Starting',
  'status.installing': 'Installing',
  'status.updating': 'Updating',
  'status.ready': 'Ready',
  'status.unavailable': 'Unavailable',
  'status.unsupported': 'Unsupported platform',
  'status.configurationError': 'Configuration error',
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
  'rulebook.skill': 'Skill',
  'rulebook.draft': 'Panel draft',
  'rulebook.noDraft': 'Panel Archive action',
  'rulebook.custom': 'Plugin-managed rules',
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
  'change.archiving': 'Archiving…',
  'change.archiveRefused': 'Archive refused',
  'change.applyComplete': 'the change is complete',
  'change.applyNeedsReview': 'spec review has not passed',
  'change.deliveryInvalid': 'delivery record is invalid',
  'change.applyPlanNotMerged': 'the plan PR is not merged',
  'change.applyPlanChanged':
    'the plan changed after its merge; merge an updated plan PR and record it',
  'change.applyPlanUnverified': 'the merged plan PR cannot be verified',
  'change.applyImplementationMerged': 'the implementation PR is merged; finish the remaining tasks',
  'change.archiveImplementationOpen': 'the implementation PR is not merged',
  'change.archiveIncomplete': 'every task must be complete before archiving',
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
  'review.title': 'Spec-review gate',
  'review.plan': 'Full plan',
  'review.independent': 'Independent review',
  'review.access': 'Plan and Apply',
  'review.locked':
    'Independent spec review is required before plan artifacts and Apply become available.',
  'review.findings': 'Blocking findings',
  'review.repair': 'Repair and re-review',
  'review.draft': 'Discuss draft',
  'review.retry': 'Retry review',
  'review.cancel': 'Cancel review',
  'review.pending': 'Review pending',
  'review.reviewing': 'Review running',
  'review.pass': 'PASS',
  'review.passCopy': 'Current independent spec review PASS; the plan is open and Apply is enabled.',
  'review.completeCopy':
    'Current independent spec review PASS; all tasks are complete, so Archive is available.',
  'review.stale': 'Review stale',
  'review.findingsState': 'FINDINGS',
  'review.unavailable': 'Review not completed',
  'review.draftState': 'Draft discussion',
  'review.cancelled': 'Review cancelled',
  'life.label': 'OpenSpec life line',
  'life.phase.explore': 'Explore',
  'life.phase.propose': 'Propose',
  'life.phase.review': 'Review',
  'life.phase.apply': 'Apply',
  'life.phase.verify': 'Verify',
  'life.phase.complete': 'Complete',
  'life.phase.archive': 'Archive',
  'life.exploreStatus': 'Clarifying the task and boundaries; no change is created yet.',
  'life.proposeStatus': 'Assembling the complete plan; Review starts after it is complete.',
  'life.pendingStatus': 'Review is pending; the plan stays closed.',
  'life.staleStatus': 'The plan changed after review; a fresh review is required.',
  'life.reviewingStatus': 'Review is running; the independent reviewer is checking the plan.',
  'life.findingsStatus': 'The reviewer returned findings; the plan stays closed.',
  'life.unavailableStatus': 'Review is not completed; discuss the draft or retry.',
  'life.draftStatus': 'Draft discussion is active; this is not an approval or handoff.',
  'life.cancelledStatus': 'Review was cancelled; restart it when ready.',
  'life.readyStatus': 'Review PASS received; Apply can start.',
  'life.applyingStatus': 'Apply in progress.',
  'life.verifyingStatus': 'All tasks are checked; Verify needs a current integration PASS.',
  'life.completeStatus': 'Complete; all tasks and checks are complete. Archive is available.',
  'life.archivedStatus': 'Archive complete; the change is read-only.',
  'life.recordInvalidStatus': 'Delivery record is invalid; Apply and Archive stay closed.',
  'life.recordInvalidHint':
    'Fix openspec/changes/<name>/reviews/delivery.json using the delivery guidance.',
  'life.recordArchivedHint':
    'The change is archived under openspec/changes/archive/; fix its archived delivery.json there.',
  'life.doneDone': 'Done-Done',
  'life.doneDoneStatus':
    'Done-Done: both PRs are merged, release is confirmed, specs synced and the change archived.',
  'life.releasePending': 'Release pending',
  'life.releasePendingStatus': 'All seven stages are done; release is pending.',
  'life.proposeReadyStatus': 'Spec review PASS received; open the plan-only PR and record it.',
  'life.reviewStatus': 'Plan PR awaits the owner to merge it; Review completes when merged.',
  'life.verifyStatus':
    'Implementation PR awaits the owner to merge it; Verify completes when merged.',
  'life.applyReviewNeededStatus':
    'Apply is open, but implementation waits for current spec-review PASS.',
  'life.applyPlanChangedStatus':
    'The plan changed after its recorded merge; merge an updated plan PR and record it before Apply.',
  'life.applyPlanUnverifiedStatus':
    'The recorded plan PR merge commit cannot be verified; update the delivery record before Apply.',
  'life.completeTasksStatus': 'Implementation PR is merged; finish and check the remaining tasks.',
  'life.archivePendingStatus':
    'All tasks are checked; sync the delta specs and archive the change.',
  'life.syncPendingStatus': 'Change is archived; spec sync is not confirmed.',
  'life.integrationFindingsStatus':
    'Integration review returned findings; refresh it before the PR merges.',
  'life.integrationFindingsMergedStatus':
    'Integration review returned findings; refresh it for the merged implementation.',
  'life.integrationStaleStatus': 'Integration review is stale; refresh it before the PR merges.',
  'life.integrationStaleMergedStatus':
    'Integration review is stale; refresh it for the merged implementation.',
  'life.integrationPendingStatus':
    'Integration review is missing or pending; Verify needs current integration PASS before the PR merges.',
  'life.integrationPendingMergedStatus':
    'Integration review is missing or pending; record a current integration PASS for the merged implementation.',
  'life.badge.proposing': 'Proposing',
  'life.badge.ready': 'Ready to apply',
  'life.badge.applying': 'Applying',
  'life.badge.awaitingPlanMerge': 'Awaiting plan merge',
  'life.badge.awaitingImplementationMerge': 'Awaiting PR merge',
  'life.badge.tasksRemaining': 'Tasks remaining',
  'life.badge.archivePending': 'Archive pending',
  'life.badge.syncPending': 'Sync pending',
  'life.badge.invalidRecord': 'Record invalid',
  'life.badge.planChanged': 'Plan PR update needed',
  'life.badge.planUnverified': 'Plan merge unverified',
  'life.badge.integrationStale': 'Integration stale',
  'life.badge.integrationPending': 'Integration pending',
  'life.openPlan': 'Open plan',
  'life.openTasks': 'Open tasks',
  'life.viewFindings': 'View findings',
  'life.restart': 'Restart review',
}

type Translate = (key: string) => string

const fallbackTranslate: Translate = (key) => EN[key] ?? key

/** One open tab occurrence, as the shipped hook reports it. */
export interface TabFace {
  readonly visible: boolean
  readonly navigation: { readonly address: string }
  readonly actions: {
    bindCommands(commands: { readonly refresh?: () => void }): () => void
    openResource(address: string): void
  }
}

/** The session fact the panel waits on: a read before the session opens is refused. */
export interface SessionSnapshotLike {
  readonly openState: 'cold' | 'loading' | 'open' | 'error'
}

/** The framework's session selector hook; a host without it cannot be waited on. */
export type UseSession = <T>(select: (snapshot: SessionSnapshotLike) => T) => T

/** Fallback for a host without the selector: read immediately, as before. */
const alwaysOpenSession: UseSession = (select) => select({ openState: 'open' })

/** Framework props a session-scoped tab body receives. */
export interface TabBodyProps {
  readonly useTabInfo: () => { readonly tab: TabFace }
  readonly sessionId: string
  readonly t?: Translate
  readonly handoff?: PanelHandoff
  readonly useResource?: UseResource
  readonly storage?: SegmentStorage
  readonly useSession?: UseSession
}

/** One observation of a resource address, as the shipped hook reports it. */
export interface ResourceFacts {
  readonly status: 'none' | 'loading' | 'live' | 'failed'
  readonly value?: { readonly version?: string }
  readonly failure?: { readonly code?: string }
}

/** The standard per-body resource hook; a host without it has no live watch. */
export type UseResource = (address: string) => ResourceFacts

/** A host with no file provider: every address reports `none`. */
const noResource: UseResource = () => ({ status: 'none' })

/** The only effects the panel has outside itself. */
export interface PanelHandoff {
  draft(sessionId: string, text: string): void
  open(address: string): void
  /** Submit a review continuation in an idle empty composer, otherwise append it without replacing the draft. */
  startReview?(sessionId: string, text: string): void
}

interface GuideEntry {
  readonly id: string
  readonly commandId: string
  readonly order: number
  readonly title: () => string
  readonly description?: () => string
}

interface TabDefinition {
  readonly id: string
  readonly kind: string
  readonly patterns?: readonly string[]
  readonly priority?: string
  readonly canOpen?: (address: string) => boolean
  readonly title: (address: string) => string
  readonly guide?: readonly GuideEntry[]
}

interface TabsFace {
  register(definition: TabDefinition): () => void
}

interface SlotOptions {
  readonly name: string
  readonly key?: string
  readonly id?: string
  readonly order?: number
  readonly locale?: string
}

interface SlotsFace {
  inject(key: string, callback: () => () => void): () => void
  register(options: SlotOptions, component: (props: TabBodyProps) => ReactNode): () => void
}

interface LocaleFace {
  register(namespace: string, locale: string, dictionary: Record<string, string>): () => void
  bind(namespace: string): Translate
}

interface SidebarRightFace {
  openResource(address: string): void
}

/**
 * Register the panel's locale dictionary, tab type, Start card, and body.
 * Returns silently when the host has no right sidebar (cordis also gates this).
 * @param ctx - panel context carrying the right-sidebar services.
 */
export function registerPanel(ctx: ClientContext): void {
  const tabs = ctx.get('sidebarRightTabs') as TabsFace | undefined
  const slots = ctx.get('slots') as SlotsFace | undefined
  const locale = ctx.get('locale') as LocaleFace | undefined
  const sidebarRight = ctx.get('sidebarRight') as SidebarRightFace | undefined
  if (
    tabs === undefined ||
    slots === undefined ||
    locale === undefined ||
    sidebarRight === undefined ||
    ctx.get('resources') === undefined
  ) {
    return
  }

  const sessions = ctx.get('sessions') as Sessions | undefined
  const conversation = ctx.get('conversation') as Conversation | undefined
  const handoff = createHandoff(sessions, conversation, sidebarRight)

  ctx.effect(() => locale.register(NS, 'en', EN))

  const t = locale.bind(NS)
  ctx.effect(() =>
    tabs.register({
      id: OPENSPEC_ID,
      kind: OPENSPEC_KIND,
      patterns: [ROOT_ADDRESS, 'dsh-resource://openspec/**'],
      priority: 'extension',
      canOpen: canOpenOpenSpec,
      title: openSpecTitle,
      guide: [
        {
          id: 'open',
          commandId: 'openspec.panel',
          order: 10,
          title: () => t('guide.title'),
          description: () => t('guide.description'),
        },
      ],
    }),
  )

  ctx.effect(() =>
    slots.inject('sidebar.right.pane.tab', () =>
      slots.register({ name: 'sidebar.right.pane.tab', key: OPENSPEC_ID, locale: NS }, (props) => (
        <OpenSpecTab {...props} handoff={handoff} />
      )),
    ),
  )
  ctx.effect(() =>
    slots.inject('conversation.input.dock', () =>
      slots.register(
        { name: 'conversation.input.dock', id: OPENSPEC_ID, order: 5, locale: NS },
        (props) => (
          <OpenSpecLifeLine sessionId={props.sessionId} t={props.t ?? t} handoff={handoff} />
        ),
      ),
    ),
  )
  ctx.effect(() =>
    slots.inject('plugins.row.config', () => {
      const component = (props: TabBodyProps): ReactNode => {
        const page = props as unknown as {
          readonly view?: 'summary' | 'page'
          readonly form?: OpenSpecConfigForm
        }
        return <RulebookSettings view={page.view ?? 'page'} t={t} form={page.form} />
      }
      const disposeSetup = slots.register(
        {
          name: 'plugins.row.config',
          key: '@dsh-studio/setup#dsh-studio-openspec',
          locale: NS,
        },
        component,
      )
      const disposeDirect = slots.register(
        {
          name: 'plugins.row.config',
          key: '@dsh-studio/plugin-openspec#dsh-studio-openspec',
          locale: NS,
        },
        component,
      )
      return () => {
        disposeSetup()
        disposeDirect()
      }
    }),
  )
}

interface RulebookState {
  readonly phase: 'loading' | 'ready' | 'error'
  readonly rulebook?: OpenSpecRulebookInfo
  readonly message?: string
}

function decodeRulebook(value: unknown): OpenSpecRulebookInfo | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const record = value as { readonly workflows?: unknown }
  if (!Array.isArray(record.workflows)) return undefined
  return value as OpenSpecRulebookInfo
}

interface OpenSpecConfigFormSnapshot {
  readonly status?: 'loading' | 'ready' | 'unavailable'
  readonly value?: unknown
  readonly revision?: number
  readonly writable?: boolean
}

export interface OpenSpecConfigForm {
  readonly state?: OpenSpecConfigFormSnapshot
  readonly mutate?: (
    ops: readonly ReviewerSettingsOp[],
    expectedRevision?: number,
  ) => Promise<boolean>
}

interface ReviewerFormState {
  readonly draft: ReviewerSettingsDraft
  readonly base: ReviewerSettingsDraft
  readonly revision?: number
}

export interface ReviewerSettingsSectionProps {
  readonly form?: OpenSpecConfigForm
  readonly reviewers?: ReviewerSettingsView
  readonly t: Translate
  readonly onRetry?: () => void
  readonly onSaved?: () => void
}

function reviewerRouteLabel(route: ReviewerRoute, t: Translate): string {
  const effective =
    route.effective === null
      ? t('reviewers.none')
      : `${REVIEWER_LABELS[route.effective]} (${REVIEWER_TOOLS[route.effective]})`
  const fallback =
    route.fallback && route.effective !== null
      ? ` · ${t('reviewers.fallbackFrom')} ${REVIEWER_LABELS[route.preferred]}`
      : ''
  return `${t('reviewers.effective')}: ${effective}${fallback}`
}

/** Editable reviewer preferences above the read-only rulebook. */
export function ReviewerSettingsSection(props: ReviewerSettingsSectionProps): ReactNode {
  const { form, reviewers, t } = props
  const stableState = form?.state
  const stableRevision = stableState?.revision
  const stableStatus = stableState?.status
  const initialBase = reviewerDraftFromValues(stableState?.value)
  const [formState, setFormState] = useState<ReviewerFormState>({
    draft: initialBase,
    base: initialBase,
    ...(stableRevision === undefined ? {} : { revision: stableRevision }),
  })
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [failed, setFailed] = useState(false)
  const latestRevision = useRef<number | undefined>(stableRevision)
  latestRevision.current = stableRevision

  useEffect(() => {
    const nextBase = reviewerDraftFromValues(stableState?.value)
    setFormState((previous) => {
      if (sameReviewerDraft(previous.draft, previous.base)) {
        return {
          draft: nextBase,
          base: nextBase,
          ...(stableRevision === undefined ? {} : { revision: stableRevision }),
        }
      }
      return { ...previous, base: nextBase }
    })
  }, [stableRevision, stableStatus])

  const readyReviewers = reviewers?.status === 'ready' ? reviewers : undefined
  const formReady =
    form !== undefined &&
    form.mutate !== undefined &&
    stableState !== undefined &&
    stableStatus !== 'loading' &&
    stableStatus !== 'unavailable'
  const writable = formReady && stableState.writable !== false
  const ops = buildReviewerSettingsOps(formState.draft, formState.base)
  const dirty = ops.length > 0
  const disabled = saving || !writable

  const updateDraft = (kind: (typeof REVIEW_KINDS)[number], value: string): void => {
    if (!isReviewerId(value)) return
    setFormState((previous) => ({
      ...previous,
      draft: { ...previous.draft, [kind]: value },
    }))
    setSaved(false)
    setFailed(false)
  }

  const discard = (): void => {
    const base = reviewerDraftFromValues(stableState?.value)
    setFormState({
      draft: base,
      base,
      ...(stableRevision === undefined ? {} : { revision: stableRevision }),
    })
    setSaved(false)
    setFailed(false)
  }

  const save = async (): Promise<void> => {
    if (!formReady || form?.mutate === undefined || ops.length === 0) return
    setSaving(true)
    setSaved(false)
    setFailed(false)
    try {
      const accepted = await form.mutate(ops, formState.revision)
      if (accepted !== true) {
        setFailed(true)
        return
      }
      setFormState((previous) => ({
        ...previous,
        base: previous.draft,
        ...(latestRevision.current === undefined ? {} : { revision: latestRevision.current }),
      }))
      setSaved(true)
      props.onSaved?.()
    } catch {
      setFailed(true)
    } finally {
      setSaving(false)
    }
  }

  const routeFacts = readyReviewers
    ? REVIEW_KINDS.map((kind) => {
        const route = readyReviewers.routes[kind]
        const saved = formReady ? formState.draft[kind] : route.preferred
        const unavailable = !readyReviewers.available.includes(saved)
        return (
          <li key={kind}>
            {`${t(`reviewers.${kind}`)}: ${REVIEWER_LABELS[saved]}${
              unavailable ? ` (${t('reviewers.savedUnavailable')})` : ''
            } · ${reviewerRouteLabel(route, t)}`}
          </li>
        )
      })
    : null

  return (
    <section className="dsh-openspec-rule-card dsh-openspec-reviewers">
      <h4>{t('reviewers.title')}</h4>
      <p className="dsh-openspec-rule-text">{t('reviewers.limits')}</p>
      {readyReviewers === undefined ? (
        <div className="dsh-openspec-reviewers-unavailable">
          <p className="dsh-openspec-rule-text" role="alert">
            {t('reviewers.unavailable')}
          </p>
          {props.onRetry === undefined ? null : (
            <Button type="button" variant="outline" size="sm" onClick={props.onRetry}>
              {t('state.retry')}
            </Button>
          )}
        </div>
      ) : (
        <>
          <p className="dsh-openspec-rule-text">{t('reviewers.note')}</p>
          {stableStatus === 'loading' ? (
            <p className="dsh-openspec-rule-text" role="status">
              {t('reviewers.loading')}
            </p>
          ) : null}
          {stableStatus !== 'loading' && !formReady ? (
            <>
              <p className="dsh-openspec-rule-text" role="status">
                {t('reviewers.readOnlyForm')}
              </p>
              <ul className="dsh-openspec-reviewers-facts">{routeFacts}</ul>
            </>
          ) : null}
          {formReady ? (
            <>
              {!writable ? (
                <p className="dsh-openspec-rule-text" role="status">
                  {t('reviewers.readOnlyProfile')}
                </p>
              ) : null}
              {readyReviewers.available.length === 0 ? (
                <p className="dsh-openspec-rule-text">{t('reviewers.noTools')}</p>
              ) : null}
              <div className="dsh-openspec-reviewers-grid">
                {REVIEW_KINDS.map((kind) => {
                  const current = formState.draft[kind]
                  const label = t(`reviewers.${kind}`)
                  const savedUnavailable = !readyReviewers.available.includes(current)
                  return (
                    <label key={kind} className="dsh-openspec-reviewers-field">
                      <span>{label}</span>
                      <select
                        aria-label={label}
                        value={current}
                        disabled={disabled}
                        onChange={(event) => updateDraft(kind, event.target.value)}
                      >
                        {savedUnavailable ? (
                          <option value={current} disabled>
                            {`${REVIEWER_LABELS[current]} (${t('reviewers.savedUnavailable')})`}
                          </option>
                        ) : null}
                        {readyReviewers.available.map((id) => (
                          <option key={id} value={id}>
                            {REVIEWER_LABELS[id]}
                          </option>
                        ))}
                      </select>
                      <small>{reviewerRouteLabel(readyReviewers.routes[kind], t)}</small>
                    </label>
                  )
                })}
              </div>
              <div className="dsh-openspec-reviewers-actions">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={disabled || !dirty}
                  onClick={() => {
                    void save()
                  }}
                >
                  {saving ? t('reviewers.saving') : t('reviewers.save')}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={disabled || !dirty}
                  onClick={discard}
                >
                  {t('reviewers.discard')}
                </Button>
              </div>
              {saved ? (
                <p className="dsh-openspec-rule-text" role="status">
                  {t('reviewers.saved')}
                </p>
              ) : null}
              {failed ? (
                <p className="dsh-openspec-rule-text" role="alert">
                  {t('reviewers.saveFailed')}
                </p>
              ) : null}
            </>
          ) : null}
        </>
      )}
    </section>
  )
}

/** Fetch the read-only rulebook shown on the plugin row's settings page. */
export function RulebookSettings(props: {
  readonly view: 'summary' | 'page'
  readonly t: Translate
  readonly form?: OpenSpecConfigForm
}): ReactNode {
  const { t } = props
  const [state, setState] = useState<RulebookState>({ phase: 'loading' })
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (props.view !== 'page') return
    let cancelled = false
    setState((previous) => (previous.rulebook === undefined ? { phase: 'loading' } : previous))
    void fetch(RULES_PATH, {
      headers: { accept: 'application/json' },
      credentials: 'same-origin',
    })
      .then(async (response) => {
        if (!response.ok) throw new Error(`${t('rulebook.error')} (${String(response.status)}).`)
        const value = decodeRulebook(await response.json())
        if (value === undefined) throw new Error(t('rulebook.error'))
        if (!cancelled) setState({ phase: 'ready', rulebook: value })
      })
      .catch((error: unknown) => {
        if (!cancelled)
          setState({
            phase: 'error',
            message: error instanceof Error ? error.message : String(error),
          })
      })
    return () => {
      cancelled = true
    }
  }, [attempt, props.view, t])
  if (props.view === 'summary') return <span>{t('rulebook.summary')}</span>
  if (state.phase === 'loading') {
    return (
      <div className="dsh-openspec-rulebook">
        <style>{PANEL_CSS}</style>
        <p className="dsh-openspec-state" role="status">
          {t('rulebook.loading')}
        </p>
      </div>
    )
  }
  if (state.phase === 'error' || state.rulebook === undefined) {
    return (
      <div className="dsh-openspec-rulebook">
        <style>{PANEL_CSS}</style>
        {errorState({
          message: state.message ?? t('rulebook.error'),
          t,
          onRetry: () => setAttempt((value) => value + 1),
        })}
      </div>
    )
  }
  return (
    <RulebookView
      rulebook={state.rulebook}
      t={t}
      onRetry={() => setAttempt((value) => value + 1)}
      reviewerSection={
        <ReviewerSettingsSection
          form={props.form}
          reviewers={state.rulebook.reviewers}
          t={t}
          onRetry={() => setAttempt((value) => value + 1)}
          onSaved={() => setAttempt((value) => value + 1)}
        />
      }
    />
  )
}

function runtimeSummary(runtime: RulebookRuntimeInfo, t: Translate): readonly [string, string][] {
  const selection = runtime.selection
  return [
    [t('rulebook.status'), runtimePhaseLabel(runtime.phase, t)],
    [
      t('rulebook.selection'),
      selection === null
        ? t('status.unavailable')
        : `${selection.source === 'managed' ? t('status.managed') : t('status.external')} ${selection.version} · ${selection.executable}`,
    ],
    [t('rulebook.cache'), runtime.cacheDir ?? t('status.unavailable')],
    [t('rulebook.autoInstall'), runtime.autoInstall ? t('rulebook.on') : t('rulebook.off')],
    [t('rulebook.updateInterval'), `${String(runtime.updateIntervalHours)} h`],
    [
      t('rulebook.exposure'),
      `${t(`status.exposure.${runtime.exposure}`)}${runtime.lastError === null ? '' : ` · ${runtime.lastError}`}`,
    ],
  ]
}

function RulebookWorkflowCard(props: {
  readonly workflow: RulebookWorkflowInfo
  readonly t: Translate
}): ReactNode {
  const { workflow, t } = props
  return (
    <article key={workflow.id} className="dsh-openspec-rule-card" data-workflow={workflow.id}>
      <div className="dsh-openspec-rule-card-head">
        <h4>{workflow.label}</h4>
        <span className="dsh-openspec-rule-badge" data-custom={workflow.custom ? 'true' : 'false'}>
          {workflow.custom ? t('rulebook.custom') : t('rulebook.officialOnly')}
        </span>
      </div>
      <dl className="dsh-openspec-rule-facts">
        <dt>{t('rulebook.skill')}</dt>
        <dd>
          <code>{workflow.skill}</code>
        </dd>
        <dt>{t('rulebook.draft')}</dt>
        <dd>{workflow.draft === null ? t('rulebook.noDraft') : <code>{workflow.draft}</code>}</dd>
      </dl>
      <h5>{workflow.custom ? t('rulebook.instructions') : t('rulebook.noCustom')}</h5>
      {workflow.custom ? (
        <pre className="dsh-openspec-rule-code">{workflow.instructions}</pre>
      ) : (
        <p className="dsh-openspec-rule-text">{workflow.instructions}</p>
      )}
      {workflow.notes.length === 0 ? null : (
        <>
          <h5>{t('rulebook.behavior')}</h5>
          <ul className="dsh-openspec-rule-notes">
            {workflow.notes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        </>
      )}
    </article>
  )
}

/** Pure rendering of one fetched rulebook; used by the settings slot and tests. */
export function RulebookView(props: {
  readonly rulebook: OpenSpecRulebookInfo
  readonly t: Translate
  readonly onRetry?: () => void
  readonly reviewerSection?: ReactNode
}): ReactNode {
  const { rulebook, t } = props
  return (
    <div className="dsh-openspec-rulebook">
      <style>{PANEL_CSS}</style>
      {props.reviewerSection}
      <header className="dsh-openspec-rulebook-header">
        <div>
          <h3>{t('rulebook.title')}</h3>
          <p>{t('rulebook.readOnly')}</p>
        </div>
      </header>
      <section className="dsh-openspec-rule-card">
        <h4>{t('rulebook.runtime')}</h4>
        {rulebook.runtime === null ? (
          <p className="dsh-openspec-rule-text">{t('rulebook.runtimeUnavailable')}</p>
        ) : (
          <dl className="dsh-openspec-rule-facts">
            {runtimeSummary(rulebook.runtime, t).map(([label, value]) => (
              <Fragment key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </Fragment>
            ))}
          </dl>
        )}
      </section>
      {rulebook.workflows.map((workflow) => RulebookWorkflowCard({ workflow, t }))}
    </div>
  )
}

/** The composer handoff: one draft, never a submit. */
export function createHandoff(
  sessions: Sessions | undefined,
  conversation: Conversation | undefined,
  sidebarRight: SidebarRightFace,
): PanelHandoff {
  return {
    draft(sessionId, text) {
      const actx = sessions?.scope(sessionId)
      if (actx === undefined || conversation === undefined) {
        throw new Error('The session is not open, so the command line was not filled.')
      }
      conversation.input.for(actx).setDraft(text)
    },
    open(address) {
      sidebarRight.openResource(address)
    },
    startReview(sessionId, text) {
      const actx = sessions?.scope(sessionId)
      if (actx === undefined || conversation === undefined) return
      const input = conversation.input.for(actx)
      const snapshot = input.state?.getSnapshot()
      const actions = input.actions
      if (snapshot === undefined || actions === undefined) {
        input.setDraft(text)
        return
      }
      const free =
        snapshot.draft.trim() === '' &&
        snapshot.attachmentIds.length === 0 &&
        snapshot.occurrences.length === 0 &&
        snapshot.phase === 'plain'
      if (free) {
        if (actions.captureInsertion().draftRev !== snapshot.draftRev) return
        actions.setDraft(text)
        queueMicrotask(() => {
          const current = input.state?.getSnapshot()
          if (current?.phase === 'plain' && current.draft === text) actions.submit()
        })
        return
      }
      const binding = sessions?.binding?.(sessionId)
      const append = conversation.input.requestDraftInitialization
      if (append !== undefined && binding !== undefined) {
        try {
          const outcome = append.call(conversation.input, binding, {
            prompt: snapshot.draft !== '' && !snapshot.draft.endsWith('\n') ? `\n${text}` : text,
            whenDraftExists: 'append',
          })
          if (outcome !== 'blocked') return
        } catch {
          // Fall through to the plain-text append below.
        }
      }
      if (
        snapshot.attachmentIds.length === 0 &&
        snapshot.occurrences.length === 0 &&
        snapshot.phase === 'plain'
      ) {
        input.setDraft(
          snapshot.draft !== '' && !snapshot.draft.endsWith('\n')
            ? `${snapshot.draft}\n${text}`
            : `${snapshot.draft}${text}`,
        )
      }
    },
  }
}

/** The one continuation prompt that starts the configured independent spec review. */
function reviewPrompt(change: string): string {
  return `Continue the OpenSpec change ${change}: run the configured independent spec review for the current plan and return the verdict.`
}

/**
 * The one archive action: the click is the authorization, the Host archives the
 * change, and its archived name opens in its own tab when the Host identified
 * the new row. The workspace the card was painted for travels with the click,
 * so a card from a root the session already left is refused instead of
 * archiving a same-named change elsewhere. Without an address the caller
 * refreshes its list instead.
 */
async function archiveChange(
  sessionId: string,
  name: string,
  open: (address: string) => void,
  workspace?: string,
): Promise<void> {
  const archived = await requestArchive(sessionId, name, workspace)
  if (archived.name !== undefined) open(archivedChangeAddress(archived.name))
}

/** Dispatch the tab body by its canonical address; owns the one style block. */
export function OpenSpecTab(props: TabBodyProps): ReactNode {
  const { tab } = props.useTabInfo()
  const target = openSpecTarget(tab.navigation.address)
  const t = props.t ?? fallbackTranslate
  // At startup the tab mounts before the session finishes opening, and a read
  // then reaches a Host that does not know the session yet: wait for it.
  const sessionOpen = (props.useSession ?? alwaysOpenSession)(
    (snapshot) => snapshot.openState === 'open',
  )
  if (target === undefined) return null
  if (!sessionOpen) {
    return (
      <>
        <style>{PANEL_CSS}</style>
        <div className="dsh-openspec-panel">
          <div className="dsh-openspec-scroll">{loadingLine(t)}</div>
        </div>
      </>
    )
  }
  const draft = (text: string): void => {
    props.handoff?.draft(props.sessionId, text)
  }
  const open = (address: string): void => {
    const action = tab.actions.openResource
    if (typeof action === 'function') action(address)
    else props.handoff?.open(address)
  }
  let body: ReactNode
  if (target.view === 'root') {
    body = (
      <RootBody
        tab={tab}
        initialSegment={target.segment}
        sessionId={props.sessionId}
        t={t}
        draft={draft}
        open={open}
        storage={props.storage}
        useResource={props.useResource}
      />
    )
  } else if (target.view === 'change') {
    body = (
      <ChangeBody
        tab={tab}
        name={target.name}
        archived={target.archived === true}
        initialArtifact={target.artifact}
        sessionId={props.sessionId}
        t={t}
        draft={draft}
        open={open}
        handoff={props.handoff}
        useResource={props.useResource}
      />
    )
  } else {
    body = (
      <CapabilityBody
        tab={tab}
        id={target.id}
        sessionId={props.sessionId}
        t={t}
        open={open}
        useResource={props.useResource}
      />
    )
  }
  return (
    <>
      <style>{PANEL_CSS}</style>
      {body}
    </>
  )
}

/**
 * Hold this view's session for as long as it is mounted. The panel's views are
 * the page's current connection: the last one unmounting drops the confirmed
 * binding, so a remount cannot paint a workspace the Host changed meanwhile.
 */
function useSessionHold(sessionId: string): void {
  useEffect(() => holdSessionBinding(sessionId), [sessionId])
}

/**
 * Clear one view when the Host reports that the session itself is gone. Every
 * mounted view hears it, so a counter, preview or named-part refusal clears the
 * rows and artifact beside it, not just the read that failed.
 */
function useBindingLoss(sessionId: string | undefined, lose: (message: string) => void): void {
  const latest = useRef(lose)
  latest.current = lose
  useEffect(() => {
    if (sessionId === undefined) return undefined
    return onBindingNotice((notice) => {
      if (notice.kind === 'lost' && notice.sessionId === sessionId) latest.current(notice.message)
    })
  }, [sessionId])
}

/**
 * Hear the page's two data-reset signals: a rebound means the session's root
 * moved (the previous binding is foreign), and an invalidation means a write
 * this page saw expired the mounted views of one workspace. Both arrive for
 * every mounted view at once, so each clears its own state centrally.
 */
function useBindingEvents(
  sessionId: string | undefined,
  events: {
    rebound(): void
    /** A write expired the data this view shows for its confirmed workspace. */
    invalidated?(): void
  },
): void {
  const latest = useRef(events)
  latest.current = events
  useEffect(() => {
    if (sessionId === undefined) return undefined
    return onBindingNotice((notice) => {
      if (notice.kind === 'rebound' && notice.sessionId === sessionId) {
        latest.current.rebound()
        return
      }
      if (notice.kind !== 'invalidated') return
      // A write's own view hears it by session; another session by workspace.
      const mine =
        notice.workspace === undefined
          ? notice.sessionId === sessionId
          : notice.workspace === workspaceOf(sessionId)
      if (mine) latest.current.invalidated?.()
    })
  }, [sessionId])
}

/**
 * A panel read that keeps its latest request when refresh runs repeatedly.
 *
 * After the current connection's binding is confirmed, the page-memory value
 * for that session paints at once with a refreshing indicator; before that the
 * view starts on the loading line and the first response supplies the rows (the
 * Host may answer it from a warm snapshot). A re-read leaves the last ready
 * value on screen and flags `refreshing`; a background failure keeps that
 * content and reports its cause for Retry. A stale reply cannot replace a newer
 * one, a reply for a binding the panel left paints nothing, and a lost session
 * clears the shown content.
 */
function useRead<T>(
  read: (fresh: ReadFreshness) => Promise<T>,
  seed?: { readonly sessionId: string; readonly view: ReadView },
): ReadHandle<T> {
  const seeded = seed === undefined ? undefined : confirmedSnapshot<T>(seed.sessionId, seed.view)
  const [state, setState] = useState<ReadState<T>>(
    seeded === undefined ? LOADING : { phase: 'ready', value: seeded },
  )
  const [refreshing, setRefreshing] = useState(seeded !== undefined)
  const [failure, setFailure] = useState<string | undefined>(undefined)
  const sequence = useRef(0)
  const shown = useRef<T | undefined>(seeded)
  // The last read's cause, so a snapshot seeded by another view keeps it.
  const failed = useRef<string | undefined>(undefined)
  // Whether this read ever ran, so a root change reloads the views that had
  // data without starting the segments the user never opened.
  const started = useRef(false)
  // A read is in flight; a write invalidation then lets that read re-check
  // itself instead of starting a second one for the same data.
  const busy = useRef(false)
  if (state.phase === 'ready') shown.current = state.value
  const reset = (): void => {
    sequence.current += 1
    shown.current = undefined
    failed.current = undefined
    busy.current = false
    setState(LOADING)
    setFailure(undefined)
    setRefreshing(false)
  }
  const lose = (message: string): void => {
    sequence.current += 1
    shown.current = undefined
    failed.current = undefined
    busy.current = false
    setState({ phase: 'error', message })
    setFailure(undefined)
    setRefreshing(false)
  }
  const seedView = seed?.view
  const seedSession = seed?.sessionId
  useBindingLoss(seedSession, lose)
  useEffect(() => {
    if (seedSession === undefined || seedView === undefined) return undefined
    return onBindingNotice((notice) => {
      // A confirmation observed by any view of this connection may seed a view
      // that has nothing to show yet; its own verification still runs.
      if (notice.kind !== 'confirmed' || notice.sessionId !== seedSession) return
      if (shown.current !== undefined) return
      const snapshot = confirmedSnapshot<T>(seedSession, seedView)
      if (snapshot === undefined) return
      shown.current = snapshot
      setState({ phase: 'ready', value: snapshot })
      if (failed.current === undefined) {
        setRefreshing(true)
        return
      }
      // This view's read failed and nothing is in flight: the snapshot paints
      // with its cause and Retry, not an endless refreshing indicator.
      setFailure(failed.current)
    })
  }, [seedSession, seedView])
  const reload = (fresh: ReadFreshness = false): void => {
    const current = sequence.current + 1
    sequence.current = current
    started.current = true
    busy.current = true
    if (shown.current === undefined) setState(LOADING)
    else setRefreshing(true)
    read(fresh).then(
      (value) => {
        if (sequence.current !== current) return
        busy.current = false
        shown.current = value
        failed.current = undefined
        setState({ phase: 'ready', value })
        setFailure(undefined)
        setRefreshing(false)
      },
      (error: unknown) => {
        if (sequence.current !== current) return
        busy.current = false
        if (error instanceof StaleBindingError) return
        const message = error instanceof Error ? error.message : String(error)
        if (error instanceof SessionLostError) {
          lose(message)
          return
        }
        failed.current = message
        if (shown.current === undefined) setState({ phase: 'error', message })
        else setFailure(message)
        setRefreshing(false)
      },
    )
  }
  useBindingEvents(seedSession, {
    rebound() {
      // The previous binding is foreign: clear it at once. The root reloads
      // the selected read after this notice, and a preloaded segment reloads
      // when the user opens it, so no stale frame survives.
      reset()
    },
    invalidated() {
      // A read still in flight carries the post-write version and re-checks
      // itself; a quiet view must re-read its own data.
      if (!started.current || busy.current || shown.current === undefined) return
      reload(true)
    },
  })
  const apply = (update: (value: T) => T): void => {
    if (shown.current === undefined) return
    const next = update(shown.current)
    shown.current = next
    setState({ phase: 'ready', value: next })
  }
  return { state, refreshing, failure, reload, apply, reset }
}

/** One panel read's state, its background failure, and the way to run it again. */
interface ReadHandle<T> {
  readonly state: ReadState<T>
  readonly refreshing: boolean
  readonly failure: string | undefined
  reload(fresh?: ReadFreshness): void
  apply(update: (value: T) => T): void
  /** Drop the shown value and any pending reply; a root change or loss calls it. */
  reset(): void
}

/**
 * A two-phase read: the fast response paints the header and requested content,
 * then the extra response fills the dependent parts. A stale reply from either
 * phase cannot replace a newer paint, and a failure after the first paint keeps
 * the shown content and reports its cause.
 */
function usePartialRead<T, F, X>(options: {
  readonly sessionId?: string
  readonly fast: (fresh: ReadFreshness) => Promise<F>
  readonly rest: () => Promise<X>
  /** Paint the fast response; the previous value lets a refresh keep loaded parts. */
  readonly initial: (fast: F, previous: T | undefined) => T
  readonly merge: (fast: F, rest: X) => T
  /** Whether the fast response still waits for the extra read; an older Host needs none. */
  readonly needsRest?: (fast: F) => boolean
}): ReadHandle<T> {
  const [state, setState] = useState<ReadState<T>>(LOADING)
  const [refreshing, setRefreshing] = useState(false)
  const [failure, setFailure] = useState<string | undefined>(undefined)
  const sequence = useRef(0)
  const shown = useRef<T | undefined>(undefined)
  const started = useRef(false)
  const busy = useRef(false)
  if (state.phase === 'ready') shown.current = state.value
  const lose = (message: string): void => {
    sequence.current += 1
    shown.current = undefined
    busy.current = false
    setState({ phase: 'error', message })
    setFailure(undefined)
    setRefreshing(false)
  }
  const fail = (error: unknown): void => {
    busy.current = false
    if (error instanceof StaleBindingError) return
    const message = error instanceof Error ? error.message : String(error)
    if (error instanceof AbsentItemError) {
      lose(message)
      return
    }
    if (error instanceof SessionLostError) {
      lose(message)
      return
    }
    if (shown.current === undefined) setState({ phase: 'error', message })
    else setFailure(message)
    setRefreshing(false)
  }
  useBindingLoss(options.sessionId, lose)
  const reset = (): void => {
    sequence.current += 1
    shown.current = undefined
    busy.current = false
    setState(LOADING)
    setFailure(undefined)
    setRefreshing(false)
  }
  const reload = (fresh: ReadFreshness = false): void => {
    const current = sequence.current + 1
    sequence.current = current
    started.current = true
    busy.current = true
    if (shown.current === undefined) setState(LOADING)
    else setRefreshing(true)
    options.fast(fresh).then(
      (fast) => {
        if (sequence.current !== current) return
        busy.current = false
        // The fast response replaces the header; parts it defers keep their last
        // successful content until the extra read replaces them, so a failed
        // second stage never erases already loaded history or requirements.
        const painted = options.initial(fast, shown.current)
        shown.current = painted
        setState({ phase: 'ready', value: painted })
        setFailure(undefined)
        if (options.needsRest !== undefined && !options.needsRest(fast)) {
          setRefreshing(false)
          return
        }
        setRefreshing(true)
        busy.current = true
        void options.rest().then(
          (rest) => {
            if (sequence.current !== current) return
            busy.current = false
            const merged = options.merge(fast, rest)
            shown.current = merged
            setState({ phase: 'ready', value: merged })
            setRefreshing(false)
          },
          (error: unknown) => {
            if (sequence.current !== current) return
            fail(error)
          },
        )
      },
      (error: unknown) => {
        if (sequence.current !== current) return
        fail(error)
      },
    )
  }
  useBindingEvents(options.sessionId, {
    rebound() {
      if (!started.current) return
      reset()
      reload()
    },
    invalidated() {
      if (!started.current || busy.current || shown.current === undefined) return
      reload(true)
    },
  })
  const apply = (update: (value: T) => T): void => {
    if (shown.current === undefined) return
    const next = update(shown.current)
    shown.current = next
    setState({ phase: 'ready', value: next })
  }
  return { state, refreshing, failure, reload, apply, reset }
}

/**
 * Publish the tab's refresh command and re-read on the hidden -> visible edge.
 * One registration per body; the effect cleanup disposes it.
 */
function useTabRefresh(tab: TabFace, verify: () => void, resume: () => void): void {
  const latestVerify = useRef(verify)
  latestVerify.current = verify
  const latestResume = useRef(resume)
  latestResume.current = resume
  useEffect(
    () => tab.actions.bindCommands({ refresh: () => latestVerify.current() }),
    [tab.actions],
  )
  const wasVisible = useRef(tab.visible)
  useEffect(() => {
    if (tab.visible && !wasVisible.current) latestResume.current()
    wasVisible.current = tab.visible
  }, [tab.visible])
}

/** One re-read after the last observed file change. */
const LIVE_DEBOUNCE_MS = 300

interface WatchState {
  settled: boolean
  live: boolean
  sawLoading: boolean
  baseline?: string
}

/** A watch on a directory (not a known file) whose failure reports no provider. */
function isDirectoryWatch(address: string): boolean {
  const match = /^dsh-resource:\/\/file\/session\/[^/]+\/(.*)$/u.exec(address)
  const path = match?.[1] ?? address
  return (
    path === 'openspec/changes' ||
    path.endsWith('/specs') ||
    path.endsWith('/reviews') ||
    path.endsWith('/design/approved') ||
    /^openspec\/changes\/[^/]+$/u.test(path)
  )
}

/**
 * One hidden, no-output observation of a workspace file or directory entry.
 *
 * Its first non-loading report settles the view's observation batch and states
 * whether the target is observable and whether the provider proved continuity
 * from the last version this page saw. Later version changes, appearances after
 * a failure/absence, and live -> failed/absent transitions report a change.
 */
export function FileWatch(props: {
  readonly address: string
  readonly useResource: UseResource
  settle(address: string, observable: boolean, continuous: boolean): void
  change(version?: string, previousVersion?: string): void
}): null {
  const file = props.useResource(props.address)
  const state = useRef<WatchState>({ settled: false, live: false, sawLoading: false })
  const settled = useRef(props.settle)
  settled.current = props.settle
  const changed = useRef(props.change)
  changed.current = props.change
  const status = file.status
  const version = file.value?.version
  useEffect(() => {
    const current = state.current
    if (status === 'loading') {
      current.sawLoading = true
      return
    }
    if (!current.settled) {
      current.settled = true
      current.baseline = version
      current.live = status === 'live'
      if (status !== 'live' || version === undefined) {
        const previouslyObserved = hasObservedVersion(props.address)
        forgetObservedVersion(props.address)
        settled.current(
          props.address,
          status === 'live' ||
            (status === 'failed' &&
              !isDirectoryWatch(props.address) &&
              (current.sawLoading || previouslyObserved)),
          false,
        )
        return
      }
      const continuity = rememberObservedVersion(props.address, version)
      settled.current(props.address, true, continuity === 'continued')
      // A resumed view whose remembered version already moved sees the same
      // signal a live bump would produce: one changed report after settling.
      if (continuity === 'changed') changed.current(version)
      return
    }
    if (status === 'live') {
      if (!current.live) {
        if (version !== undefined) rememberObservedVersion(props.address, version)
        changed.current(version)
        current.baseline = version
        current.live = true
      } else if (version !== current.baseline) {
        current.baseline = version
        if (version !== undefined) rememberObservedVersion(props.address, version)
        changed.current(version)
      }
      return
    }
    if (current.live) {
      current.live = false
      const previous = current.baseline
      forgetObservedVersion(props.address)
      changed.current(undefined, previous)
    }
  }, [status, version])
  return null
}

/** Coordinates the first observation of every subscription a view renders. */
interface ObservationBatch {
  add(addresses: readonly string[]): void
  settle(address: string, observable: boolean, continuous: boolean): void
  confirmed(): void
  discard(): void
  clear(): void
}

/**
 * The view owns one batch at a time. Every address it renders joins the open
 * batch; only when all joined addresses have reported once and the provider
 * could not prove continuity is one post-subscription check scheduled. A newly
 * discovered address opens a new batch, so even staggered first reports cannot
 * schedule one read per file.
 */
function createObservationBatch(reconcile: () => void): ObservationBatch {
  const known = new Set<string>()
  const pending = new Set<string>()
  let observable = false
  let unproven = false
  let closed = true
  const unconfirmed = new Set<string>()
  return {
    add(addresses) {
      const present = new Set(addresses)
      for (const address of [...known]) {
        if (present.has(address)) continue
        known.delete(address)
        pending.delete(address)
        unconfirmed.delete(address)
        forgetObservedVersion(address)
      }
      let added = false
      for (const address of addresses) {
        if (known.has(address)) continue
        known.add(address)
        pending.add(address)
        added = true
      }
      if (added) closed = false
    },
    settle(address, live, continuous) {
      if (closed || !pending.delete(address)) return
      if (live) observable = true
      if (!continuous) {
        unproven = true
        unconfirmed.add(address)
      } else {
        unconfirmed.delete(address)
      }
      if (pending.size > 0) return
      // One check when subscriptions became ready without proven continuity;
      // later changes report through the debounced reload, not this batch.
      const fire = observable && unproven
      observable = false
      unproven = false
      closed = true
      if (fire) reconcile()
    },
    confirmed() {
      unconfirmed.clear()
    },
    discard() {
      for (const address of unconfirmed) forgetObservedVersion(address)
      unconfirmed.clear()
    },
    clear() {
      known.clear()
      pending.clear()
      observable = false
      unproven = false
      closed = true
    },
  }
}

/** View-level observation bookkeeping; all of it disposed with the body. */
function useObservation(reconcile: () => void): {
  add(addresses: readonly string[]): void
  settle(address: string, observable: boolean, continuous: boolean): void
  change(): void
  confirmed(): void
} {
  const batch = useRef<ObservationBatch | undefined>(undefined)
  if (batch.current === undefined) batch.current = createObservationBatch(reconcile)
  const disposed = useRef(false)
  useEffect(
    () => () => {
      disposed.current = true
      batch.current?.discard()
      batch.current?.clear()
    },
    [],
  )
  return {
    add(addresses) {
      if (!disposed.current) batch.current?.add(addresses)
    },
    settle(address, observable, continuous) {
      if (!disposed.current) batch.current?.settle(address, observable, continuous)
    },
    change() {
      if (!disposed.current) reconcile()
    },
    confirmed() {
      batch.current?.confirmed()
    },
  }
}

/** Schedule one debounced route re-read; later calls reset the 300 ms window. */
function useLiveReload(reload: () => void): (() => void) & { cancel(): void } {
  const latest = useRef(reload)
  latest.current = reload
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(
    () => () => {
      if (timer.current !== undefined) clearTimeout(timer.current)
      timer.current = undefined
    },
    [],
  )
  const schedule = (() => {
    if (timer.current !== undefined) clearTimeout(timer.current)
    timer.current = setTimeout(() => {
      timer.current = undefined
      latest.current()
    }, LIVE_DEBOUNCE_MS)
  }) as (() => void) & { cancel(): void }
  schedule.cancel = () => {
    if (timer.current !== undefined) clearTimeout(timer.current)
    timer.current = undefined
  }
  return schedule
}

/** One named read a change detail performs after its first paint. */
type ChangePart = 'bodies' | 'deltas' | 'tasks' | 'commit' | 'progress'

interface ChangeReadOptions {
  readonly sessionId?: string
  readonly fast: (fresh: ReadFreshness, artifact?: ArtifactKind) => Promise<ChangeHeaderResponse>
  /** The older single extra read, used when the Host does not serve parts. */
  readonly rest: () => Promise<ChangeExtraResponse>
  readonly bodies: (fresh: ReadFreshness) => Promise<PartRead<ChangeBodies>>
  readonly deltas: (fresh: ReadFreshness) => Promise<PartRead<readonly Delta[]>>
  readonly tasks: (fresh: ReadFreshness) => Promise<PartRead<readonly TaskFile[]>>
  readonly commit: (fresh: ReadFreshness) => Promise<PartRead<CommitFact | null>>
  readonly progress: (fresh: ReadFreshness) => Promise<PartRead<ChangeCliProgress>>
  readonly onProgress?: (workspace?: string) => void
}

/** The named reads the selected artifact needs; the commit fact always does. */
function changePartsFor(
  detail: ChangeDetail,
  artifact: ArtifactKind | undefined,
): readonly ChangePart[] {
  const kind = artifact ?? detail.initial ?? initialArtifact(detail)
  const parts: ChangePart[] = ['bodies', 'commit']
  if ((detail.pending ?? []).includes('progress')) parts.push('progress')
  if (kind === 'specs') parts.push('deltas')
  if (kind === 'tasks') parts.push('tasks')
  return parts
}

/**
 * The change detail's first paint plus its named after-paint reads.
 *
 * The header and the requested artifact render as soon as the fast response
 * settles. The other bodies, the structured deltas, the task files and the
 * commit fact are then requested only when the selected artifact needs them and
 * merged as each completes; a failed named read keeps the shown detail and
 * reports its cause. A Host that does not advertise parts is read through the
 * one older extra request instead.
 */
function useChangeRead(options: ChangeReadOptions): ReadHandle<ChangeDetail> & {
  ensure(artifact?: ArtifactKind): void
  absent(message: string): void
} {
  const [state, setState] = useState<ReadState<ChangeDetail>>(LOADING)
  const [refreshing, setRefreshing] = useState(false)
  const [failure, setFailure] = useState<string | undefined>(undefined)
  const sequence = useRef(0)
  const shown = useRef<ChangeDetail | undefined>(undefined)
  const base = useRef<ChangeDetail | undefined>(undefined)
  const parts = useRef<ChangeParts>({})
  const requested = useRef(new Set<ChangePart>())
  const artifactRequests = useRef(new Set<ArtifactKind>())
  const partFreshness = useRef<ReadFreshness>(false)
  const due = useRef(new Set<ChangePart>())
  const failures = useRef(new Map<string, string>())
  // Only a Host that advertised parts is asked for them; an older one uses rest.
  const servesParts = useRef(false)
  // The binding the retained parts and the painted header describe. A part from
  // another workspace or version never replaces the fresh selected artifact.
  const binding = useRef<{ workspace?: string; version?: number }>({})
  // Last successful task files for this workspace, kept until a fresh tasks
  // part replaces them so a recoverable save failure never blanks the content.
  const staleTaskFiles = useRef<
    | {
        readonly taskFiles: NonNullable<ChangeDetail['taskFiles']>
        readonly modified?: string
      }
    | undefined
  >(undefined)
  const started = useRef(false)
  const busy = useRef(false)
  if (state.phase === 'ready') shown.current = state.value
  const publish = (): void => {
    if (base.current === undefined) return
    const merged = mergeChangeParts(base.current, parts.current)
    const fallback = staleTaskFiles.current
    const painted =
      fallback !== undefined && parts.current.taskFiles === undefined
        ? {
            ...merged,
            taskFiles: fallback.taskFiles,
            ...(fallback.modified === undefined ? {} : { modified: fallback.modified }),
          }
        : merged
    shown.current = painted
    setState({ phase: 'ready', value: painted })
  }
  const lose = (message: string): void => {
    sequence.current += 1
    shown.current = undefined
    base.current = undefined
    parts.current = {}
    binding.current = {}
    staleTaskFiles.current = undefined
    requested.current.clear()
    artifactRequests.current.clear()
    due.current.clear()
    failures.current.clear()
    busy.current = false
    setState({ phase: 'error', message })
    setFailure(undefined)
    setRefreshing(false)
  }
  useBindingLoss(options.sessionId, lose)
  const fail = (error: unknown): void => {
    busy.current = false
    if (error instanceof StaleBindingError) return
    const message = error instanceof Error ? error.message : String(error)
    if (error instanceof AbsentItemError) {
      lose(message)
      return
    }
    if (error instanceof SessionLostError) {
      lose(message)
      return
    }
    if (shown.current === undefined) setState({ phase: 'error', message })
    else setFailure(message)
    setRefreshing(false)
  }
  const settlePart = (part: ChangePart): void => {
    if (!due.current.delete(part)) return
    if (due.current.size === 0) {
      busy.current = false
      setRefreshing(false)
    }
  }
  const requestPart = (part: ChangePart): void => {
    if (requested.current.has(part)) return
    requested.current.add(part)
    const current = sequence.current
    const read: Promise<PartRead<unknown>> =
      part === 'bodies'
        ? options.bodies(partFreshness.current)
        : part === 'deltas'
          ? options.deltas(partFreshness.current)
          : part === 'tasks'
            ? options.tasks(partFreshness.current)
            : part === 'progress'
              ? options.progress(partFreshness.current)
              : options.commit(partFreshness.current)
    void read.then(
      (value) => {
        if (sequence.current !== current) return
        // The part's own response carries the binding it was read for; only an
        // older Host needs the painted one as its fallback.
        const bound = binding.current
        const workspace = value.workspace ?? bound.workspace
        const version = value.version ?? bound.version
        const tagged = {
          ...(workspace === undefined ? {} : { workspace }),
          ...(version === undefined ? {} : { version }),
        }
        if (part === 'bodies')
          parts.current = {
            ...parts.current,
            bodies: value.value as ChangeBodies,
            ...tagged,
          }
        else if (part === 'deltas')
          parts.current = {
            ...parts.current,
            deltas: value.value as readonly Delta[],
            ...tagged,
          }
        else if (part === 'tasks') {
          staleTaskFiles.current = undefined
          parts.current = {
            ...parts.current,
            taskFiles: value.value as readonly TaskFile[],
            ...tagged,
          }
        } else if (part === 'progress')
          parts.current = {
            ...parts.current,
            progress: value.value as ChangeCliProgress,
            ...tagged,
          }
        else
          parts.current = { ...parts.current, commit: value.value as CommitFact | null, ...tagged }
        failures.current.delete(part)
        setFailure(
          failures.current.size === 0 ? undefined : [...failures.current.values()].join(' '),
        )
        publish()
        if (part === 'progress') options.onProgress?.(workspace)
        settlePart(part)
      },
      (error: unknown) => {
        if (sequence.current !== current) return
        if (error instanceof StaleBindingError) return
        if (error instanceof AbsentItemError) {
          fail(error)
          return
        }
        if (error instanceof SessionLostError) {
          fail(error)
          return
        }
        const message = error instanceof Error ? error.message : String(error)
        failures.current.set(part, message)
        setFailure([...failures.current.values()].join(' '))
        settlePart(part)
      },
    )
  }
  const ensure = (artifact?: ArtifactKind): void => {
    if (base.current === undefined || !servesParts.current) return
    for (const part of changePartsFor(base.current, artifact)) {
      requestPart(part)
    }
    if (artifact === undefined) return
    const effective = mergeChangeParts(base.current, parts.current)
    if (artifact === 'specs') {
      const loaded = effective.specs.length > 0 || (effective.deltas?.length ?? 0) > 0
      if (
        loaded ||
        !hasArtifact(effective, 'specs') ||
        !(effective.pending ?? []).some((part) => part === 'bodies' || part === 'deltas') ||
        artifactRequests.current.has('specs')
      ) {
        return
      }
      // The selected Specs artifact is confirmed present but its bodies may be
      // held or failed: read it independently so the tab can paint its text.
      artifactRequests.current.add('specs')
      const current = sequence.current
      void options.fast(false, 'specs').then(
        (response) => {
          if (sequence.current !== current) return
          const next = response.change
          const bound = binding.current
          if (
            (next.workspace !== undefined &&
              bound.workspace !== undefined &&
              next.workspace !== bound.workspace) ||
            (next.version !== undefined &&
              bound.version !== undefined &&
              next.version < bound.version)
          ) {
            return
          }
          if (next.specs.length === 0 && next.deltas === undefined) return
          const currentDetail = base.current
          if (currentDetail === undefined) return
          base.current = {
            ...currentDetail,
            ...(next.specs.length === 0 ? {} : { specs: next.specs }),
            ...(next.deltas === undefined ? {} : { deltas: next.deltas }),
            ...(next.modified === null ? {} : { modified: next.modified }),
          }
          failures.current.delete('artifact:specs')
          setFailure(
            failures.current.size === 0 ? undefined : [...failures.current.values()].join(' '),
          )
          publish()
        },
        (error: unknown) => {
          if (sequence.current !== current) return
          if (error instanceof StaleBindingError) return
          if (error instanceof AbsentItemError) {
            fail(error)
            return
          }
          if (error instanceof SessionLostError) {
            fail(error)
            return
          }
          const message = error instanceof Error ? error.message : String(error)
          failures.current.set('artifact:specs', message)
          setFailure([...failures.current.values()].join(' '))
        },
      )
      return
    }
    if (
      effective.artifacts[artifact] !== null ||
      !hasArtifact(effective, artifact) ||
      !(effective.pending ?? []).includes('bodies') ||
      artifactRequests.current.has(artifact)
    ) {
      return
    }
    // The fast header confirmed this artifact exists but deferred its body:
    // read it on demand so a held or failed bodies peer cannot hide it.
    artifactRequests.current.add(artifact)
    const current = sequence.current
    const readArtifact = options.fast(false, artifact)
    void readArtifact.then(
      (response) => {
        if (sequence.current !== current) return
        const next = response.change
        const bound = binding.current
        if (
          (next.workspace !== undefined &&
            bound.workspace !== undefined &&
            next.workspace !== bound.workspace) ||
          (next.version !== undefined &&
            bound.version !== undefined &&
            next.version < bound.version)
        ) {
          return
        }
        const body = next.artifacts[artifact]
        if (body === null || base.current === undefined) return
        base.current = {
          ...base.current,
          artifacts: { ...base.current.artifacts, [artifact]: body },
          ...(next.modified === null ? {} : { modified: next.modified }),
        }
        failures.current.delete(`artifact:${artifact}`)
        setFailure(
          failures.current.size === 0 ? undefined : [...failures.current.values()].join(' '),
        )
        publish()
      },
      (error: unknown) => {
        if (sequence.current !== current) return
        if (error instanceof StaleBindingError) return
        if (error instanceof AbsentItemError) {
          fail(error)
          return
        }
        if (error instanceof SessionLostError) {
          fail(error)
          return
        }
        const message = error instanceof Error ? error.message : String(error)
        failures.current.set(`artifact:${artifact}`, message)
        setFailure([...failures.current.values()].join(' '))
      },
    )
  }
  const reload = (fresh: ReadFreshness = false): void => {
    const current = sequence.current + 1
    sequence.current = current
    started.current = true
    busy.current = true
    artifactRequests.current.clear()
    if (shown.current === undefined) setState(LOADING)
    else setRefreshing(true)
    options.fast(fresh).then(
      (fast) => {
        if (sequence.current !== current) return
        const previous = binding.current
        const next = { workspace: fast.change.workspace, version: fast.change.version }
        const moved =
          (previous.workspace !== undefined &&
            next.workspace !== undefined &&
            previous.workspace !== next.workspace) ||
          (previous.version !== undefined &&
            next.version !== undefined &&
            previous.version !== next.version)
        // Data retained for another workspace or version is obsolete: the fresh
        // header and its selected artifact replace it until its parts arrive.
        if (moved) {
          parts.current = {}
          staleTaskFiles.current = undefined
          if (
            previous.workspace !== undefined &&
            previous.workspace === next.workspace &&
            shown.current?.taskFiles !== undefined &&
            shown.current.taskFiles.length > 0
          ) {
            staleTaskFiles.current = {
              taskFiles: shown.current.taskFiles,
              ...(shown.current.modified == null ? {} : { modified: shown.current.modified }),
            }
          }
        }
        binding.current = next
        base.current = fast.change
        // Keep the previously merged parts visible while their replacement
        // arrives; the pending list is rebuilt from the fresh header.
        requested.current.clear()
        failures.current.clear()
        due.current.clear()
        servesParts.current = fast.parts === true
        setFailure(undefined)
        publish()
        if (fast.parts === true) {
          // Parts carry only a save observation token; a manual Refresh has
          // already confirmed its membership/version in the header read.
          partFreshness.current = typeof fresh === 'object' ? fresh : false
          setRefreshing(true)
          for (const part of changePartsFor(fast.change, undefined)) {
            due.current.add(part)
          }
          ensure()
          partFreshness.current = false
          if (due.current.size === 0) {
            busy.current = false
            setRefreshing(false)
          }
          return
        }
        if (fast.pending.length === 0) {
          busy.current = false
          setRefreshing(false)
          return
        }
        setRefreshing(true)
        void options.rest().then(
          (rest) => {
            if (sequence.current !== current) return
            busy.current = false
            const header = fast.change
            // A second stage read for another binding or an older version
            // cannot describe this header; it is dropped, not merged.
            const foreign =
              (rest.workspace !== undefined &&
                header.workspace !== undefined &&
                rest.workspace !== header.workspace) ||
              (rest.version !== undefined &&
                header.version !== undefined &&
                rest.version < header.version)
            if (foreign) {
              setRefreshing(false)
              return
            }
            const merged = mergeChangeDetail(header, rest.extra)
            base.current = merged
            shown.current = merged
            setState({ phase: 'ready', value: merged })
            setRefreshing(false)
          },
          (error: unknown) => {
            if (sequence.current !== current) return
            fail(error)
          },
        )
      },
      (error: unknown) => {
        // A stale first stage must not paint its cause over a newer success.
        if (sequence.current !== current) return
        fail(error)
      },
    )
  }
  const reset = (): void => {
    sequence.current += 1
    shown.current = undefined
    base.current = undefined
    parts.current = {}
    binding.current = {}
    staleTaskFiles.current = undefined
    requested.current.clear()
    artifactRequests.current.clear()
    due.current.clear()
    failures.current.clear()
    busy.current = false
    setState(LOADING)
    setFailure(undefined)
    setRefreshing(false)
  }
  useBindingEvents(options.sessionId, {
    rebound() {
      if (!started.current) return
      reset()
      reload()
    },
    invalidated() {
      if (!started.current) return
      // Another view archived or changed this workspace: drop retained parts
      // and recheck active-family membership, so a removed change shows its
      // refusal instead of a stale card and Archive action.
      reset()
      reload(true)
    },
  })
  return {
    state,
    refreshing,
    failure,
    reload,
    reset,
    absent(message: string) {
      lose(message)
    },
    apply(update) {
      if (shown.current === undefined) return
      const next = update(shown.current)
      shown.current = next
      setState({ phase: 'ready', value: next })
    },
    ensure,
  }
}
/** Reference-stable Markdown chrome for the current locale. */
function useMarkdownLabels(t: Translate): MarkdownLabels {
  return useMemo(
    () => ({
      code: { copyLabel: t('markdown.copy'), copiedLabel: t('markdown.copied') },
      footnotes: t('markdown.footnotes'),
    }),
    [t],
  )
}

interface DraftAndOpen {
  readonly sessionId: string
  readonly t: Translate
  draft(text: string): void
  open(address: string): void
}

interface RootBodyProps extends DraftAndOpen {
  readonly tab: TabFace
  readonly initialSegment: 'changes' | 'specs'
  readonly storage?: SegmentStorage
  readonly useResource?: UseResource
}

/**
 * One hidden watch per file and observed directory of the Changes segment's
 * active rows. A file or delta-directory event refreshes only its own row; a
 * membership event (a change added, renamed or moved out) reconciles the list
 * through the CLI. Archived rows and the archive tree are never observed.
 */
export function ChangeListObservation(props: {
  readonly sessionId: string
  readonly rows: readonly ChangeRow[]
  readonly useResource: UseResource
  /** Whether the owning tab is visible; hidden loss waits for the return check. */
  readonly visible?: boolean | (() => boolean)
  /** One affected active row after its files changed. */
  refreshRow(name: string, fresh?: ReadFreshness): void
  /** Reconcile active CLI membership after a directory membership event. */
  reconcile(fresh?: ReadFreshness): void
}): ReactNode {
  const batch = useRef({
    names: new Set<string>(),
    membership: false,
    versions: new Map<string, readonly [string | undefined, string | undefined]>(),
  })
  const latest = useRef(props)
  latest.current = props
  const disposed = useRef(false)
  useEffect(
    () => () => {
      disposed.current = true
      for (const address of batch.current.versions.keys()) forgetObservedVersion(address)
    },
    [],
  )
  const observation = useObservation(() => {
    // Subscriptions became ready without proven continuity: reconcile membership.
    batch.current.membership = true
    notify()
  })
  const notify = useLiveReload(() => {
    observation.confirmed()
    const pending = batch.current
    batch.current = { names: new Set(), membership: false, versions: new Map() }
    const fresh = observationFreshness(
      [...pending.versions.entries()].map(
        ([address, [version, previous]]) => [address, version, previous] as const,
      ),
    )
    if (pending.membership) {
      latest.current.reconcile(fresh)
      return
    }
    for (const name of pending.names) latest.current.refreshRow(name, fresh)
  })
  const fileAddresses = changeListWatchAddresses(props.sessionId, props.rows)
  const directoryAddresses = changeListDirectoryAddresses(props.sessionId, props.rows)
  const addresses = [...fileAddresses, ...directoryAddresses]
  observation.add(addresses)
  const changed = (address: string, version?: string, previous?: string): void => {
    if (disposed.current) return
    const target = observedChange(props.sessionId, address)
    if (target === undefined) return
    // Observation loss while hidden is handled by the visible-return check;
    // scheduling the debounce too would run a second verification after it.
    const visible = typeof props.visible === 'function' ? props.visible() : props.visible
    if (version === undefined && visible === false) return
    batch.current.versions.set(address, [version, previous])
    if ('membership' in target) batch.current.membership = true
    else batch.current.names.add(target.name)
    notify()
  }
  return addresses.map((address) => (
    <FileWatch
      key={address}
      address={address}
      useResource={props.useResource}
      settle={observation.settle}
      change={(version, previous) => changed(address, version, previous)}
    />
  ))
}

/** One hidden watch per directory whose entries a visible segment reads. */
export function DirectoryObservation(props: {
  readonly sessionId: string
  readonly path: string
  readonly useResource: UseResource
  readonly visible?: boolean | (() => boolean)
  reload(fresh?: ReadFreshness): void
}): ReactNode {
  const dirty = useRef(new Map<string, readonly [string | undefined, string | undefined]>())
  useEffect(
    () => () => {
      for (const address of dirty.current.keys()) forgetObservedVersion(address)
    },
    [],
  )
  const observation = useObservation(() => notify())
  const notify = useLiveReload(() => {
    observation.confirmed()
    const entries = [...dirty.current.entries()].map(
      ([address, [version, previous]]) => [address, version, previous] as const,
    )
    dirty.current.clear()
    props.reload(entries.length > 0 ? observationFreshness(entries) : true)
  })
  const address = fileAddress(props.sessionId, props.path)
  observation.add([address])
  return (
    <FileWatch
      address={address}
      useResource={props.useResource}
      settle={observation.settle}
      change={(version, previous) => {
        const visible = typeof props.visible === 'function' ? props.visible() : props.visible
        if (version === undefined && visible === false) return
        dirty.current.set(address, [version, previous])
        observation.change()
      }}
    />
  )
}

/** Root container: the fast Changes read, its deferred totals, and lazy segments. */
export function RootBody(props: RootBodyProps): ReactNode {
  const { tab, initialSegment, sessionId, t, draft, open } = props
  useSessionHold(sessionId)
  const storage = props.storage ?? defaultSegmentStorage()
  const start = initialRootSegment(initialSegment, readSegment(storage, sessionId))
  const [segment, setSegment] = useState<RootSegment>(start)
  const [specOrder, setSpecOrder] = useState<SpecOrder>('newest')
  const [specQuery, setSpecQuery] = useState('')
  const [archiveQuery, setArchiveQuery] = useState('')
  const changes = useRead<ChangeListResponse>((fresh) => requestChangeList(sessionId, fresh), {
    sessionId,
    view: 'changes',
  })
  const archive = useRead<ChangeListResponse>((fresh) => requestArchiveList(sessionId, fresh), {
    sessionId,
    view: 'archive',
  })
  const capabilities = useRead<CapabilityInventory>(
    (fresh) => requestCapabilities(sessionId, fresh),
    {
      sessionId,
      view: 'specs',
    },
  )
  // Missing totals load after the active rows paint, each family on its own: a
  // completed count publishes at once, each failed family keeps its sibling and
  // reports its own cause, and Retry repeats every failed read.
  const [totals, setTotals] = useState<{
    workspace?: string
    version?: number
    counts: Partial<WorkspaceCounts>
    failures: Partial<Record<TotalsSegment, string>>
  }>({ counts: {}, failures: {} })
  const totalsRequests = useRef(new Set<string>())
  const list = changes.state.phase === 'ready' ? changes.state.value : undefined
  const pending = list?.pending ?? []
  const listKey =
    list === undefined ? undefined : `${list.workspace ?? ''}\u0000${String(list.version ?? '')}`
  const listRef = useRef<ChangeListResponse | undefined>(undefined)
  listRef.current = list
  // A failed Retry asks the source again instead of joining a snapshot that may
  // be from before the cause was fixed.
  const forced = useRef<{ segments: Set<TotalsSegment>; preview: boolean }>({
    segments: new Set(),
    preview: false,
  })
  const versionReload = useRef<string | undefined>(undefined)
  // A derived read that confirms a newer Host version than the displayed list
  // reconciles the list once instead of being discarded against the old version.
  const reloadForNewerVersion = (response: {
    readonly workspace?: string
    readonly version?: number
  }): boolean => {
    const current = listRef.current
    if (
      current === undefined ||
      response.workspace === undefined ||
      response.version === undefined ||
      current.workspace === undefined ||
      current.version === undefined
    ) {
      return false
    }
    if (response.workspace !== current.workspace || response.version <= current.version) {
      return false
    }
    const key = `${response.workspace}\u0000${String(response.version)}`
    if (versionReload.current !== key) {
      versionReload.current = key
      forced.current.segments.clear()
      forced.current.preview = false
      changes.reload(false)
    }
    return true
  }
  // The list version a derived state belongs to. A new version or workspace
  // starts the totals from an empty set, so a reply can never carry the previous
  // version's counts or causes into the current one.
  const totalsKey = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (listKey === undefined || totalsKey.current === listKey) return
    totalsKey.current = listKey
    setTotals({ counts: {}, failures: {} })
    setPreview(undefined)
    setPreviewFailure(undefined)
  }, [listKey])
  const mergeTotals = (response: CountsResponse): void => {
    const current = listRef.current
    if (current === undefined) return
    if (reloadForNewerVersion(response)) return
    if (response.workspace !== current.workspace || response.version !== current.version) return
    setTotals((previous) => {
      const sameVersion =
        previous.workspace === current.workspace && previous.version === current.version
      const failures = sameVersion ? { ...previous.failures } : {}
      // A family that answered is no longer failing, whichever read reported it.
      if (response.counts.archived !== undefined) delete failures.archive
      if (response.counts.capabilities !== undefined) delete failures.specs
      return {
        workspace: current.workspace,
        version: current.version,
        counts: { ...(sameVersion ? previous.counts : {}), ...response.counts },
        failures,
      }
    })
  }
  useEffect(() => {
    if (list === undefined || listKey === undefined) return
    // Forget the previous list version's request marks so a new version may ask
    // its own totals while a stale segment reply is ignored by mergeTotals.
    for (const key of [...totalsRequests.current]) {
      if (!key.startsWith(`${listKey}\u0000`)) totalsRequests.current.delete(key)
    }
    for (const segment of pending) {
      const confirmedForVersion =
        totals.workspace === list.workspace &&
        totals.version === list.version &&
        (segment === 'archive'
          ? totals.counts.archived !== undefined
          : totals.counts.capabilities !== undefined)
      if (confirmedForVersion) continue
      const requestKey = `${listKey}\u0000${segment}`
      if (totalsRequests.current.has(requestKey)) continue
      totalsRequests.current.add(requestKey)
      const fresh: ReadFreshness = forced.current.segments.delete(segment) ? 'verify' : false
      requestTotalSegment(sessionId, segment, fresh).then(
        (response) => mergeTotals(response),
        (error: unknown) => {
          if (error instanceof SessionLostError) return
          const current = listRef.current
          // A failure for a list version this page already replaced may not
          // report itself over the current rows.
          if (current === undefined) return
          const currentKey = `${current.workspace ?? ''}\u0000${String(current.version ?? '')}`
          if (currentKey !== listKey) return
          setTotals((previous) => {
            const sameVersion =
              previous.workspace === current.workspace && previous.version === current.version
            return {
              workspace: current.workspace,
              version: current.version,
              counts: sameVersion ? previous.counts : {},
              failures: {
                ...(sameVersion ? previous.failures : {}),
                [segment]: error instanceof Error ? error.message : String(error),
              },
            }
          })
        },
      )
    }
  })
  // The empty Changes view loads its bounded archive preview after paint, on a
  // read that never delays the active rows or either total.
  const [preview, setPreview] = useState<{
    key: string
    cards: readonly ChangeRow[]
  }>()
  const [previewFailure, setPreviewFailure] = useState<string | undefined>(undefined)
  const previewRequests = useRef(new Set<string>())
  useEffect(() => {
    if (list === undefined || listKey === undefined || list.changes.length > 0) return
    if (preview?.key === listKey || previewRequests.current.has(listKey)) return
    previewRequests.current.add(listKey)
    requestPreview(sessionId, forced.current.preview ? 'verify' : false).then(
      (response) => {
        forced.current.preview = false
        const current = listRef.current
        if (current === undefined) return
        if (reloadForNewerVersion(response)) return
        if (response.workspace !== current.workspace || response.version !== current.version) return
        setPreview({ key: listKey, cards: response.archived })
        setPreviewFailure(undefined)
        // The preview confirms the archive family only. Its absent Specs count
        // is unknown, not a confirmed zero, so only the archive total is merged,
        // and a previous version's counts never ride into this one.
        setTotals((previous) => {
          const sameVersion =
            previous.workspace === current.workspace && previous.version === current.version
          return {
            workspace: current.workspace,
            version: current.version,
            counts: { ...(sameVersion ? previous.counts : {}), archived: response.counts.archived },
            failures: sameVersion ? previous.failures : {},
          }
        })
      },
      (error: unknown) => {
        forced.current.preview = false
        if (error instanceof SessionLostError) return
        // A failure for a list version this page already replaced is not the
        // current view's cause.
        const current = listRef.current
        const currentKey =
          current === undefined
            ? undefined
            : `${current.workspace ?? ''}\u0000${String(current.version ?? '')}`
        if (currentKey !== listKey) return
        setPreviewFailure(error instanceof Error ? error.message : String(error))
      },
    )
  })
  const mergedList =
    list === undefined
      ? undefined
      : {
          ...list,
          archived:
            preview !== undefined && preview.key === listKey ? preview.cards : list.archived,
          counts: {
            ...list.counts,
            ...(totals.workspace === list.workspace && totals.version === list.version
              ? totals.counts
              : {}),
          },
          pending: (list.pending ?? []).filter((segment) =>
            segment === 'archive'
              ? totals.workspace !== list.workspace ||
                totals.version !== list.version ||
                totals.counts.archived === undefined
              : totals.workspace !== list.workspace ||
                totals.version !== list.version ||
                totals.counts.capabilities === undefined,
          ),
        }
  const backgroundFailure =
    [...Object.values(totals.failures), previewFailure]
      .filter((message): message is string => message !== undefined)
      .join(' ') || undefined
  const retryBackground = (): void => {
    const failed = Object.keys(totals.failures) as TotalsSegment[]
    if (failed.length > 0) {
      // Retry repeats every failed family, so one click restores all of them.
      // The re-request verifies the source instead of joining a snapshot from
      // before the cause was fixed.
      for (const segment of failed) forced.current.segments.add(segment)
      for (const key of [...totalsRequests.current]) {
        if (failed.some((segment) => key.endsWith(`\u0000${segment}`))) {
          totalsRequests.current.delete(key)
        }
      }
      setTotals((previous) => ({ ...previous, failures: {} }))
    }
    if (previewFailure !== undefined) {
      forced.current.preview = true
      if (listKey !== undefined) previewRequests.current.delete(listKey)
      setPreviewFailure(undefined)
    }
  }
  const mergedState: ReadState<ChangeListResponse> =
    changes.state.phase === 'ready'
      ? { phase: 'ready', value: mergedList ?? changes.state.value }
      : changes.state
  // One affected row re-read after a save: the Host confirms the name from CLI
  // membership, enriches only that row, and shares the progress read with an
  // open detail. A failed read falls back to the full list read.
  const rowSequences = useRef(new Map<string, number>())
  const refreshRow = (name: string, fresh: ReadFreshness = true): void => {
    const current = (rowSequences.current.get(name) ?? 0) + 1
    rowSequences.current.set(name, current)
    requestActiveRow(sessionId, name, fresh).then(
      (response) => {
        // A newer write's read owns this row; an obsolete reply changes nothing.
        if (rowSequences.current.get(name) !== current) return
        const previousList = listRef.current
        const rowWasPresent = previousList?.changes.some((entry) => entry.name === name) === true
        const removedKnown = (response.row === null || response.row === undefined) && rowWasPresent
        changes.apply((value) => {
          const row = response.row
          const next =
            row === null || row === undefined
              ? value.changes.filter((entry) => entry.name !== name)
              : value.changes.map((entry) => (entry.name === name ? row : entry))
          return {
            ...value,
            changes: next,
            counts: { ...value.counts, active: next.length },
            ...(removedKnown
              ? {
                  pending: [...new Set([...(value.pending ?? []), 'archive'])] as (
                    | 'archive'
                    | 'specs'
                  )[],
                }
              : {}),
            // A forced row check advances the shared version: adopt it so the
            // new version's totals are requested and old replies cannot win.
            ...(response.workspace === undefined ? {} : { workspace: response.workspace }),
            ...(response.version === undefined ? {} : { version: response.version }),
          }
        })
        if (
          previousList !== undefined &&
          response.workspace !== undefined &&
          response.version !== undefined &&
          previousList.workspace === response.workspace &&
          previousList.version !== undefined &&
          response.version !== previousList.version
        ) {
          const oldKey = `${previousList.workspace}\u0000${String(previousList.version)}`
          const newKey = `${response.workspace}\u0000${String(response.version)}`
          totalsKey.current = newKey
          if (removedKnown) {
            setTotals((previous) => ({
              workspace: response.workspace,
              version: response.version,
              counts:
                previous.workspace === previousList.workspace &&
                previous.counts.capabilities !== undefined
                  ? { capabilities: previous.counts.capabilities }
                  : {},
              failures: {},
            }))
            setPreview(undefined)
            setPreviewFailure(undefined)
            previewRequests.current.clear()
          } else {
            setTotals((previous) =>
              previous.workspace === previousList.workspace
                ? { ...previous, workspace: response.workspace, version: response.version }
                : previous,
            )
            setPreview((previous) =>
              previous?.key === oldKey ? { ...previous, key: newKey } : previous,
            )
          }
        }
        if (removedKnown) {
          const workspace = response.workspace ?? previousList?.workspace
          const version = response.version ?? previousList?.version
          if (workspace !== undefined && version !== undefined) {
            const key = `${workspace}\u0000${String(version)}`
            totalsRequests.current.delete(`${key}\u0000archive`)
            previewRequests.current.delete(key)
            setPreview(undefined)
            setPreviewFailure(undefined)
            setTotals((previous) => {
              if (
                previous.workspace !== workspace ||
                previous.version !== version ||
                previous.counts.archived === undefined
              ) {
                return previous
              }
              const counts = { ...previous.counts }
              delete counts.archived
              return { ...previous, counts }
            })
          }
        }
      },
      () => {
        if (rowSequences.current.get(name) === current) changes.reload(true)
      },
    )
  }
  // An error render drops the ready rows; keep the last ones so the watches
  // stay mounted through it.
  const knownRows = useRef<readonly ChangeRow[]>([])
  if (changes.state.phase === 'ready') knownRows.current = changes.state.value.changes
  const useResource = props.useResource ?? noResource
  const visibleRef = useRef(tab.visible)
  visibleRef.current = tab.visible
  const started = useRef({ specs: false, archive: false })
  const loadSpecs = (fresh: ReadFreshness = false): void => {
    started.current.specs = true
    capabilities.reload(fresh)
  }
  const loadArchive = (fresh: ReadFreshness = false): void => {
    started.current.archive = true
    archive.reload(fresh)
  }
  useEffect(() => {
    // Remember the resolved segment too, so an explicit Specs address survives
    // the round trip through a capability tab.
    writeSegment(storage, sessionId, start)
    changes.reload()
    // A remembered segment must load its rows on mount, not only after a click.
    if (start === 'specs') loadSpecs()
    if (start === 'archive') loadArchive()
    // The initial segment is fixed for the tab's lifetime.
  }, [])
  useTabRefresh(
    tab,
    () => {
      if (segment === 'specs') capabilities.reload('verify')
      else if (segment === 'archive') archive.reload('verify')
      else changes.reload('verify')
    },
    () => {
      if (segment === 'specs') {
        if (!observationContinuous([fileAddress(sessionId, 'openspec/specs')])) {
          capabilities.reload('verify')
        }
        return
      }
      if (segment === 'archive') {
        archive.reload('verify')
        return
      }
      const rows = knownRows.current
      const addresses = [
        ...changeListWatchAddresses(sessionId, rows),
        ...changeListDirectoryAddresses(sessionId, rows),
      ]
      if (!observationContinuous(addresses)) changes.reload('verify')
    },
  )
  const choose = (next: RootSegment): void => {
    setSegment(next)
    writeSegment(storage, sessionId, next)
    if (next === 'specs' && !started.current.specs) loadSpecs()
    if (next === 'archive' && !started.current.archive) loadArchive()
  }
  // Derived totals, the preview and their causes belong to one list version. A
  // root rebound or a write invalidation clears them here; each mounted read
  // clears itself through the same notice, and the root reloads the selected one.
  const segmentRef = useRef(segment)
  segmentRef.current = segment
  useEffect(
    () =>
      onBindingNotice((notice) => {
        if (notice.kind === 'invalidated') {
          const mine =
            notice.workspace === undefined
              ? notice.sessionId === sessionId
              : notice.workspace === workspaceOf(sessionId)
          if (!mine) return
          setTotals({ counts: {}, failures: {} })
          setPreview(undefined)
          setPreviewFailure(undefined)
          totalsRequests.current.clear()
          previewRequests.current.clear()
          return
        }
        if (notice.kind === 'row') {
          const mine =
            notice.workspace === undefined
              ? notice.sessionId === sessionId
              : notice.workspace === workspaceOf(sessionId)
          if (mine) refreshRow(notice.name, false)
          return
        }
        if (notice.kind === 'advanced') {
          if (notice.sessionId !== sessionId || notice.workspace !== workspaceOf(sessionId)) return
          reloadForNewerVersion({ workspace: notice.workspace, version: notice.version })
          return
        }
        if (notice.kind === 'confirmed') return
        if (notice.sessionId !== sessionId) return
        // A rebound or a loss: no derived value of the previous binding may
        // survive. A loss also forgets which segments were started; a rebound
        // reloads the selected segment and leaves a preloaded one to reload
        // when the user opens it.
        setTotals({ counts: {}, failures: {} })
        setPreview(undefined)
        setPreviewFailure(undefined)
        totalsRequests.current.clear()
        previewRequests.current.clear()
        if (notice.kind === 'lost') {
          started.current = { specs: false, archive: false }
          return
        }
        const current = segmentRef.current
        changes.reload()
        if (current === 'archive' && started.current.archive) archive.reload()
        else if (current === 'specs' && started.current.specs) capabilities.reload()
        if (current !== 'archive') started.current.archive = false
        if (current !== 'specs') started.current.specs = false
      }),
    [sessionId],
  )
  // A successful archive invalidates every affected read for the workspace. The
  // request's invalidation notice has already reloaded the mounted segments and
  // cleared every total of the pre-archive version; only the card's busy state
  // belongs to this action.
  const [archiveState, setArchiveState] = useState<{
    name?: string
    busy: boolean
    reason?: string
  }>({ busy: false })
  const archiveChangeAction = (name: string): void => {
    if (archiveState.busy) return
    setArchiveState({ name, busy: true })
    archiveChange(sessionId, name, open, mergedList?.workspace).then(
      () => setArchiveState({ busy: false }),
      (error: unknown) => {
        if (error instanceof SessionLostError || error instanceof StaleBindingError) {
          // The shared reset cleared the card and its workspace; a per-card
          // refusal would paint a cause belonging to the previous binding.
          setArchiveState({ busy: false })
          return
        }
        if (error instanceof AbsentItemError) {
          setArchiveState({ busy: false })
          changes.reload('verify')
          return
        }
        setArchiveState({
          name,
          busy: false,
          reason: error instanceof Error ? error.message : String(error),
        })
      },
    )
  }
  return (
    <>
      {segment === 'changes' ? (
        <ChangeListObservation
          sessionId={sessionId}
          rows={knownRows.current}
          useResource={useResource}
          visible={() => visibleRef.current}
          refreshRow={refreshRow}
          reconcile={(fresh) => changes.reload(fresh ?? true)}
        />
      ) : null}
      {segment === 'specs' ? (
        <DirectoryObservation
          sessionId={sessionId}
          path="openspec/specs"
          useResource={useResource}
          visible={() => visibleRef.current}
          reload={(fresh) => capabilities.reload(fresh ?? true)}
        />
      ) : null}
      <RootView
        segment={segment}
        changes={mergedState}
        archive={archive.state}
        capabilities={capabilities.state}
        refreshing={
          segment === 'specs'
            ? capabilities.refreshing
            : segment === 'archive'
              ? archive.refreshing
              : changes.refreshing
        }
        failures={{
          changes: changes.failure,
          archive: archive.failure,
          specs: capabilities.failure,
        }}
        backgroundError={backgroundFailure}
        onRetryBackground={retryBackground}
        specQuery={specQuery}
        archiveQuery={archiveQuery}
        t={t}
        onSegment={choose}
        onSpecQuery={setSpecQuery}
        onArchiveQuery={setArchiveQuery}
        specOrder={specOrder}
        onSpecOrder={setSpecOrder}
        onRetry={() => {
          if (segment === 'specs') loadSpecs('verify')
          else if (segment === 'archive') archive.reload('verify')
          else changes.reload('verify')
        }}
        onOpenChange={(name, archived) =>
          open(archived ? archivedChangeAddress(name) : changeAddress(name))
        }
        onOpenArtifact={(name, archived, artifact) =>
          open(archived ? archivedChangeAddress(name, artifact) : changeAddress(name, artifact))
        }
        onOpenCapability={(id) => open(capabilityAddress(id))}
        onExplore={() => draft(EXPLORE_DRAFT)}
        onPropose={() => draft(PROPOSE_DRAFT)}
        onSeeArchive={() => choose('archive')}
        onApply={(name) => draft(applyDraft(name))}
        onRepair={(name, action) => draft(repairDraft(action, name))}
        onArchiveChange={archiveChangeAction}
        archiveState={archiveState}
      />
    </>
  )
}

interface ChangeBodyProps extends DraftAndOpen {
  readonly tab: TabFace
  readonly name: string
  readonly archived?: boolean
  readonly initialArtifact?: ArtifactKind
  readonly useResource?: UseResource
  readonly handoff?: PanelHandoff
}

/** Change container: one read, artifact selection kept in this body. */
export function ChangeBody(props: ChangeBodyProps): ReactNode {
  const { tab, name, sessionId, t, draft } = props
  const archived = props.archived === true
  useSessionHold(sessionId)
  const [artifact, setArtifact] = useState<ArtifactKind | undefined>(props.initialArtifact)
  // A refresh asks for the artifact the user selected, so its fresh body arrives
  // with the new header instead of a deferred part that may fail.
  const selected = useRef<ArtifactKind | undefined>(props.initialArtifact)
  selected.current = artifact ?? props.initialArtifact
  const sessionRef = useRef(sessionId)
  sessionRef.current = sessionId
  const lifecycle = useRef(0)
  useEffect(() => {
    const generation = ++lifecycle.current
    return () => {
      if (lifecycle.current === generation) lifecycle.current += 1
    }
  }, [sessionId])
  const read = useChangeRead({
    sessionId,
    fast: (fresh, requested) =>
      requestChangeFast(sessionId, name, archived, fresh, requested ?? selected.current ?? 'auto'),
    rest: () => requestChangeRest(sessionId, name, archived),
    bodies: (fresh) => requestChangeBodies(sessionId, name, archived, fresh),
    deltas: (fresh) => requestChangeDeltas(sessionId, name, archived, fresh),
    tasks: (fresh) => requestChangeTasks(sessionId, name, archived, fresh),
    commit: (fresh) => requestChangeCommit(sessionId, name, archived, fresh),
    progress: (fresh) => requestChangeProgress(sessionId, name, archived, fresh),
    ...(archived
      ? {}
      : { onProgress: (workspace?: string) => notifyRowChanged(sessionId, workspace, name) }),
  })
  const [delta, setDelta] = useState<string | undefined>(undefined)
  const [requirementQuery, setRequirementQuery] = useState('')
  // Each named read starts only when the selected artifact needs it.
  useEffect(() => {
    if (read.state.phase === 'ready') read.ensure(artifact)
  }, [read.state, artifact])
  const [archiveState, setArchiveState] = useState<{ busy: boolean; reason?: string }>({
    busy: false,
  })
  // The click is the authorization: the panel sends one request with the
  // workspace this card was painted for, opens the archived tab the Host
  // resolved, and shows a refusal inline otherwise.
  const archive = (): void => {
    if (archiveState.busy) return
    setArchiveState({ busy: true })
    const workspace = read.state.phase === 'ready' ? read.state.value.workspace : undefined
    archiveChange(sessionId, name, props.open, workspace).then(
      // Clear busy after success or refusal so the action stays usable.
      () => setArchiveState({ busy: false }),
      (error: unknown) => {
        if (error instanceof SessionLostError || error instanceof StaleBindingError) {
          // The shared binding reset already cleared this view.
          setArchiveState({ busy: false })
          return
        }
        if (error instanceof AbsentItemError) {
          setArchiveState({ busy: false })
          read.absent(error.message)
          return
        }
        setArchiveState({
          busy: false,
          reason: error instanceof Error ? error.message : String(error),
        })
      },
    )
  }
  useEffect(() => {
    read.reload()
    // The change name and family are fixed for the tab's lifetime.
  }, [])
  useTabRefresh(
    tab,
    () => read.reload('verify'),
    () => {
      if (!observationContinuous(addresses)) read.reload('verify')
    },
  )
  const dirty = useRef(new Map<string, readonly [string | undefined, string | undefined]>())
  useEffect(
    () => () => {
      for (const address of dirty.current.keys()) forgetObservedVersion(address)
    },
    [],
  )
  const observation = useObservation(() => notify())
  const notify = useLiveReload(() => {
    observation.confirmed()
    const entries = [...dirty.current.entries()].map(
      ([address, [version, previous]]) => [address, version, previous] as const,
    )
    dirty.current.clear()
    // A disappeared file stays in the batch token, so the detail and list join
    // one post-write read; the Host refuses last-confirmed membership for it.
    read.reload(entries.length > 0 ? observationFreshness(entries) : true)
  })
  const labels = useMarkdownLabels(t)
  // Keep every delta ever reported for this body's lifetime: a response that
  // omits a deleted file must not unmount its watch, or recreation is missed.
  const knownDeltas = useRef<Set<string>>(new Set())
  const knownTaskFiles = useRef<Set<string>>(new Set())
  const knownPathsWorkspace = useRef<string | undefined>(undefined)
  const confirmedWorkspace =
    read.state.phase === 'ready' && read.state.value.workspace !== undefined
      ? read.state.value.workspace
      : undefined
  if (
    confirmedWorkspace !== undefined &&
    knownPathsWorkspace.current !== undefined &&
    knownPathsWorkspace.current !== confirmedWorkspace
  ) {
    knownDeltas.current.clear()
    knownTaskFiles.current.clear()
  }
  if (confirmedWorkspace !== undefined) knownPathsWorkspace.current = confirmedWorkspace
  if (read.state.phase === 'ready') {
    for (const spec of read.state.value.specs) knownDeltas.current.add(spec.capability)
    for (const entry of read.state.value.deltas ?? []) knownDeltas.current.add(entry.capability)
    for (const path of read.state.value.taskFilePaths ?? []) knownTaskFiles.current.add(path)
    for (const file of read.state.value.taskFiles ?? []) knownTaskFiles.current.add(file.path)
  }
  const confirmed =
    read.state.phase === 'ready' &&
    (read.state.value.workspace === undefined ||
      workspaceOf(sessionId) === undefined ||
      read.state.value.workspace === workspaceOf(sessionId))
  // Archived views are immutable by convention: no file observation (D12).
  // The delta directory is observed too, so a nested delta added or removed
  // while the view is open is discovered and the detail read again.
  const addresses =
    archived || !confirmed
      ? []
      : [
          ...changeWatchPaths(name, [...knownDeltas.current], [...knownTaskFiles.current]).map(
            (path) => fileAddress(sessionId, path),
          ),
          fileAddress(sessionId, `openspec/changes/${name}/specs`),
        ]
  observation.add(addresses)
  const useResource = props.useResource ?? noResource
  return (
    <>
      {addresses.map((address) => (
        <FileWatch
          key={address}
          address={address}
          useResource={useResource}
          settle={observation.settle}
          change={(version, previous) => {
            if (!tab.visible && version === undefined) return
            dirty.current.set(address, [version, previous])
            observation.change()
          }}
        />
      ))}
      {readContent(
        read.state,
        t,
        () => read.reload('verify'),
        (change) => (
          <ChangeView
            change={change}
            refreshing={read.refreshing}
            artifact={artifact ?? change.initial ?? initialArtifact(change)}
            delta={delta ?? capabilityList(change)[0]}
            requirementQuery={requirementQuery}
            t={t}
            labels={labels}
            onArtifact={setArtifact}
            onDelta={setDelta}
            onRequirementQuery={setRequirementQuery}
            onApply={() => draft(applyDraft(change.name))}
            onRepairFindings={() => draft(repairDraft('repair-findings', change.name))}
            onReviewAction={(action) => {
              const origin = sessionId
              const originGeneration = lifecycle.current
              const stillCurrent = (): boolean =>
                sessionRef.current === origin && lifecycle.current === originGeneration
              void requestReviewAction(sessionId, change.name, action).then(
                () => {
                  if (!stillCurrent()) return
                  if (action === 'retry-review') {
                    if (props.handoff?.startReview !== undefined) {
                      props.handoff.startReview(origin, reviewPrompt(change.name))
                    } else {
                      draft(reviewPrompt(change.name))
                    }
                  }
                  read.reload('verify')
                },
                () => {},
              )
            }}
            onArchive={archive}
            archiving={archiveState.busy}
            {...(archiveState.reason === undefined ? {} : { archiveReason: archiveState.reason })}
            onOpenCapability={(id) => props.open(capabilityAddress(id))}
          />
        ),
        read.failure,
      )}
    </>
  )
}

interface CapabilityBodyProps {
  readonly tab: TabFace
  readonly id: string
  readonly sessionId: string
  readonly t: Translate
  readonly open: (address: string) => void
  readonly useResource?: UseResource
}

/** Capability container: one read of the accepted spec and its history. */
export function CapabilityBody(props: CapabilityBodyProps): ReactNode {
  const { tab, id, sessionId, t, open } = props
  useSessionHold(sessionId)
  const read = usePartialRead<CapabilityDetail, CapabilityHeaderResponse, CapabilityExtraResponse>({
    sessionId,
    fast: (fresh) => requestCapabilityFast(sessionId, id, fresh),
    rest: () => requestCapabilityRest(sessionId, id),
    initial: (fast, previous) => {
      // The fast response carries the header only; keep the loaded requirements
      // and history (and any fallback purpose) until the extra read replaces
      // them, so a failed second stage never blanks the selected section. Data
      // another workspace or another file version produced never moves here.
      const painted = fast.capability
      if (previous === undefined) return painted
      if (
        painted.workspace !== undefined &&
        previous.workspace !== undefined &&
        painted.workspace !== previous.workspace
      ) {
        return painted
      }
      const deferred = new Set(fast.pending)
      // Old requirements would disagree with the new date shown beside them; the
      // fresh accepted body stands in until the extra read replaces them.
      const sameFile = painted.modified === previous.modified
      const sameVersion =
        painted.version !== undefined && previous.version !== undefined
          ? painted.version === previous.version
          : true
      const sameContent = sameFile && sameVersion
      return {
        ...painted,
        ...(deferred.has('requirements') && sameContent && previous.requirements !== undefined
          ? { requirements: previous.requirements }
          : {}),
        // History lists archived producers, not the accepted body: it survives a
        // file edit until the extra read replaces it.
        ...(deferred.has('history') && previous.history !== undefined
          ? { history: previous.history }
          : {}),
        ...(deferred.has('purpose') &&
        sameContent &&
        painted.purpose === undefined &&
        previous.purpose !== undefined
          ? { purpose: previous.purpose }
          : {}),
        ...(deferred.has('commit') && painted.commit === undefined && previous.commit !== undefined
          ? { commit: previous.commit }
          : {}),
      }
    },
    merge: (fast, rest) =>
      // A second stage read for another binding or an older version cannot
      // describe this header.
      (rest.workspace !== undefined &&
        fast.capability.workspace !== undefined &&
        rest.workspace !== fast.capability.workspace) ||
      (rest.version !== undefined &&
        fast.capability.version !== undefined &&
        rest.version < fast.capability.version)
        ? fast.capability
        : mergeCapabilityDetail(fast.capability, rest.extra),
    needsRest: (fast) => fast.pending.length > 0,
  })
  const [section, setSection] = useState<'requirements' | 'history'>('requirements')
  const [requirementQuery, setRequirementQuery] = useState('')
  useEffect(() => {
    read.reload()
    // The capability id is fixed for the tab's lifetime.
  }, [])
  useTabRefresh(
    tab,
    () => read.reload('verify'),
    () => {
      if (!observationContinuous([fileAddress(sessionId, capabilitySpecPath(id))])) {
        read.reload('verify')
      }
    },
  )
  const dirty = useRef(new Map<string, readonly [string | undefined, string | undefined]>())
  useEffect(
    () => () => {
      for (const address of dirty.current.keys()) forgetObservedVersion(address)
    },
    [],
  )
  const confirmed =
    read.state.phase === 'ready' &&
    (read.state.value.workspace === undefined ||
      workspaceOf(sessionId) === undefined ||
      read.state.value.workspace === workspaceOf(sessionId))
  const address = confirmed ? fileAddress(sessionId, capabilitySpecPath(id)) : undefined
  const observation = useObservation(() => notify())
  const notify = useLiveReload(() => {
    observation.confirmed()
    const entries = [...dirty.current.entries()].map(
      ([address, [version, previous]]) => [address, version, previous] as const,
    )
    dirty.current.clear()
    read.reload(entries.length > 0 ? observationFreshness(entries) : true)
  })
  const labels = useMarkdownLabels(t)
  observation.add(address === undefined ? [] : [address])
  const useResource = props.useResource ?? noResource
  return (
    <>
      {address === undefined ? null : (
        <FileWatch
          address={address}
          useResource={useResource}
          settle={observation.settle}
          change={(version, previous) => {
            if (!tab.visible && version === undefined) return
            dirty.current.set(address, [version, previous])
            observation.change()
          }}
        />
      )}
      {readContent(
        read.state,
        t,
        () => read.reload('verify'),
        (capability) => (
          <CapabilityView
            capability={capability}
            refreshing={read.refreshing}
            requirementQuery={requirementQuery}
            t={t}
            labels={labels}
            section={section}
            onSection={setSection}
            onRequirementQuery={setRequirementQuery}
            onOpenArchived={(name) => open(archivedChangeAddress(name))}
          />
        ),
        read.failure,
      )}
    </>
  )
}

/** The designed loading, error, and success states shared by every read. */
function readContent<T>(
  state: ReadState<T>,
  t: Translate,
  retry: () => void,
  ready: (value: T) => ReactNode,
  failure?: string,
): ReactNode {
  if (state.phase === 'loading') {
    return (
      <div className="dsh-openspec-panel">
        <div className="dsh-openspec-scroll">{loadingLine(t)}</div>
      </div>
    )
  }
  if (state.phase === 'error') {
    return (
      <div className="dsh-openspec-panel">
        <div className="dsh-openspec-scroll">
          {errorState({ message: state.message, t, onRetry: retry })}
        </div>
      </div>
    )
  }
  // A background failure keeps the last successful content and states its cause
  // beside it, so rows, filters, scroll and file times survive the retry.
  return (
    <>
      {failure === undefined ? null : errorState({ message: failure, t, onRetry: retry })}
      {ready(state.value)}
    </>
  )
}

/** One quiet shimmer line: the designed loading state. */
function loadingLine(t: Translate): ReactNode {
  return (
    <p className="dsh-openspec-state" role="status">
      <primitives.TextShimmer active>{t('state.loading')}</primitives.TextShimmer>
    </p>
  )
}

/** The panel's one spinner: the shipped loading glyph, rotating. */
function Spinner(): ReactNode {
  return (
    <span className="dsh-openspec-spinner" aria-hidden="true">
      <primitives.IconLoadingOutlineRegular size={12} />
    </span>
  )
}

/** A small activity glyph beside the heading of content a re-read is updating. */
function refreshingSpinner(t: Translate): ReactNode {
  return (
    <span className="dsh-openspec-refreshing" role="status" aria-label={t('state.refreshing')}>
      {Spinner()}
    </span>
  )
}

/** Warning icon + cause + Retry, on the same card surface as a row. */
function errorState(props: {
  readonly message: string
  readonly t: Translate
  onRetry(): void
}): ReactNode {
  return (
    <div className="dsh-openspec-error">
      <primitives.IconWarningTriangleOutlineRegular size={14} />
      <p role="alert">{props.message}</p>
      <Button type="button" variant="outline" size="sm" onClick={props.onRetry}>
        {props.t('state.retry')}
      </Button>
    </div>
  )
}

interface PanelDiagnostics {
  readonly runtime?: RuntimeStatusInfo
  readonly workflows?: WorkflowAvailabilityInfo
}

function runtimePhaseLabel(phase: RuntimeStatusInfo['phase'], t: Translate): string {
  switch (phase) {
    case 'starting':
      return t('status.starting')
    case 'installing':
      return t('status.installing')
    case 'updating':
      return t('status.updating')
    case 'ready':
      return t('status.ready')
    case 'unavailable':
      return t('status.unavailable')
    case 'unsupported':
      return t('status.unsupported')
    case 'configuration-error':
      return t('status.configurationError')
  }
}

function workflowLabel(name: 'explore' | 'propose' | 'applyChange', t: Translate): string {
  return name === 'explore'
    ? t('workflow.explore')
    : name === 'propose'
      ? t('workflow.propose')
      : t('workflow.applyChange')
}

function diagnosticsWarnings(diagnostics: PanelDiagnostics, t: Translate): string[] {
  const warnings: string[] = []
  const { runtime, workflows } = diagnostics
  if (runtime !== undefined) {
    if (
      runtime.phase === 'installing' ||
      runtime.phase === 'updating' ||
      runtime.phase === 'starting'
    ) {
      warnings.push(
        `OpenSpec runtime is ${runtimePhaseLabel(runtime.phase, t).toLowerCase()}. Panel reads resume when a validated executable is selected.`,
      )
    }
    if (runtime.selection === undefined) {
      if (
        runtime.phase === 'unavailable' ||
        runtime.phase === 'unsupported' ||
        runtime.phase === 'configuration-error'
      ) {
        warnings.push(
          `OpenSpec runtime is unavailable: ${runtime.lastError ?? runtimePhaseLabel(runtime.phase, t)}. Fix the runtime configuration or platform prerequisite, then Retry.`,
        )
      }
    } else {
      if (runtime.lastError !== undefined && runtime.phase === 'ready') {
        warnings.push(
          `The last runtime update failed: ${runtime.lastError}. Version ${runtime.selection.version} remains usable; Retry later.`,
        )
      }
      if (runtime.exposure === 'error') {
        warnings.push(
          `DSH command exposure failed: ${runtime.exposureError ?? 'unknown error'}. Panel operations still use the selected executable.`,
        )
      } else if (runtime.exposure === 'inactive' && runtime.selection.source === 'managed') {
        warnings.push(
          'The selected OpenSpec runtime is usable, but new DSH commands do not inherit its PATH entry.',
        )
      }
    }
  }
  if (workflows !== undefined) {
    let unknownReported = false
    for (const name of ['explore', 'propose', 'applyChange'] as const) {
      const observation = workflows.workflows[name]
      const label = workflowLabel(name, t)
      if (observation.state === 'missing') {
        warnings.push(
          `The official ${label} skill is missing (${observation.skill}). Install the official OpenSpec workflow skills for this workspace, then Retry.`,
        )
      } else if (observation.state === 'overridden') {
        warnings.push(
          `${label} uses a local skill from ${observation.provider ?? 'an unknown provider'} instead of the official ${observation.skill}; it may not include the plugin's guidance.`,
        )
      } else if (observation.state === 'unknown' && !unknownReported) {
        unknownReported = true
        warnings.push(
          'Workflow skill availability could not be observed. Retry after the skill catalog is available.',
        )
      }
    }
  }
  return warnings
}

function diagnosticsLines(diagnostics: PanelDiagnostics, t: Translate): string[] {
  const lines: string[] = []
  const { runtime } = diagnostics
  if (runtime !== undefined) {
    const selection = runtime.selection
    const parts = [`${t('status.runtime')}: ${runtimePhaseLabel(runtime.phase, t)}`]
    if (selection !== undefined) {
      parts.push(
        `${selection.source === 'managed' ? t('status.managed') : t('status.external')} ${selection.version}`,
      )
      parts.push(t(`status.exposure.${runtime.exposure}`))
      parts.push(selection.executable)
    }
    lines.push(parts.join(' · '))
  }
  return lines
}

function panelDiagnostics(props: {
  readonly diagnostics: PanelDiagnostics
  readonly t: Translate
  readonly onRetry: () => void
}): ReactNode {
  const warnings = diagnosticsWarnings(props.diagnostics, props.t)
  const lines = diagnosticsLines(props.diagnostics, props.t)
  if (warnings.length === 0 && lines.length === 0) return null
  return (
    <div className="dsh-openspec-diagnostics">
      {warnings.length === 0 ? null : (
        <div className="dsh-openspec-error">
          <primitives.IconWarningTriangleOutlineRegular size={14} />
          <p role="alert">
            {warnings.map((warning, index) => (
              <span key={warning}>
                {index === 0 ? null : <br />}
                {warning}
              </span>
            ))}
          </p>
          <Button type="button" variant="outline" size="sm" onClick={props.onRetry}>
            {props.t('state.retry')}
          </Button>
        </div>
      )}
      {lines.map((line) => (
        <p key={line} className="dsh-openspec-diagnostics-line">
          {line}
        </p>
      ))}
    </div>
  )
}

export interface RootViewProps {
  readonly segment: RootSegment
  readonly changes: ReadState<ChangeListResponse>
  /** Archived cards load when the Archive segment opens. */
  readonly archive?: ReadState<ChangeListResponse>
  readonly capabilities: ReadState<CapabilityInventory>
  /** A background re-read is in flight; the shown rows stay on screen. */
  readonly refreshing?: boolean
  /** Retained content with a failed background read; each view shows its cause. */
  readonly failures?: Readonly<Partial<Record<RootSegment, string | undefined>>>
  /** A failed after-paint totals or archive-preview read; the rows stay. */
  readonly backgroundError?: string
  onRetryBackground?(): void
  /** Observational runtime, context, and official workflow availability. */
  readonly diagnostics?: PanelDiagnostics
  readonly specQuery: string
  readonly archiveQuery: string
  readonly specOrder: SpecOrder
  readonly t: Translate
  readonly now?: Date
  onSegment(segment: RootSegment): void
  onSpecQuery(value: string): void
  onArchiveQuery(value: string): void
  onSpecOrder(order: SpecOrder): void
  onRetry(): void
  onOpenChange(name: string, archived: boolean): void
  onOpenArtifact(name: string, archived: boolean, artifact: ArtifactKind): void
  onOpenCapability(id: string): void
  onExplore(): void
  onPropose(): void
  onSeeArchive(): void
  /** Fill the apply draft for a change that is not complete. */
  onApply(name: string): void
  /** Fill the repair draft for a state that waits on the reader. */
  onRepair(name: string, action: RepairAction): void
  /** Archive a completed change; the click is the authorization. */
  onArchiveChange(name: string): void
  /** The in-flight archive and its last refusal, if any. */
  readonly archiveState?: {
    readonly name?: string
    readonly busy: boolean
    readonly reason?: string
  }
}

/** Newest-first or oldest-first capability ordering. */
type SpecOrder = 'newest' | 'oldest'

/** Root view: the counted workspace header and its three segments. */
export function RootView(props: RootViewProps): ReactNode {
  const { t } = props
  const list = props.changes.phase === 'ready' ? props.changes.value : undefined
  const diagnostics: PanelDiagnostics | undefined =
    props.diagnostics ??
    (list === undefined
      ? undefined
      : {
          ...(list.runtime === undefined ? {} : { runtime: list.runtime }),
          ...(list.workflows === undefined ? {} : { workflows: list.workflows }),
        })
  const inventory = props.capabilities.phase === 'ready' ? props.capabilities.value : undefined
  // The Archive segment's own confirmed read owns its count once it has one; the
  // first Changes response only fills it in while Archive has not been read.
  const archiveRows = props.archive?.phase === 'ready' ? props.archive.value : undefined
  const pending = list?.pending ?? []
  const labels: Record<RootSegment, string> = {
    changes: t('segment.changes'),
    specs: t('segment.specs'),
    archive: t('segment.archive'),
  }
  // A total the fast read has not loaded shows `…`; a confirmed zero shows `0`.
  // The Archive count comes from the newer confirmed read of this workspace: a
  // snapshot stored before a Changes refresh must not hide the fresher count.
  const archiveFromOwnRead =
    archiveRows !== undefined &&
    (list === undefined || archiveRows.workspace === list.workspace) &&
    (list === undefined || (archiveRows.version ?? 0) >= (list.version ?? 0))
  // The Specs count likewise comes from the newer confirmed read: an inventory
  // snapshot stored before a Changes refresh must not hide the fresher count.
  const specsFromOwnRead =
    inventory !== undefined &&
    (list === undefined || inventory.workspace === list.workspace) &&
    (list === undefined || (inventory.version ?? 0) >= (list.version ?? 0))
  const totals: Record<RootSegment, number | 'pending' | undefined> = {
    changes: list === undefined ? undefined : list.counts.active,
    specs:
      inventory !== undefined && specsFromOwnRead
        ? inventory.capabilities.length
        : pending.includes('specs')
          ? 'pending'
          : list?.counts.capabilities,
    archive: archiveFromOwnRead
      ? archiveRows.counts.archived
      : pending.includes('archive')
        ? 'pending'
        : list?.counts.archived,
  }
  const options: SegmentedControlOption<RootSegment>[] = ROOT_SEGMENTS.map((value) => {
    const total = totals[value]
    return {
      value,
      label:
        total === undefined || total === 'pending'
          ? total === 'pending'
            ? `${labels[value]} …`
            : labels[value]
          : `${labels[value]} ${String(total)}`,
    }
  })
  let body: ReactNode
  if (props.segment === 'changes') {
    body = readContent(
      props.changes,
      t,
      props.onRetry,
      (response) => changesBody(response, props),
      props.failures?.changes,
    )
  } else if (props.segment === 'specs') {
    body = readContent(
      props.capabilities,
      t,
      props.onRetry,
      (inventoryValue) => specsBody(inventoryValue.capabilities, props, list),
      props.failures?.specs,
    )
  } else {
    // An older Host carried the archived cards in the change-list response.
    const state = props.archive ?? props.changes
    body = readContent(
      state,
      t,
      props.onRetry,
      (response) => archiveBody(response.archived, props),
      props.failures?.archive,
    )
  }
  // Keep the archive cards from a previous successful read when the header is
  // painted from a warm Host response.
  return (
    <div className="dsh-openspec-panel">
      <header className="dsh-openspec-root-header">
        <div className="dsh-openspec-actions">
          {ActionCard({
            icon: <primitives.IconBrowseOutlineRegular size={14} />,
            title: t('root.explore'),
            body: t('root.exploreBody'),
            onClick: props.onExplore,
          })}
          {ActionCard({
            icon: <primitives.IconPlusOutlineRegular size={14} />,
            title: t('root.propose'),
            body: t('root.proposeBody'),
            onClick: props.onPropose,
          })}
        </div>
      </header>
      {diagnostics === undefined
        ? null
        : panelDiagnostics({ diagnostics, t, onRetry: props.onRetry })}
      <SegmentedControl
        id="dsh-openspec-root"
        value={props.segment}
        options={options}
        onChange={props.onSegment}
        label={t('segment.label')}
        className="dsh-openspec-segments"
      />
      {props.backgroundError === undefined
        ? null
        : errorState({
            message: props.backgroundError,
            t,
            onRetry: props.onRetryBackground ?? props.onRetry,
          })}
      <div className="dsh-openspec-scroll">{body}</div>
    </div>
  )
}

/** The Changes segment: In progress and Complete groups, or the empty state. */
function changesBody(response: ChangeListResponse, props: RootViewProps): ReactNode {
  const active = sortChanges(response.changes).filter((row) => phaseOf(row) !== 'archived')
  if (active.length === 0) return changesEmpty(response, props)
  const inProgress = active.filter((row) => phaseOf(row) !== 'complete')
  const complete = active.filter((row) => phaseOf(row) === 'complete')
  const busy = props.refreshing === true
  // Only the row that is archiving shows the busy label or its own refusal.
  const archiveFacts = (name: string): { archiving: boolean; archiveReason?: string } => {
    const state = props.archiveState
    const mine = state?.name === name
    return {
      archiving: mine && state.busy === true,
      ...(mine && state.reason !== undefined ? { archiveReason: state.reason } : {}),
    }
  }
  return (
    <>
      {inProgress.length > 0 ? (
        <section className="dsh-openspec-section">
          <span className="dsh-openspec-group-label">
            {props.t('group.inProgress')}
            {busy ? refreshingSpinner(props.t) : null}
          </span>
          <div className="dsh-openspec-list">
            {inProgress.map((row) =>
              ChangeCard({
                row,
                t: props.t,
                now: props.now,
                onOpen: (name) => props.onOpenChange(name, false),
                onOpenArtifact: (kind) => props.onOpenArtifact(row.name, false, kind),
                onApply: () => props.onApply(row.name),
                onRepair: (action) => props.onRepair(row.name, action),
              }),
            )}
          </div>
        </section>
      ) : null}
      {complete.length > 0 ? (
        <section className="dsh-openspec-section">
          <span className="dsh-openspec-group-label">
            {props.t('group.complete')}
            {busy && inProgress.length === 0 ? refreshingSpinner(props.t) : null}
          </span>
          <div className="dsh-openspec-list">
            {complete.map((row) =>
              ChangeCard({
                row,
                t: props.t,
                now: props.now,
                onOpen: (name) => props.onOpenChange(name, false),
                onOpenArtifact: (kind) => props.onOpenArtifact(row.name, false, kind),
                onArchive: () => props.onArchiveChange(row.name),
                onRepair: (action) => props.onRepair(row.name, action),
                ...archiveFacts(row.name),
              }),
            )}
          </div>
        </section>
      ) : null}
    </>
  )
}

/** No open work: the newest archived changes; the root header carries the actions and totals. */
function changesEmpty(response: ChangeListResponse, props: RootViewProps): ReactNode {
  const recent = sortArchived(response.archived).slice(0, 3)
  return (
    <div className="dsh-openspec-section">
      {recent.length > 0 ? (
        <section className="dsh-openspec-section">
          <span className="dsh-openspec-group-label">{props.t('group.recentlyArchived')}</span>
          <div className="dsh-openspec-list">
            {recent.map((row) =>
              ChangeCard({
                row,
                t: props.t,
                now: props.now,
                archived: true,
                onOpen: (name) => props.onOpenChange(name, true),
                onOpenArtifact: (kind) => props.onOpenArtifact(row.name, true, kind),
              }),
            )}
          </div>
          <Button type="button" variant="ghost" size="sm" onClick={props.onSeeArchive}>
            {props.t('actions.seeArchive')}
          </Button>
        </section>
      ) : null}
    </div>
  )
}

/** One action card in the empty change list. */
function ActionCard(props: {
  readonly icon: ReactNode
  readonly title: string
  readonly body: string
  onClick(): void
}): ReactNode {
  return (
    <button type="button" className="dsh-openspec-action-card" onClick={props.onClick}>
      <span className="dsh-openspec-action-head">
        {props.icon}
        <span className="dsh-openspec-action-title">{props.title}</span>
      </span>
      <span className="dsh-openspec-action-body">{props.body}</span>
    </button>
  )
}

/** The Specs segment: searchable capability rows with purpose and provenance. */
function specsBody(
  rows: readonly CapabilitySummary[],
  props: RootViewProps,
  list: ChangeListResponse | undefined,
): ReactNode {
  if (rows.length === 0) {
    return (
      <div className="dsh-openspec-section">
        <p className="dsh-openspec-empty-title">{props.t('specs.emptyTitle')}</p>
        <p className="dsh-openspec-meta">{props.t('specs.emptyBody')}</p>
        {(list?.counts.archived ?? 0) > 0 ? (
          <Button type="button" variant="outline" size="sm" onClick={props.onSeeArchive}>
            {props.t('specs.archive')}
          </Button>
        ) : null}
      </div>
    )
  }
  const visible = sortCapabilities(
    rows.filter((row) => matchesQuery(props.specQuery, row.id, row.purpose)),
    props.specOrder,
  )
  const nextOrder: SpecOrder = props.specOrder === 'newest' ? 'oldest' : 'newest'
  const sortLabel = props.t(nextOrder === 'newest' ? 'specs.orderNewest' : 'specs.orderOldest')
  return (
    <div className="dsh-openspec-section">
      <div className="dsh-openspec-filter-row">
        {FilterField({
          label: props.t('specs.filterLabel'),
          placeholder: props.t('specs.filterPlaceholder'),
          value: props.specQuery,
          onChange: props.onSpecQuery,
        })}
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="dsh-openspec-sort"
          aria-label={sortLabel}
          title={sortLabel}
          icon={
            nextOrder === 'newest' ? (
              <primitives.IconChevronDownOutlineRegular size={14} />
            ) : (
              <primitives.IconChevronUpOutlineRegular size={14} />
            )
          }
          onClick={() => props.onSpecOrder(nextOrder)}
        />
        {props.refreshing === true ? refreshingSpinner(props.t) : null}
      </div>
      {visible.length === 0 ? (
        <p className="dsh-openspec-state">{props.t('specs.noMatch')}</p>
      ) : (
        <div className="dsh-openspec-list">
          {visible.map((row) =>
            CapabilityCard({
              row,
              t: props.t,
              now: props.now,
              onOpen: props.onOpenCapability,
            }),
          )}
        </div>
      )}
    </div>
  )
}

/** The Archive segment: newest-first closed work, searchable, read-only. */
function archiveBody(rows: readonly ChangeRow[], props: RootViewProps): ReactNode {
  if (rows.length === 0) {
    return (
      <div className="dsh-openspec-section">
        <p className="dsh-openspec-empty-title">{props.t('archive.emptyTitle')}</p>
        <p className="dsh-openspec-meta">{props.t('archive.emptyBody')}</p>
      </div>
    )
  }
  const visible = sortArchived(rows).filter((row) =>
    matchesQuery(props.archiveQuery, row.name, row.summary),
  )
  return (
    <div className="dsh-openspec-section">
      <div className="dsh-openspec-filter-row">
        {FilterField({
          label: props.t('archive.filterLabel'),
          placeholder: props.t('archive.filterPlaceholder'),
          value: props.archiveQuery,
          onChange: props.onArchiveQuery,
        })}
        {props.refreshing === true ? refreshingSpinner(props.t) : null}
      </div>
      {visible.length === 0 ? (
        <p className="dsh-openspec-state">{props.t('archive.noMatch')}</p>
      ) : (
        <div className="dsh-openspec-list">
          {visible.map((row) =>
            ChangeCard({
              row,
              t: props.t,
              now: props.now,
              archived: true,
              onOpen: (name) => props.onOpenChange(name, true),
              onOpenArtifact: (kind) => props.onOpenArtifact(row.name, true, kind),
            }),
          )}
        </div>
      )}
    </div>
  )
}

/** The acceptance date a capability row sorts by; undated rows sort last. */
function capabilityDate(row: CapabilitySummary): string {
  const accepted = row.lastChange?.date
  if (accepted !== undefined && accepted !== null && accepted !== '') return accepted
  return isoDate(row.modified) ?? ''
}

/** Capabilities ordered by acceptance date, with the most recent first or last. */
function sortCapabilities(
  rows: readonly CapabilitySummary[],
  order: SpecOrder,
): CapabilitySummary[] {
  return [...rows].sort((left, right) => {
    const leftDate = capabilityDate(left)
    const rightDate = capabilityDate(right)
    if (leftDate === rightDate) return left.id.localeCompare(right.id)
    if (leftDate === '') return 1
    if (rightDate === '') return -1
    return order === 'newest'
      ? rightDate.localeCompare(leftDate)
      : leftDate.localeCompare(rightDate)
  })
}

/** A labelled text filter; the label stays visible above the input. */
function FilterField(props: {
  readonly label: string
  readonly placeholder: string
  readonly value: string
  onChange(value: string): void
}): ReactNode {
  const id = `dsh-openspec-filter-${props.label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`
  return (
    <label className="dsh-openspec-filter" htmlFor={id}>
      <span className="dsh-openspec-filter-label">{props.label}</span>
      <primitives.Input
        id={id}
        type="search"
        value={props.value}
        placeholder={props.placeholder}
        icon={<primitives.IconSearchOutlineRegular size={14} />}
        onChange={(event) => props.onChange(event.target.value)}
      />
    </label>
  )
}

/** Props shared by the two change-card branches. */
interface ChangeCardProps {
  readonly row: ChangeRow
  readonly t: Translate
  readonly now?: Date
  readonly archived?: boolean
  /** An archive action is in flight for this row. */
  readonly archiving?: boolean
  /** The Host's bounded archive refusal, shown inline. */
  readonly archiveReason?: string
  onOpen(name: string): void
  onOpenArtifact?(kind: ArtifactKind): void
  onApply?(): void
  onArchive?(): void
  /** Fill the repair draft for a state that waits on the reader. */
  onRepair?(action: RepairAction): void
}

/** One change card: the active gutter row, or the archived history row. */
function ChangeCard(props: ChangeCardProps): ReactNode {
  if (props.archived === true || props.row.archived === true) return archivedChangeCard(props)
  return activeChangeCard(props)
}

/** Shared completion gutter: visible percentage, exact counts for hover and assistive technology. */
function ChangeGutter(props: { readonly row: ChangeRow; readonly t: Translate }): ReactNode {
  const { row, t } = props
  const percent = taskPercent(row)
  const counts =
    percent === null
      ? undefined
      : `${String(row.completedTasks)}/${String(row.totalTasks)} ${t('change.tasks')}`
  const state = percent === null ? 'empty' : percent === 100 ? 'complete' : 'progress'
  return (
    <span className="dsh-openspec-change-gutter">
      <span
        className="dsh-openspec-change-percent"
        data-state={state}
        {...(counts === undefined ? {} : { title: counts })}
        aria-hidden="true"
      >
        {percent === null ? '—' : `${String(percent)}%`}
      </span>
      {counts === undefined ? null : <span className="dsh-openspec-visually-hidden">{counts}</span>}
    </span>
  )
}

interface DeliveryActionGate {
  readonly enabled: boolean
  readonly reason?: string
}

interface DeliveryActionChange {
  readonly delivery?: DeliveryFact
  readonly completedTasks: number
  readonly totalTasks: number
  readonly review?: { readonly canonical?: { readonly state: string } }
}

function allTasksChecked(change: DeliveryActionChange): boolean {
  return change.totalTasks > 0 && change.completedTasks >= change.totalTasks
}

/** Apply availability for legacy changes and milestone delivery records. */
function applyGate(change: DeliveryActionChange, t: Translate): DeliveryActionGate {
  const delivery = change.delivery
  if (delivery === undefined || delivery.mode === 'legacy') {
    if (allTasksChecked(change)) return { enabled: false, reason: t('change.applyComplete') }
    if (change.review?.canonical?.state !== 'pass') {
      return { enabled: false, reason: t('change.applyNeedsReview') }
    }
    return { enabled: true }
  }
  if (delivery.mode === 'invalid') {
    return { enabled: false, reason: `${t('change.deliveryInvalid')}: ${delivery.error}` }
  }
  const record = delivery.record
  if (record.implementationPr?.state === 'merged') {
    return {
      enabled: false,
      reason: allTasksChecked(change)
        ? t('change.applyComplete')
        : t('change.applyImplementationMerged'),
    }
  }
  if (record.planPr?.state !== 'merged') {
    return { enabled: false, reason: t('change.applyPlanNotMerged') }
  }
  if (delivery.planMerge === 'mismatch') {
    return { enabled: false, reason: t('change.applyPlanChanged') }
  }
  if (delivery.planMerge !== 'current') {
    return { enabled: false, reason: t('change.applyPlanUnverified') }
  }
  if (change.review?.canonical?.state !== 'pass') {
    return { enabled: false, reason: t('change.applyNeedsReview') }
  }
  return { enabled: true }
}

/** Archive availability for legacy changes and milestone delivery records. */
function archiveGate(change: DeliveryActionChange, t: Translate): DeliveryActionGate {
  const delivery = change.delivery
  if (delivery === undefined || delivery.mode === 'legacy') {
    return allTasksChecked(change)
      ? { enabled: true }
      : { enabled: false, reason: t('change.archiveIncomplete') }
  }
  if (delivery.mode === 'invalid') {
    return { enabled: false, reason: `${t('change.deliveryInvalid')}: ${delivery.error}` }
  }
  if (delivery.record.implementationPr?.state !== 'merged') {
    return { enabled: false, reason: t('change.archiveImplementationOpen') }
  }
  return allTasksChecked(change)
    ? { enabled: true }
    : { enabled: false, reason: t('change.archiveIncomplete') }
}

/** An active change: a completion gutter, then name, purpose, optional repair and navigation. */
function activeChangeCard(props: ChangeCardProps): ReactNode {
  const { row, t } = props
  const complete = isComplete(row)
  const apply = applyGate(row, t)
  const archive = archiveGate(row, t)
  const updated = relativeLabel(row.modified, props.now)
  const purpose = summaryText(row.why ?? row.summary) === null ? null : (row.why ?? row.summary)
  const head = (
    <span className="dsh-openspec-card-head">
      <span className="dsh-openspec-card-title">{row.name}</span>
      {updated === null ? null : <span className="dsh-openspec-card-count">{updated}</span>}
    </span>
  )
  const purposeNode =
    purpose === null ? null : (
      <span
        className="dsh-openspec-purpose dsh-openspec-purpose-clamp dsh-openspec-purpose-two"
        title={purpose}
      >
        {purpose}
      </span>
    )
  const facts =
    row.totalTasks > 0 ? null : (
      <span className="dsh-openspec-change-facts">
        <span>{t('change.tasksNotWritten')}</span>
        <button
          type="button"
          className="dsh-openspec-change-repair-action"
          title={t('change.finishPlanHint')}
          onClick={(event) => {
            event.stopPropagation()
            props.onRepair?.('finish-planning')
          }}
        >
          {t('change.finishPlan')}
        </button>
      </span>
    )
  const nav = (
    <span className="dsh-openspec-change-nav">
      {changeNav({ row, t, onOpenArtifact: props.onOpenArtifact })}
      <span className="dsh-openspec-change-actions">
        <Button
          type="button"
          variant={complete ? 'ghost' : 'outline'}
          size="sm"
          disabled={!apply.enabled || props.onApply === undefined}
          {...(apply.reason === undefined ? {} : { title: apply.reason })}
          onClick={(event) => {
            event.stopPropagation()
            if (apply.enabled && props.onApply !== undefined) props.onApply()
          }}
        >
          {t('change.applyShort')}
        </Button>
        <Button
          type="button"
          variant={complete ? 'outline' : 'ghost'}
          size="sm"
          disabled={!archive.enabled || props.archiving === true}
          {...(archive.reason === undefined ? {} : { title: archive.reason })}
          onClick={(event) => {
            event.stopPropagation()
            if (archive.enabled && props.archiving !== true) props.onArchive?.()
          }}
        >
          {props.archiving === true ? t('change.archiving') : t('change.archive')}
        </Button>
      </span>
    </span>
  )
  const refusal =
    props.archiveReason === undefined ? null : (
      <span className="dsh-openspec-action-refusal" role="alert">
        {`${t('change.archiveRefused')}: ${props.archiveReason}`}
      </span>
    )
  return (
    // biome-ignore lint/a11y/useSemanticElements: the card's own buttons cannot nest inside a <button>; the row keeps Enter/Space.
    <div
      role="button"
      tabIndex={0}
      className="dsh-openspec-change-row"
      onClick={() => props.onOpen(row.name)}
      onKeyDown={(event) => {
        // A nested button handles its own Enter/Space; only the row itself opens.
        if (event.target !== event.currentTarget) return
        if (event.key !== 'Enter' && event.key !== ' ') return
        event.preventDefault()
        props.onOpen(row.name)
      }}
    >
      {ChangeGutter({ row, t })}
      <span className="dsh-openspec-change-body">
        {head}
        {purposeNode}
        {facts}
        {nav}
        {refusal}
      </span>
    </div>
  )
}

/** An archived change: read-only history sharing the completion gutter and navigation. */
function archivedChangeCard(props: ChangeCardProps): ReactNode {
  const { row, t } = props
  const updated = relativeLabel(row.modified, props.now)
  const purpose = row.why ?? row.summary
  const head = (
    <span className="dsh-openspec-card-head">
      <span className="dsh-openspec-card-title">{row.name}</span>
      {updated === null ? null : (
        <span className="dsh-openspec-card-count">{`${t('change.updated')} ${updated}`}</span>
      )}
    </span>
  )
  const purposeNode =
    summaryText(purpose) === null ? null : (
      <span
        className="dsh-openspec-purpose dsh-openspec-purpose-clamp dsh-openspec-purpose-two"
        title={purpose ?? undefined}
      >
        {purpose}
      </span>
    )
  const nav = (
    <span className="dsh-openspec-change-nav">
      {changeNav({ row, t, onOpenArtifact: props.onOpenArtifact })}
      {row.commit === undefined || row.commit === null ? null : (
        <span className="dsh-openspec-card-tail">{CommitFactView({ commit: row.commit })}</span>
      )}
    </span>
  )
  return (
    // biome-ignore lint/a11y/useSemanticElements: the card's own buttons cannot nest inside a <button>; the row keeps Enter/Space.
    <div
      role="button"
      tabIndex={0}
      className="dsh-openspec-change-row dsh-openspec-card-archived"
      onClick={() => props.onOpen(row.name)}
      onKeyDown={(event) => {
        // A nested button handles its own Enter/Space; only the row itself opens.
        if (event.target !== event.currentTarget) return
        if (event.key !== 'Enter' && event.key !== ' ') return
        event.preventDefault()
        props.onOpen(row.name)
      }}
    >
      {ChangeGutter({ row, t })}
      <span className="dsh-openspec-change-body">
        {head}
        {purposeNode}
        {nav}
      </span>
    </div>
  )
}

/** The active row's artifact navigation: one ghost text button per written artifact. */
function changeNav(props: {
  readonly row: ChangeRow
  readonly t: Translate
  onOpenArtifact?(kind: ArtifactKind): void
}): ReactNode[] {
  const presence = props.row.presence
  const facts: { readonly kind: ArtifactKind; readonly label: string; readonly title?: string }[] =
    []
  if (presence.proposal) facts.push({ kind: 'proposal', label: props.t('presence.proposal') })
  if (presence.design) facts.push({ kind: 'design', label: props.t('presence.design') })
  if (presence.specs > 0) {
    const requirements = props.row.requirementCount ?? 0
    // The word names the artifact; the number is the requirement count, as the design mock reads it.
    const specs = props.t('presence.specs')
    facts.push({
      kind: 'specs',
      label: requirements > 0 ? `${specs} ${String(requirements)}` : specs,
      ...(requirements > 0
        ? { title: `${String(requirements)} ${props.t('capability.requirements')}` }
        : {}),
    })
  }
  if (presence.tasks) {
    const tasks = props.t('presence.tasks')
    const total = props.row.totalTasks
    facts.push({ kind: 'tasks', label: total > 0 ? `${tasks} ${String(total)}` : tasks })
  }
  return facts.map((fact) => (
    <button
      type="button"
      className="dsh-openspec-change-nav-item"
      key={fact.kind}
      disabled={props.onOpenArtifact === undefined}
      {...(fact.title === undefined ? {} : { title: fact.title })}
      onClick={(event) => {
        event.stopPropagation()
        props.onOpenArtifact?.(fact.kind)
      }}
    >
      {fact.label}
    </button>
  ))
}

/** One capability row: date, name, purpose, and acceptance/commit facts. */
function CapabilityCard(props: {
  readonly row: CapabilitySummary
  readonly t: Translate
  readonly now?: Date
  onOpen(id: string): void
}): ReactNode {
  const provenance = props.row.lastChange
  const commit = props.row.commit ?? provenance?.commit ?? null
  const updated = relativeLabel(props.row.modified, props.now)
  return (
    <button type="button" className="dsh-openspec-card" onClick={() => props.onOpen(props.row.id)}>
      <span className="dsh-openspec-card-head">
        <span className="dsh-openspec-card-title">{props.row.id}</span>
        {updated === null ? null : (
          <span className="dsh-openspec-card-count">{`${props.t('change.updated')} ${updated}`}</span>
        )}
      </span>
      {summaryText(props.row.purpose) === null ? null : (
        <primitives.Tooltip label={props.row.purpose ?? ''} portal>
          <span className="dsh-openspec-purpose dsh-openspec-purpose-clamp dsh-openspec-purpose-one">
            {props.row.purpose}
          </span>
        </primitives.Tooltip>
      )}
      <span className="dsh-openspec-meta">
        <span className="dsh-openspec-artifact-count">
          {`${String(props.row.requirementCount)} ${props.t('specs.req')}`}
        </span>
        <span className="dsh-openspec-tags">
          {provenance === undefined || provenance === null ? null : (
            <span>{`${props.t('specs.acceptedVia')} ${provenance.name}`}</span>
          )}
        </span>
        {commit === null ? null : (
          <span className="dsh-openspec-card-tail">{CommitFactView({ commit })}</span>
        )}
      </span>
    </button>
  )
}

/** One progress bar: the track, a text line, and an optional tooltip. */
export function ProgressBar(props: {
  readonly done: number
  readonly total: number
  readonly t: Translate
  /** Bar text; defaults to `4/12 tasks`. */
  readonly label?: string
  readonly tooltip?: string
}): ReactNode {
  const ratio = props.total <= 0 ? 0 : Math.min(1, props.done / props.total)
  const bar = (
    <span
      className="dsh-openspec-progress"
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={props.total}
      aria-valuenow={props.done}
    >
      <span className="dsh-openspec-progress-track">
        <span className="dsh-openspec-progress-fill" style={{ width: `${String(ratio * 100)}%` }} />
      </span>
      <span className="dsh-openspec-progress-label">
        {props.label ?? `${String(props.done)}/${String(props.total)} ${props.t('change.tasks')}`}
      </span>
    </span>
  )
  return props.tooltip === undefined ? (
    bar
  ) : (
    <primitives.Tooltip label={props.tooltip} portal>
      {bar}
    </primitives.Tooltip>
  )
}

/** The branch icon, short hash (a commit page when known), date, and subject on demand. */
function CommitFactView(props: {
  readonly commit: {
    readonly short: string
    readonly at: string
    readonly subject: string
    readonly url?: string
  }
}): ReactNode {
  const href = props.commit.url
  return (
    <span className="dsh-openspec-commit">
      <span className="dsh-openspec-commit-ref">
        <primitives.IconBranchOutlineRegular size={14} />
        <primitives.Tooltip
          label={props.commit.subject === '' ? props.commit.short : props.commit.subject}
          portal
        >
          {href === undefined ? (
            <span>{props.commit.short}</span>
          ) : (
            <a
              className="dsh-openspec-commit-link"
              href={href}
              target="_blank"
              rel="noreferrer"
              onClick={(event) => event.stopPropagation()}
            >
              {props.commit.short}
            </a>
          )}
        </primitives.Tooltip>
      </span>
      {props.commit.at === '' ? null : (
        <span className="dsh-openspec-meta">{props.commit.at.slice(0, 10)}</span>
      )}
    </span>
  )
}

export interface ChangeViewProps {
  readonly change: ChangeDetail
  readonly artifact: ArtifactKind
  readonly delta: string | undefined
  readonly requirementQuery: string
  readonly t: Translate
  readonly labels: MarkdownLabels
  /** A background re-read is in flight; the shown artifact stays on screen. */
  readonly refreshing?: boolean
  /** An archive request is in flight for this change. */
  readonly archiving?: boolean
  /** The Host's bounded archive refusal, shown inline. */
  readonly archiveReason?: string
  readonly now?: Date
  onArtifact(kind: ArtifactKind): void
  onDelta(capability: string): void
  onRequirementQuery(value: string): void
  onApply(): void
  /** Archive the completed change; the click is the authorization. */
  onArchive?(): void
  onReviewAction?(action: ReviewAction): void
  onRepairFindings?(): void
  onOpenCapability(id: string): void
}

function reviewStateKey(state: string | undefined): string {
  if (state === 'reviewing') return 'review.reviewing'
  if (state === 'findings') return 'review.findingsState'
  if (state === 'pass') return 'review.pass'
  if (state === 'stale') return 'review.stale'
  if (state === 'unavailable') return 'review.unavailable'
  if (state === 'draft') return 'review.draftState'
  if (state === 'cancelled') return 'review.cancelled'
  return 'review.pending'
}

/** Change view: header, artifact tabs, and the selected readable body. */
export function ChangeView(props: ChangeViewProps): ReactNode {
  const { change, artifact, delta, t, labels } = props
  const archived = change.archived === true
  const complete = !archived && isComplete(change)
  const reviewPass = change.review?.canonical?.state === 'pass'
  const apply = applyGate(change, t)
  const archive = archiveGate(change, t)
  const locked = !archived && !reviewPass
  const reviewState = change.review?.effective ?? change.review?.canonical.state ?? 'pending'
  const findings = change.review?.canonical?.findings ?? null
  const deltas = change.deltas ?? []
  const baseId = `dsh-openspec-artifacts-${archived ? 'archived' : 'active'}-${encodeURIComponent(change.name)}`
  const missingArtifacts = ARTIFACT_KINDS.filter((kind) => !hasArtifact(change, kind)).map((kind) =>
    artifactLabel(kind, change, t),
  )
  const options = ARTIFACT_KINDS.map((kind): SegmentedControlOption<ArtifactKind> => {
    const available = hasArtifact(change, kind)
    const label = artifactLabel(kind, change, t)
    return {
      value: kind,
      label,
      disabled: !available || locked,
      ...(available ? {} : { title: t('artifact.notWritten') }),
    }
  })
  const updated = relativeLabel(change.modified, props.now)
  const archivedOn = isoDate(change.archivedAt)
  return (
    <div className="dsh-openspec-panel">
      <header className="dsh-openspec-detail-header">
        <div className="dsh-openspec-card-head">
          <h2 className="dsh-openspec-detail-title">{change.name}</h2>
          {archived ? <Tag tone="quiet">{t('phase.archived')}</Tag> : null}
          {archivedOn === null ? null : <Tag tone="quiet">{archivedOn}</Tag>}
          {props.refreshing === true ? refreshingSpinner(t) : null}
        </div>
        {summaryText(change.summary) === null ? null : (
          <p className="dsh-openspec-purpose">{change.summary}</p>
        )}
        <div className="dsh-openspec-progress-row">
          {change.totalTasks > 0 ? (
            ProgressBar({ done: change.completedTasks, total: change.totalTasks, t })
          ) : (
            <span className="dsh-openspec-meta">{t('change.tasksNotWritten')}</span>
          )}
          {archived ? null : complete ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!archive.enabled || props.archiving === true}
              {...(archive.reason === undefined ? {} : { title: archive.reason })}
              onClick={archive.enabled && props.archiving !== true ? props.onArchive : undefined}
            >
              {props.archiving === true ? t('change.archiving') : t('change.archive')}
            </Button>
          ) : (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!apply.enabled}
              {...(apply.reason === undefined ? {} : { title: apply.reason })}
              onClick={apply.enabled ? props.onApply : undefined}
            >
              {t('change.apply')}
            </Button>
          )}
        </div>
        <div className="dsh-openspec-meta">
          {updated === null ? null : <span>{`${t('change.updated')} ${updated}`}</span>}
          {change.commit === undefined || change.commit === null
            ? null
            : CommitFactView({ commit: change.commit })}
        </div>
        {props.archiveReason === undefined ? null : (
          <p className="dsh-openspec-action-refusal" role="alert">
            {`${t('change.archiveRefused')}: ${props.archiveReason}`}
          </p>
        )}
      </header>
      {archived ? null : (
        <section className="dsh-openspec-gate" aria-label={t('review.title')}>
          <div className="dsh-openspec-gate-head">
            <h3>{t('review.title')}</h3>
            <Tag
              tone={
                reviewState === 'pass' ? 'info' : reviewState === 'findings' ? 'danger' : 'warning'
              }
            >
              {t(reviewStateKey(reviewState))}
            </Tag>
          </div>
          <ol className="dsh-openspec-gate-steps">
            <li>{t('review.plan')}</li>
            <li>{t('review.independent')}</li>
            <li>{t('review.access')}</li>
          </ol>
          <p className="dsh-openspec-gate-copy">
            {t(
              reviewPass ? (complete ? 'review.completeCopy' : 'review.passCopy') : 'review.locked',
            )}
          </p>
          {findings === null ? null : (
            <div className="dsh-openspec-gate-findings">
              <strong>{t('review.findings')}</strong>
              <p>{findings}</p>
            </div>
          )}
          {locked ? (
            <div className="dsh-openspec-gate-actions">
              {reviewState === 'reviewing' ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => props.onReviewAction?.('cancel-review')}
                >
                  {t('review.cancel')}
                </Button>
              ) : null}
              {reviewState === 'findings' ? (
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  disabled={props.onRepairFindings === undefined}
                  onClick={props.onRepairFindings}
                >
                  {t('review.repair')}
                </Button>
              ) : null}
              {reviewState === 'unavailable' || reviewState === 'draft' ? (
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  onClick={() => props.onReviewAction?.('discuss-draft')}
                >
                  {t('review.draft')}
                </Button>
              ) : null}
              {reviewState === 'pending' ||
              reviewState === 'stale' ||
              reviewState === 'unavailable' ||
              reviewState === 'draft' ||
              reviewState === 'cancelled' ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => props.onReviewAction?.('retry-review')}
                >
                  {t('review.retry')}
                </Button>
              ) : null}
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled
                title={t('change.applyNeedsReview')}
              >
                {t('change.apply')}
              </Button>
            </div>
          ) : null}
        </section>
      )}
      <SegmentedControl
        id={baseId}
        value={artifact}
        options={options}
        onChange={(kind) => {
          if (!hasArtifact(change, kind)) return
          props.onArtifact(kind)
        }}
        label={t('change.artifactLabel')}
      />
      {missingArtifacts.length === 0 ? null : (
        <p className="dsh-openspec-missing-artifacts">
          {`${missingArtifacts.join(', ')}: ${t('artifact.notWritten')}`}
        </p>
      )}
      <div
        className="dsh-openspec-scroll"
        id={`${baseId}-${artifact}-panel`}
        role="tabpanel"
        aria-labelledby={`${baseId}-${artifact}`}
      >
        {locked ? (
          <div className="dsh-openspec-locked">
            <p className="dsh-openspec-gate-copy">{t('review.locked')}</p>
          </div>
        ) : (
          artifactBody(change, artifact, delta, deltas, t, labels, props)
        )}
      </div>
    </div>
  )
}

/** Distinct capabilities the structured deltas and raw Markdown fallbacks touch. */
function capabilityList(change: ChangeDetail): string[] {
  return [
    ...new Set([
      ...(change.deltas ?? []).map((entry) => entry.capability),
      ...change.specs.map((spec) => spec.capability),
    ]),
  ]
}

/** Tab label: the shared word, with the delta count where it matters. */
function artifactLabel(kind: ArtifactKind, change: ChangeDetail, t: Translate): string {
  if (kind !== 'specs') return t(`artifact.${kind}`)
  const listed = capabilityList(change).length
  const count = listed > 0 ? listed : (change.presence?.specs ?? 0)
  return `${t('artifact.specs')} (${String(count)})`
}

/** Whether the header's file facts state that this artifact exists. */
function artifactKnown(change: ChangeDetail, kind: ArtifactKind): boolean {
  if (kind === 'specs') return (change.presence?.specs ?? 0) > 0
  // A schema-defined task path is CLI-confirmed but invisible to the local walk.
  if (kind === 'tasks') return hasArtifact(change, 'tasks')
  return change.presence?.[kind] === true
}

/** The selected artifact: Markdown body, delta cards, or the task checklist. */
function artifactBody(
  change: ChangeDetail,
  artifact: ArtifactKind,
  delta: string | undefined,
  deltas: readonly Delta[],
  t: Translate,
  labels: MarkdownLabels,
  props: ChangeViewProps,
): ReactNode {
  // A body the Host deferred renders its loading line, not "not written".
  const deferred = (change.pending ?? []).length > 0
  if (artifact === 'specs') {
    if (capabilityList(change).length === 0) {
      if (deferred && artifactKnown(change, 'specs')) {
        return <p className="dsh-openspec-state">{t('state.loading')}</p>
      }
      return <p className="dsh-openspec-state">{t('artifact.notWritten')}</p>
    }
    return DeltaView({
      deltas,
      specs: change.specs,
      selected: delta,
      query: props.requirementQuery,
      t,
      labels,
      onDelta: props.onDelta,
      onRequirementQuery: props.onRequirementQuery,
      onOpenCapability: props.onOpenCapability,
    })
  }
  if (artifact === 'tasks') {
    if (
      deferred &&
      artifactKnown(change, 'tasks') &&
      change.artifacts.tasks === null &&
      (change.taskFiles?.length ?? 0) === 0 &&
      (change.taskFilePaths?.length ?? 0) === 0
    ) {
      return <p className="dsh-openspec-state">{t('state.loading')}</p>
    }
    return TaskChecklist({
      content: change.artifacts.tasks,
      files: change.taskFiles,
      completedTasks: change.completedTasks,
      totalTasks: change.totalTasks,
      t,
    })
  }
  const body = change.artifacts[artifact]
  if (body === null) {
    if (deferred && artifactKnown(change, artifact)) {
      return <p className="dsh-openspec-state">{t('state.loading')}</p>
    }
    return <p className="dsh-openspec-state">{t('artifact.notWritten')}</p>
  }
  return (
    <div className="dsh-openspec-body">
      <MarkdownText text={body} labels={labels} />
    </div>
  )
}

/** Structured delta cards, capability pills, and the accepted-spec action. */
function DeltaView(props: {
  readonly deltas: readonly Delta[]
  readonly specs: readonly DeltaSpec[]
  readonly selected: string | undefined
  readonly query: string
  readonly t: Translate
  readonly labels: MarkdownLabels
  onDelta(capability: string): void
  onRequirementQuery(value: string): void
  onOpenCapability(id: string): void
}): ReactNode {
  const capabilities = [
    ...new Set([...deltaCapabilities(props.deltas), ...props.specs.map((spec) => spec.capability)]),
  ]
  const current = capabilities.find((entry) => entry === props.selected) ?? capabilities[0]
  if (current === undefined) return null
  // A mixed delta file carries one entry per operation for the same capability.
  const groups = props.deltas.filter((entry) => entry.capability === current)
  const raw = props.specs.find((spec) => spec.capability === current)
  return (
    <div className="dsh-openspec-section">
      {capabilities.length > 1 ? (
        <div className="dsh-openspec-deltas">
          <span className="dsh-openspec-group-label">
            {`${String(capabilities.length)} ${props.t('change.deltas')}`}
          </span>
          {capabilities.map((entry) => (
            <Pill key={entry} active={entry === current} onClick={() => props.onDelta(entry)}>
              {entry}
            </Pill>
          ))}
        </div>
      ) : null}
      {groups.length === 0 ? (
        raw === undefined ? (
          <p className="dsh-openspec-state">{props.t('artifact.notWritten')}</p>
        ) : (
          <>
            <div className="dsh-openspec-delta-head">
              <span className="dsh-openspec-card-title">{current}</span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                icon={<primitives.IconRightUpOutlineRegular size={14} />}
                onClick={() => props.onOpenCapability(current)}
              >
                {props.t('capability.openAccepted')}
              </Button>
            </div>
            {/* Archived unparsed-file fallback: the file body stays readable. */}
            <div className="dsh-openspec-body">
              <MarkdownText text={raw.body} labels={props.labels} />
            </div>
          </>
        )
      ) : (
        groups.map((entry) => (
          <div className="dsh-openspec-section" key={`${entry.capability}-${entry.operation}`}>
            <div className="dsh-openspec-delta-head">
              <Tag tone={operationTone(entry.operation)}>{entry.operation}</Tag>
              <span className="dsh-openspec-card-title">{entry.capability}</span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                icon={<primitives.IconRightUpOutlineRegular size={14} />}
                onClick={() => props.onOpenCapability(entry.capability)}
              >
                {props.t('capability.openAccepted')}
              </Button>
            </div>
            {entry.rename === undefined ? null : (
              <p className="dsh-openspec-rename">
                {`${props.t('delta.from')} ${entry.rename.from} → ${props.t('delta.to')} ${entry.rename.to}`}
              </p>
            )}
            {RequirementList({
              requirements: entry.requirements,
              query: props.query,
              t: props.t,
              onQuery: props.onRequirementQuery,
            })}
          </div>
        ))
      )}
    </div>
  )
}

/** Semantic tone per delta operation; one operation always keeps one tone. */
function operationTone(operation: Delta['operation']): TagTone {
  if (operation === 'ADDED') return 'info'
  if (operation === 'REMOVED') return 'danger'
  if (operation === 'RENAMED') return 'warning'
  return 'neutral'
}

export interface RequirementListProps {
  readonly requirements: readonly Requirement[]
  readonly query: string
  readonly t: Translate
  onQuery(value: string): void
}

/** Requirement cards with the >12 filter; used by delta and capability views. */
export function RequirementList(props: RequirementListProps): ReactNode {
  const filterable = props.requirements.length > 12
  const visible = filterable
    ? props.requirements.filter((requirement) =>
        matchesQuery(props.query, requirement.name, requirement.text),
      )
    : props.requirements
  if (props.requirements.length === 0) return null
  return (
    <div className="dsh-openspec-section">
      {filterable
        ? FilterField({
            label: props.t('requirements.filterLabel'),
            placeholder: props.t('requirements.filterPlaceholder'),
            value: props.query,
            onChange: props.onQuery,
          })
        : null}
      {visible.length === 0 ? (
        <p className="dsh-openspec-state">{props.t('requirements.noMatch')}</p>
      ) : (
        <div className="dsh-openspec-list">
          {visible.map((requirement) => RequirementCard({ requirement, t: props.t }))}
        </div>
      )}
    </div>
  )
}

/** One requirement card: name, inline text, and labelled scenario blocks. */
function RequirementCard(props: {
  readonly requirement: Requirement
  readonly t: Translate
}): ReactNode {
  return (
    <article className="dsh-openspec-requirement">
      <h4 className="dsh-openspec-requirement-title">{props.requirement.name}</h4>
      <p className="dsh-openspec-requirement-text">
        {InlineText({ text: props.requirement.text })}
      </p>
      {props.requirement.scenarios.map((scenario) => ScenarioBlock({ scenario, t: props.t }))}
    </article>
  )
}

interface ScenarioStep {
  readonly label: string
  readonly text: string
}

/** Split `- **WHEN** …` scenario bullets into labelled steps. */
export function scenarioSteps(rawText: string): ScenarioStep[] {
  const steps: ScenarioStep[] = []
  for (const rawLine of rawText.split('\n')) {
    const line = rawLine.trim()
    if (line === '') continue
    const body = line.replace(/^[-*+]\s+/, '')
    const match = /^(?:\*\*)?(WHEN|THEN|AND|BUT)(?:\*\*)?\s*(.*)$/.exec(body)
    if (match === null) {
      steps.push({ label: '', text: body })
    } else {
      steps.push({ label: match[1] ?? '', text: match[2] ?? '' })
    }
  }
  return steps
}

/** One scenario with its WHEN/THEN/AND/BUT step tags. */
function ScenarioBlock(props: {
  readonly scenario: { readonly name: string; readonly rawText: string }
  readonly t: Translate
}): ReactNode {
  return (
    <div className="dsh-openspec-scenario">
      <span className="dsh-openspec-scenario-name">
        {`${props.t('scenario.label')} ${props.scenario.name}`}
      </span>
      {scenarioSteps(props.scenario.rawText).map((step, index) => (
        <span className="dsh-openspec-step" key={`${step.label}-${String(index)}`}>
          {step.label === '' ? null : (
            <span className="dsh-openspec-step-tag">
              {props.t(`scenario.${step.label.toLowerCase()}`)}
            </span>
          )}
          <span>{InlineText({ text: step.text })}</span>
        </span>
      ))}
    </div>
  )
}

const INLINE_PATTERN = /\*\*([^*]+)\*\*|\*([^*]+)\*|\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g
const CODE_SLOT = /\uE000(\d+)\uE000/g
const KEYWORDS = new Set(['SHALL', 'MUST', 'MUST NOT'])
const KEYWORD_PATTERN = /\b(MUST NOT|SHALL|MUST)\b/

/**
 * The panel's small inline Markdown renderer: backticked code, strong,
 * emphasis, http(s) links, and normative keywords marked without changing text.
 * Code spans are masked before emphasis/link matching, so a `*` inside code is
 * never read as an emphasis delimiter.
 */
export function InlineText(props: { readonly text: string }): ReactNode {
  const codes: string[] = []
  const masked = props.text.replace(/`([^`]+)`/g, (_whole, code: string) => {
    codes.push(code)
    return `\uE000${String(codes.length - 1)}\uE000`
  })
  return <>{inlineNodes(masked, codes)}</>
}

/** Emphasis, strong, and link matching over text whose code spans are masked. */
function inlineNodes(text: string, codes: readonly string[]): ReactNode[] {
  const nodes: ReactNode[] = []
  let last = 0
  let key = 0
  for (const match of text.matchAll(INLINE_PATTERN)) {
    const index = match.index ?? 0
    if (index > last) nodes.push(...plainNodes(text.slice(last, index), codes, key++))
    const strong = match[1]
    const emphasis = match[2]
    const label = match[3]
    const href = match[4]
    if (strong !== undefined) {
      // InlineText has no hooks, so nesting it as a call keeps the renderer
      // usable from the hook-mock test harness as well as from React.
      nodes.push(<strong key={`strong-${String(key)}`}>{inlineNodes(strong, codes)}</strong>)
    } else if (emphasis !== undefined) {
      nodes.push(<em key={`em-${String(key)}`}>{inlineNodes(emphasis, codes)}</em>)
    } else if (label !== undefined && href !== undefined) {
      nodes.push(
        <a key={`link-${String(key)}`} href={href} target="_blank" rel="noreferrer">
          {inlineNodes(label, codes)}
        </a>,
      )
    }
    key += 1
    last = index + match[0].length
  }
  if (last < text.length) nodes.push(...plainNodes(text.slice(last), codes, key))
  return nodes
}

/** One unstyled run: masked code slots become code, everything else keywords. */
function plainNodes(text: string, codes: readonly string[], keyBase: number): ReactNode[] {
  const nodes: ReactNode[] = []
  let last = 0
  let key = keyBase
  for (const match of text.matchAll(CODE_SLOT)) {
    const index = match.index ?? 0
    if (index > last) {
      for (const node of keywordNodes(text.slice(last, index), key)) nodes.push(node)
      key += 1
    }
    const code = codes[Number(match[1])] ?? ''
    nodes.push(
      <code className="dsh-openspec-code" key={`code-${String(key)}`}>
        {code}
      </code>,
    )
    key += 1
    last = index + match[0].length
  }
  if (last < text.length) {
    for (const node of keywordNodes(text.slice(last), key)) nodes.push(node)
  }
  return nodes
}

/** Split plain text around the normative keywords; case-sensitive by construction. */
function keywordNodes(text: string, keyBase: number): ReactNode[] {
  const parts = text.split(KEYWORD_PATTERN)
  const nodes: ReactNode[] = []
  for (const part of parts) {
    if (part === '') continue
    if (KEYWORDS.has(part)) {
      nodes.push(
        <span className="dsh-openspec-keyword" key={`kw-${String(keyBase)}-${part}`}>
          {part}
        </span>,
      )
    } else {
      nodes.push(part)
    }
    keyBase += 1
  }
  return nodes
}

export interface TaskChecklistProps {
  readonly content: string | null
  readonly files?: readonly TaskFile[]
  readonly completedTasks: number
  readonly totalTasks: number
  readonly t: Translate
}

/**
 * The Tasks artifact: grouped checklist from the change's task files, with the
 * pinned CLI grammar and the header's counts kept authoritative.
 */
export function TaskChecklist(props: TaskChecklistProps): ReactNode {
  const sources: readonly TaskFile[] =
    props.files !== undefined && props.files.length > 0
      ? props.files
      : props.content === null
        ? []
        : [{ path: '', body: props.content }]
  if (sources.length === 0) {
    return <p className="dsh-openspec-state">{props.t('artifact.notWritten')}</p>
  }
  const groups = sources
    .flatMap((file) => parseTaskGroups(file.body))
    .filter((group) => group.tasks.length > 0)
  const parsed: TaskLine[] = sources.flatMap((file) => parseTaskLines(file.body))
  const remainder = props.totalTasks - parsed.length
  if (groups.length === 0 && props.totalTasks === 0) {
    return <p className="dsh-openspec-state">{props.t('change.tasksNotWritten')}</p>
  }
  return (
    <div className="dsh-openspec-section">
      {remainder === 0 ? null : (
        <p className="dsh-openspec-meta">
          {`${String(Math.abs(remainder))} ${props.t('change.unparsedTasks')}`}
        </p>
      )}
      {groups.map((group, index) => {
        const done = group.tasks.filter((task) => task.done).length
        return (
          <section className="dsh-openspec-task-group" key={`${group.title}-${String(index)}`}>
            <span className="dsh-openspec-task-group-head">
              <span className="dsh-openspec-group-label">
                {group.title === '' ? props.t('change.tasks') : group.title}
              </span>
              <span className="dsh-openspec-meta">
                {`${String(done)}/${String(group.tasks.length)}`}
              </span>
            </span>
            <span className="dsh-openspec-list">
              {group.tasks.map((task, taskIndex) => (
                <span
                  className={`dsh-openspec-task${task.done ? ' dsh-openspec-task-done' : ''}`}
                  key={`${task.description}-${String(taskIndex)}`}
                >
                  <StateDot
                    state={task.done ? 'done' : 'idle'}
                    appearance="step"
                    size={14}
                    className="dsh-openspec-task-dot"
                  />
                  <span>{InlineText({ text: task.description })}</span>
                </span>
              ))}
            </span>
          </section>
        )
      })}
    </div>
  )
}

export interface CapabilityViewProps {
  readonly capability: CapabilityDetail
  readonly requirementQuery: string
  readonly t: Translate
  readonly labels: MarkdownLabels
  /** A background re-read is in flight; the shown spec stays on screen. */
  readonly refreshing?: boolean
  readonly now?: Date
  readonly section?: 'requirements' | 'history'
  onSection(section: 'requirements' | 'history'): void
  onRequirementQuery(value: string): void
  onOpenArchived(name: string): void
}

/** Capability view: accepted-spec header and Requirements | History tabs. */
export function CapabilityView(props: CapabilityViewProps): ReactNode {
  const { capability, t, labels } = props
  const section = props.section ?? 'requirements'
  const requirements = capability.requirements ?? []
  const history = sortHistory(capability.history ?? [])
  const requirementCount =
    capability.requirementCount > 0 ? capability.requirementCount : requirements.length
  const scenarioCount = requirements.reduce(
    (sum, requirement) => sum + requirement.scenarios.length,
    0,
  )
  const producer = history[0]
  const accepted = isoDate(capability.modified)
  const baseId = `dsh-openspec-capability-${encodeURIComponent(capability.id)}`
  const options: SegmentedControlOption<'requirements' | 'history'>[] = [
    {
      value: 'requirements',
      label: `${t('capability.requirementsTab')} (${String(requirementCount)})`,
    },
    { value: 'history', label: `${t('capability.historyTab')} (${String(history.length)})` },
  ]
  return (
    <div className="dsh-openspec-panel">
      <header className="dsh-openspec-detail-header">
        <div className="dsh-openspec-card-head">
          <h2 className="dsh-openspec-detail-title">{capability.id}</h2>
          {props.refreshing === true ? refreshingSpinner(t) : null}
        </div>
        {summaryText(capability.purpose) === null ? null : (
          <p className="dsh-openspec-purpose">{capability.purpose}</p>
        )}
        <div className="dsh-openspec-meta">
          <Tag tone="quiet">{`${String(requirementCount)} ${t('capability.requirements')}`}</Tag>
          {scenarioCount === 0 ? null : (
            <Tag tone="quiet">{`${String(scenarioCount)} ${t('capability.scenarios')}`}</Tag>
          )}
          {accepted === null ? null : (
            <Tag tone="quiet">{`${t('capability.accepted')} ${accepted}`}</Tag>
          )}
          {producer === undefined ? null : (
            <Tag tone="quiet" className="dsh-openspec-producer">
              {`${t('capability.via')} ${producer.name}`}
            </Tag>
          )}
          {capability.commit === undefined || capability.commit === null
            ? null
            : CommitFactView({ commit: capability.commit })}
        </div>
      </header>
      <SegmentedControl
        id={baseId}
        value={section}
        options={options}
        onChange={props.onSection}
        label={t('capability.sections')}
      />
      <div
        className="dsh-openspec-scroll"
        id={`${baseId}-${section}-panel`}
        role="tabpanel"
        aria-labelledby={`${baseId}-${section}`}
      >
        {section === 'history' ? (
          HistoryList({ history, t, onOpenArchived: props.onOpenArchived })
        ) : requirements.length > 0 ? (
          RequirementList({
            requirements,
            query: props.requirementQuery,
            t,
            onQuery: props.onRequirementQuery,
          })
        ) : (
          <div className="dsh-openspec-body">
            <MarkdownText text={capability.body} labels={labels} />
          </div>
        )}
      </div>
    </div>
  )
}

/** Newest-first archive timeline; each row opens the archived change tab. */
function HistoryList(props: {
  readonly history: readonly HistoryEntry[]
  readonly t: Translate
  onOpenArchived(name: string): void
}): ReactNode {
  const history = props.history ?? []
  if (history.length === 0) {
    return <p className="dsh-openspec-state">{props.t('capability.historyEmpty')}</p>
  }
  return (
    <div className="dsh-openspec-list">
      {history.map((entry) => (
        <button
          key={entry.name}
          type="button"
          className="dsh-openspec-history-row"
          onClick={() => props.onOpenArchived(entry.name)}
        >
          <span className="dsh-openspec-history-date">{isoDate(entry.date) ?? entry.date}</span>
          <span className="dsh-openspec-card-title">{entry.name}</span>
          <span className="dsh-openspec-card-count">
            {`${String(entry.completedTasks)}/${String(entry.totalTasks)}`}
          </span>
          {entry.commit === null ? null : CommitFactView({ commit: entry.commit })}
        </button>
      ))}
    </div>
  )
}

/** Layout only: the host owns colour, type, controls, and focus rings. */
export interface OpenSpecLifeLineProps {
  readonly sessionId: string
  readonly t: Translate
  readonly handoff?: PanelHandoff
}

type LifePhase = 'explore' | 'propose' | 'review' | 'apply' | 'verify' | 'complete' | 'archive'
type LifeMark = 'done' | 'active' | 'warn' | 'bad' | 'future'
const LIFE_PHASES: readonly LifePhase[] = [
  'explore',
  'propose',
  'review',
  'apply',
  'verify',
  'complete',
  'archive',
]

function lifeMarks(state: string): Record<LifePhase, LifeMark> {
  const marks: Record<LifePhase, LifeMark> = {
    explore: 'future',
    propose: 'future',
    review: 'future',
    apply: 'future',
    verify: 'future',
    complete: 'future',
    archive: 'future',
  }
  if (state === 'explore') return { ...marks, explore: 'active' }
  if (state === 'planning') return { ...marks, explore: 'done', propose: 'active' }
  if (state === 'pending') {
    return { ...marks, explore: 'done', propose: 'done', review: 'active' }
  }
  if (state === 'stale') return { ...marks, explore: 'done', propose: 'done', review: 'warn' }
  if (state === 'reviewing') {
    return { ...marks, explore: 'done', propose: 'done', review: 'active' }
  }
  if (state === 'findings') return { ...marks, explore: 'done', propose: 'done', review: 'bad' }
  if (state === 'unavailable' || state === 'draft' || state === 'cancelled') {
    return { ...marks, explore: 'done', propose: 'done', review: 'warn' }
  }
  if (state === 'implementation' || state === 'ready') {
    return {
      ...marks,
      explore: 'done',
      propose: 'done',
      review: 'done',
      apply: 'active',
    }
  }
  if (state === 'verification') {
    return {
      ...marks,
      explore: 'done',
      propose: 'done',
      review: 'done',
      apply: 'done',
      verify: 'active',
    }
  }
  if (state === 'complete') {
    return {
      ...marks,
      explore: 'done',
      propose: 'done',
      review: 'done',
      apply: 'done',
      verify: 'done',
      complete: 'active',
    }
  }
  return {
    explore: 'done',
    propose: 'done',
    review: 'done',
    apply: 'done',
    verify: 'done',
    complete: 'done',
    archive: 'done',
  }
}

function lifeState(session: {
  readonly mode?: 'explore' | 'plan'
  readonly change?: {
    readonly presence: { readonly tasks: boolean }
    readonly completedTasks: number
    readonly totalTasks: number
    readonly review?: {
      readonly canonical: { readonly state: string }
      readonly overlay?: string
    }
  }
  readonly archived: boolean
  readonly integration?: { readonly state: string }
}): string {
  if (session.archived) return 'archived'
  if (session.change === undefined) {
    return session.mode === 'explore' ? 'explore' : 'planning'
  }
  const review = session.change.review
  const canonical = review?.canonical.state ?? 'incomplete'
  const overlay = review?.overlay
  if (canonical === 'pass') {
    const complete =
      session.change.totalTasks > 0 && session.change.completedTasks >= session.change.totalTasks
    if (!complete) {
      return session.change.completedTasks > 0 ? 'implementation' : 'ready'
    }
    return session.integration?.state === 'pass' ? 'complete' : 'verification'
  }
  if (overlay === 'reviewing') return 'reviewing'
  if (overlay === 'unavailable') return 'unavailable'
  if (overlay === 'draft') return 'draft'
  if (overlay === 'cancelled') return 'cancelled'
  if (canonical === 'incomplete') return 'planning'
  if (canonical === 'findings') return 'findings'
  if (canonical === 'stale') return 'stale'
  return 'pending'
}

function lifeStatusKey(state: string): string {
  if (state === 'explore') return 'life.exploreStatus'
  if (state === 'planning') return 'life.proposeStatus'
  if (state === 'pending') return 'life.pendingStatus'
  if (state === 'stale') return 'life.staleStatus'
  if (state === 'reviewing') return 'life.reviewingStatus'
  if (state === 'findings') return 'life.findingsStatus'
  if (state === 'unavailable') return 'life.unavailableStatus'
  if (state === 'draft') return 'life.draftStatus'
  if (state === 'cancelled') return 'life.cancelledStatus'
  if (state === 'ready') return 'life.readyStatus'
  if (state === 'implementation') return 'life.applyingStatus'
  if (state === 'verification') return 'life.verifyingStatus'
  if (state === 'complete') return 'life.completeStatus'
  if (state === 'archived') return 'life.archivedStatus'
  return 'life.proposeStatus'
}

interface LifeWarning {
  readonly statusKey: string
  readonly badgeKey: string
  readonly mark: LifeMark
}

interface MilestoneLifeView {
  readonly marks: Record<LifePhase, LifeMark>
  readonly state: string
  readonly statusKey: string
  readonly badgeKey: string
  readonly warningKeys: readonly string[]
  readonly doneDone: boolean
  readonly showCounts: boolean
  readonly error?: string
  readonly stage?: LifePhase
}

interface MilestoneSessionLike {
  readonly mode?: 'explore' | 'plan'
  readonly archived: boolean
  readonly archivedChange?: string
  readonly change?: {
    readonly completedTasks: number
    readonly totalTasks: number
    readonly review?: {
      readonly canonical: { readonly state: string }
      readonly overlay?: string
    }
    readonly delivery?: DeliveryFact
  }
  readonly integration?: { readonly state: string }
  readonly delivery?: DeliveryFact
}

function reviewTechnicalWarning(
  review: NonNullable<MilestoneSessionLike['change']>['review'],
  includeIncomplete: boolean,
): LifeWarning | undefined {
  const canonical = review?.canonical.state ?? 'incomplete'
  const overlay = review?.overlay
  if (canonical === 'pass') return undefined
  if (overlay === 'reviewing') {
    return { statusKey: 'life.reviewingStatus', badgeKey: 'review.reviewing', mark: 'active' }
  }
  if (overlay === 'unavailable') {
    return {
      statusKey: 'life.unavailableStatus',
      badgeKey: 'review.unavailable',
      mark: 'warn',
    }
  }
  if (overlay === 'draft') {
    return { statusKey: 'life.draftStatus', badgeKey: 'review.unavailable', mark: 'warn' }
  }
  if (overlay === 'cancelled') {
    return { statusKey: 'life.cancelledStatus', badgeKey: 'review.cancelled', mark: 'warn' }
  }
  if (canonical === 'findings') {
    return { statusKey: 'life.findingsStatus', badgeKey: 'review.findingsState', mark: 'bad' }
  }
  if (canonical === 'stale') {
    return { statusKey: 'life.staleStatus', badgeKey: 'review.stale', mark: 'warn' }
  }
  if (canonical === 'pending') {
    return { statusKey: 'life.pendingStatus', badgeKey: 'review.pending', mark: 'warn' }
  }
  if (includeIncomplete) {
    return { statusKey: 'life.pendingStatus', badgeKey: 'review.pending', mark: 'warn' }
  }
  return undefined
}

function integrationTechnicalWarning(
  state: string | undefined,
  postMerge: boolean,
): LifeWarning | undefined {
  if (state === 'pass') return undefined
  if (state === 'findings') {
    return {
      statusKey: postMerge
        ? 'life.integrationFindingsMergedStatus'
        : 'life.integrationFindingsStatus',
      badgeKey: 'review.findingsState',
      mark: 'bad',
    }
  }
  if (state === 'stale') {
    return {
      statusKey: postMerge ? 'life.integrationStaleMergedStatus' : 'life.integrationStaleStatus',
      badgeKey: 'life.badge.integrationStale',
      mark: 'warn',
    }
  }
  return {
    statusKey: postMerge ? 'life.integrationPendingMergedStatus' : 'life.integrationPendingStatus',
    badgeKey: 'life.badge.integrationPending',
    mark: 'warn',
  }
}

/** Milestone-mode life line view; undefined for legacy/absent records. */
function milestoneLifeView(
  session: MilestoneSessionLike,
  delivery: DeliveryFact,
): MilestoneLifeView | undefined {
  if (delivery.mode === 'legacy') return undefined
  const marks: Record<LifePhase, LifeMark> = {
    explore: 'future',
    propose: 'future',
    review: 'future',
    apply: 'future',
    verify: 'future',
    complete: 'future',
    archive: 'future',
  }
  const change = session.change
  const archived = session.archived || session.archivedChange !== undefined
  const started = change !== undefined || archived || session.mode === 'plan'
  const includeIncomplete = change !== undefined
  if (delivery.mode === 'invalid') {
    if (!started) {
      return {
        marks: { ...marks, explore: 'active' },
        state: 'stale',
        statusKey: 'life.recordInvalidStatus',
        badgeKey: 'life.badge.invalidRecord',
        warningKeys: ['life.recordInvalidHint'],
        doneDone: false,
        showCounts: false,
        error: delivery.error,
      }
    }
    const reviewWarning = reviewTechnicalWarning(change?.review, includeIncomplete)
    const integrationWarning =
      session.integration === undefined
        ? undefined
        : // Archived records no longer await a pre-merge action either.
          integrationTechnicalWarning(session.integration.state, archived)
    const warningKeys = [
      ...(reviewWarning === undefined ? [] : [reviewWarning.statusKey]),
      ...(integrationWarning === undefined ? [] : [integrationWarning.statusKey]),
      ...(archived ? ['life.recordArchivedHint'] : []),
      'life.recordInvalidHint',
    ]
    const invalidMark =
      reviewWarning?.mark === 'bad' || integrationWarning?.mark === 'bad' ? 'bad' : 'warn'
    return {
      marks: { ...marks, explore: 'done', propose: invalidMark },
      state: 'stale',
      statusKey: 'life.recordInvalidStatus',
      badgeKey: 'life.badge.invalidRecord',
      warningKeys,
      doneDone: false,
      showCounts: change !== undefined && change.totalTasks > 0,
      error: delivery.error,
      stage: 'propose',
    }
  }

  const record = delivery.record
  const total = change?.totalTasks ?? 0
  const done = change?.completedTasks ?? 0
  const allTasks = total > 0 && done >= total
  const planState = record.planPr?.state
  const implementationState = record.implementationPr?.state
  const exploreDone = started
  const proposeDone = planState === 'open' || planState === 'merged'
  const reviewDone = planState === 'merged'
  const applyDone = implementationState === 'open' || implementationState === 'merged'
  const verifyDone = implementationState === 'merged'
  const completeDone = verifyDone && allTasks
  const archiveDone = completeDone && archived && record.sync === true
  const doneDone = archiveDone && record.release?.state === 'released'
  const completed: Record<LifePhase, boolean> = {
    explore: exploreDone,
    propose: proposeDone,
    review: reviewDone,
    apply: applyDone,
    verify: verifyDone,
    complete: completeDone,
    archive: archiveDone,
  }
  for (const phase of LIFE_PHASES) {
    if (completed[phase]) marks[phase] = 'done'
  }
  const stage = LIFE_PHASES.find((phase) => !completed[phase])
  const reviewWarning = reviewTechnicalWarning(change?.review, includeIncomplete)
  const integrationWarning =
    applyDone && (session.integration !== undefined || !archived)
      ? integrationTechnicalWarning(
          session.integration?.state ?? 'incomplete',
          implementationState === 'merged',
        )
      : undefined
  const technicalKeys = [
    ...(reviewWarning === undefined ? [] : [reviewWarning.statusKey]),
    ...(integrationWarning === undefined ? [] : [integrationWarning.statusKey]),
  ]
  const showCounts =
    change !== undefined && total > 0 && (stage === 'apply' || stage === 'complete')

  if (stage === undefined) {
    return {
      marks,
      state: doneDone ? 'done' : 'stale',
      statusKey: doneDone ? 'life.doneDoneStatus' : 'life.releasePendingStatus',
      badgeKey: doneDone ? 'life.doneDone' : 'life.releasePending',
      warningKeys: technicalKeys,
      doneDone,
      showCounts: false,
    }
  }

  let state: string = stage
  let statusKey: string
  let badgeKey: string
  let warningKeys: string[] = []
  let activeMark: LifeMark = 'active'

  if (stage === 'propose') {
    state =
      reviewWarning === undefined
        ? 'planning'
        : reviewWarning.badgeKey === 'review.pending'
          ? 'pending'
          : reviewWarning.badgeKey === 'review.findingsState'
            ? 'findings'
            : reviewWarning.mark === 'active'
              ? 'reviewing'
              : 'stale'
    statusKey =
      reviewWarning?.statusKey ??
      (planState === undefined && change !== undefined && change.review?.canonical.state === 'pass'
        ? 'life.proposeReadyStatus'
        : 'life.proposeStatus')
    if (change === undefined && session.mode === 'plan') statusKey = 'life.proposeStatus'
    badgeKey = reviewWarning?.badgeKey ?? 'life.badge.proposing'
    activeMark = reviewWarning?.mark ?? 'active'
  } else if (stage === 'review') {
    state =
      reviewWarning === undefined
        ? 'ready'
        : reviewWarning.mark === 'bad'
          ? 'findings'
          : reviewWarning.mark === 'active'
            ? 'reviewing'
            : 'stale'
    statusKey = reviewWarning?.statusKey ?? 'life.reviewStatus'
    badgeKey = reviewWarning?.badgeKey ?? 'life.badge.awaitingPlanMerge'
    activeMark = reviewWarning?.mark ?? 'active'
  } else if (stage === 'apply') {
    if (delivery.planMerge !== 'current') {
      state = 'stale'
      statusKey =
        delivery.planMerge === 'mismatch'
          ? 'life.applyPlanChangedStatus'
          : 'life.applyPlanUnverifiedStatus'
      badgeKey =
        delivery.planMerge === 'mismatch' ? 'life.badge.planChanged' : 'life.badge.planUnverified'
      warningKeys = reviewWarning === undefined ? [] : [reviewWarning.statusKey]
      activeMark = reviewWarning?.mark === 'bad' ? 'bad' : 'warn'
    } else if (reviewWarning !== undefined) {
      state =
        reviewWarning.mark === 'bad'
          ? 'findings'
          : reviewWarning.mark === 'active'
            ? 'reviewing'
            : 'stale'
      statusKey = 'life.applyReviewNeededStatus'
      badgeKey = reviewWarning.badgeKey
      warningKeys = [reviewWarning.statusKey]
      activeMark = reviewWarning.mark === 'bad' ? 'bad' : 'warn'
    } else {
      state = done > 0 ? 'implementation' : 'ready'
      statusKey = done > 0 ? 'life.applyingStatus' : 'life.readyStatus'
      badgeKey = done > 0 ? 'life.badge.applying' : 'life.badge.ready'
    }
  } else if (stage === 'verify') {
    state =
      integrationWarning === undefined
        ? 'verification'
        : integrationWarning.mark === 'bad'
          ? 'findings'
          : 'stale'
    statusKey = 'life.verifyStatus'
    badgeKey = integrationWarning?.badgeKey ?? 'life.badge.awaitingImplementationMerge'
    warningKeys = technicalKeys
    activeMark = integrationWarning?.mark ?? 'active'
  } else if (stage === 'complete') {
    state = 'implementation'
    statusKey = 'life.completeTasksStatus'
    badgeKey = 'life.badge.tasksRemaining'
    warningKeys = technicalKeys
  } else {
    if (archived && record.sync !== true) {
      state = 'stale'
      statusKey = 'life.syncPendingStatus'
      badgeKey = 'life.badge.syncPending'
      activeMark = 'warn'
    } else {
      state = 'verification'
      statusKey = 'life.archivePendingStatus'
      badgeKey = 'life.badge.archivePending'
    }
    warningKeys = technicalKeys
  }
  marks[stage] = activeMark
  return {
    marks,
    state,
    statusKey,
    badgeKey,
    warningKeys,
    doneDone,
    showCounts,
    stage,
  }
}

function lifeAdmissionSignature(snapshot: Awaited<ReturnType<typeof requestLifeLine>>): string {
  const session = snapshot.session
  const review = session.change?.review
  return [
    review?.canonical.state ?? '',
    review?.overlay ?? '',
    review?.effective ?? '',
    session.integration?.state ?? '',
    String(session.change?.completedTasks ?? ''),
    String(session.change?.totalTasks ?? ''),
    session.archived ? '1' : '0',
    session.archivedChange ?? '',
    JSON.stringify(session.delivery ?? session.change?.delivery ?? null),
  ].join('|')
}

/** Session-scoped OpenSpec life line contributed to the chat composer dock. */
export function OpenSpecLifeLine(props: OpenSpecLifeLineProps): ReactNode {
  const { sessionId, t, handoff } = props
  useSessionHold(sessionId)
  const sessionRef = useRef(sessionId)
  sessionRef.current = sessionId
  const [snapshotState, setSnapshotState] = useState<
    | { readonly sessionId: string; readonly value: Awaited<ReturnType<typeof requestLifeLine>> }
    | undefined
  >(undefined)
  const [error, setError] = useState(false)
  const lastAdmission = useRef<string | undefined>(undefined)
  const loadSequence = useRef(0)
  const lifecycle = useRef(0)
  const publish = (
    originSession: string,
    next: Awaited<ReturnType<typeof requestLifeLine>>,
  ): void => {
    if (sessionRef.current !== originSession) return
    const signature = lifeAdmissionSignature(next)
    const previous = lastAdmission.current
    lastAdmission.current = signature
    if (previous !== undefined && previous !== signature) {
      notifyAdmissionChanged(originSession, next.workspace)
    }
    setSnapshotState({ sessionId: originSession, value: next })
    setError(false)
  }
  useEffect(() => {
    let disposed = false
    const generation = ++lifecycle.current
    lastAdmission.current = undefined
    loadSequence.current += 1
    setSnapshotState(undefined)
    setError(false)
    const load = async (): Promise<void> => {
      const seq = ++loadSequence.current
      try {
        const next = await requestLifeLine(sessionId, true)
        if (disposed || lifecycle.current !== generation || seq !== loadSequence.current) return
        publish(sessionId, next)
      } catch {
        if (!disposed && lifecycle.current === generation && seq === loadSequence.current) {
          setError(true)
        }
      }
    }
    void load()
    const timer = setInterval(() => {
      void load()
    }, 2500)
    return () => {
      disposed = true
      lifecycle.current += 1
      loadSequence.current += 1
      clearInterval(timer)
    }
  }, [sessionId])
  const snapshot = snapshotState?.sessionId === sessionId ? snapshotState.value : undefined
  if (snapshot === undefined) return null
  const session = snapshot.session
  if (!session.specFlow) return null
  const delivery = session.delivery ?? session.change?.delivery
  const milestone = delivery === undefined ? undefined : milestoneLifeView(session, delivery)
  const state = milestone?.state ?? lifeState(session)
  const marks = milestone?.marks ?? lifeMarks(state)
  const change = session.change
  const name = change?.name ?? session.archivedChange ?? session.binding?.change
  const status = milestone?.statusKey ?? lifeStatusKey(state)
  const startReview = (originSession: string, originName: string): void => {
    const prompt = reviewPrompt(originName)
    if (handoff?.startReview !== undefined) handoff.startReview(originSession, prompt)
    else handoff?.draft(originSession, prompt)
  }
  const act = (action: ReviewAction): void => {
    if (name === undefined) return
    const originSession = sessionId
    const originName = name
    const originGeneration = lifecycle.current
    const current = (): boolean =>
      sessionRef.current === originSession && lifecycle.current === originGeneration
    void requestReviewAction(sessionId, name, action).then(
      () => {
        if (!current()) return
        if (action === 'retry-review') startReview(originSession, originName)
        const seq = ++loadSequence.current
        requestLifeLine(sessionId, true).then(
          (next) => {
            if (!current() || seq !== loadSequence.current) return
            publish(originSession, next)
          },
          () => {},
        )
      },
      () => {
        if (current()) setError(true)
      },
    )
  }
  const open = (artifact?: ArtifactKind): void => {
    if (name === undefined) return
    handoff?.open(
      session.archived || session.archivedChange !== undefined
        ? archivedChangeAddress(name, artifact)
        : changeAddress(name, artifact),
    )
  }
  const repair = (): void => {
    if (name === undefined) return
    handoff?.draft(sessionId, repairDraft('repair-findings', name))
  }
  const legacyBadgeKey =
    state === 'reviewing'
      ? 'review.reviewing'
      : state === 'findings'
        ? 'review.findingsState'
        : state === 'stale'
          ? 'review.stale'
          : state === 'unavailable' || state === 'draft'
            ? 'review.unavailable'
            : state === 'cancelled'
              ? 'review.cancelled'
              : state === 'ready' || state === 'implementation' || state === 'verification'
                ? 'review.pass'
                : state === 'complete'
                  ? 'life.phase.complete'
                  : state === 'archived'
                    ? 'life.phase.archive'
                    : state === 'pending'
                      ? 'review.pending'
                      : ''
  const badgeKey = milestone?.badgeKey ?? legacyBadgeKey
  const archivedSession = session.archived || session.archivedChange !== undefined
  const canonical = change?.review?.canonical.state ?? 'incomplete'
  const overlay = change?.review?.overlay
  const reviewActionState = canonical === 'pass' ? 'pass' : (overlay ?? canonical)
  const canOpenPlan =
    milestone === undefined
      ? state === 'ready' ||
        state === 'implementation' ||
        state === 'verification' ||
        state === 'complete' ||
        state === 'archived'
      : archivedSession || (change !== undefined && canonical === 'pass')
  const canOpenTasks =
    milestone === undefined
      ? state === 'implementation' || state === 'verification'
      : change !== undefined &&
        (milestone.stage === 'apply' ||
          milestone.stage === 'verify' ||
          milestone.stage === 'complete' ||
          milestone.stage === 'archive')
  const actionButton = (
    label: string,
    handler: () => void,
    variant: 'primary' | 'ghost' = 'ghost',
  ): ReactNode => (
    <button
      type="button"
      className={`dsh-openspec-lifeline-action dsh-openspec-lifeline-${variant}`}
      onClick={handler}
    >
      {label}
    </button>
  )
  return (
    <div className={`dsh-openspec-lifeline dsh-openspec-lifeline-${state}`}>
      <style>{PANEL_CSS}</style>
      <div className="dsh-openspec-lifeline-head">
        <span className="dsh-openspec-lifeline-brand">◇ OpenSpec</span>
        <span className="dsh-openspec-lifeline-context">
          {name ?? t(`life.phase.${session.mode === 'explore' ? 'explore' : 'propose'}`)}
        </span>
        {badgeKey === '' ? null : (
          <span className="dsh-openspec-lifeline-badge">{t(badgeKey)}</span>
        )}
      </div>
      <div className="dsh-openspec-lifeline-steps">
        {LIFE_PHASES.map((phase) => (
          <span
            key={phase}
            className={`dsh-openspec-lifeline-step dsh-openspec-life-${marks[phase]}`}
            data-state={marks[phase]}
          >
            <span className="dsh-openspec-lifeline-mark" aria-hidden="true">
              {marks[phase] === 'done'
                ? '✓'
                : marks[phase] === 'active'
                  ? '●'
                  : marks[phase] === 'warn' || marks[phase] === 'bad'
                    ? '!'
                    : ''}
            </span>
            {t(`life.phase.${phase}`)}
          </span>
        ))}
      </div>
      <div className="dsh-openspec-lifeline-status">
        <p>
          {t(status)}
          {(milestone === undefined ? state === 'implementation' : milestone.showCounts) &&
          change !== undefined
            ? ` ${String(change.completedTasks)} / ${String(change.totalTasks)}`
            : ''}
          {milestone?.error === undefined ? '' : ` ${milestone.error}`}
          {milestone === undefined || milestone.warningKeys.length === 0
            ? ''
            : ` · ${milestone.warningKeys.map((key) => t(key)).join(' · ')}`}
          {error ? ' · connection unavailable' : ''}
        </p>
        <div className="dsh-openspec-lifeline-actions">
          {milestone === undefined
            ? [
                state === 'reviewing'
                  ? actionButton(t('review.cancel'), () => act('cancel-review'))
                  : null,
                state === 'findings'
                  ? [
                      actionButton(t('life.viewFindings'), () => open()),
                      actionButton(t('review.repair'), repair, 'primary'),
                    ]
                  : null,
                state === 'unavailable' || state === 'draft'
                  ? actionButton(t('review.draft'), () => act('discuss-draft'), 'primary')
                  : null,
                state === 'pending' ||
                state === 'stale' ||
                state === 'unavailable' ||
                state === 'draft' ||
                state === 'cancelled'
                  ? actionButton(
                      state === 'cancelled' ? t('life.restart') : t('review.retry'),
                      () => act('retry-review'),
                    )
                  : null,
                state === 'ready' ||
                state === 'implementation' ||
                state === 'verification' ||
                state === 'complete' ||
                state === 'archived'
                  ? actionButton(t('life.openPlan'), () => open())
                  : null,
                state === 'implementation' || state === 'verification'
                  ? actionButton(t('life.openTasks'), () => open('tasks'))
                  : null,
              ]
            : [
                !archivedSession && reviewActionState === 'reviewing'
                  ? actionButton(t('review.cancel'), () => act('cancel-review'))
                  : null,
                !archivedSession && reviewActionState === 'findings'
                  ? [
                      actionButton(t('life.viewFindings'), () => open()),
                      actionButton(t('review.repair'), repair, 'primary'),
                    ]
                  : null,
                !archivedSession &&
                (reviewActionState === 'unavailable' || reviewActionState === 'draft')
                  ? actionButton(t('review.draft'), () => act('discuss-draft'), 'primary')
                  : null,
                !archivedSession &&
                (reviewActionState === 'pending' ||
                  reviewActionState === 'stale' ||
                  reviewActionState === 'unavailable' ||
                  reviewActionState === 'draft' ||
                  reviewActionState === 'cancelled')
                  ? actionButton(
                      reviewActionState === 'cancelled' ? t('life.restart') : t('review.retry'),
                      () => act('retry-review'),
                    )
                  : null,
                canOpenPlan ? actionButton(t('life.openPlan'), () => open()) : null,
                canOpenTasks ? actionButton(t('life.openTasks'), () => open('tasks')) : null,
              ]}
        </div>
      </div>
    </div>
  )
}

export const PANEL_CSS = `
.dsh-openspec-panel {
  display: flex;
  flex-direction: column;
  gap: 12px;
  box-sizing: border-box;
  min-width: 0;
  min-height: 0;
  height: 100%;
  padding: 12px;
  overflow: hidden;
  color: var(--dsw-alias-label-primary);
}
.dsh-openspec-root-header {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}
.dsh-openspec-detail-title {
  margin: 0;
  font: var(--dsw-font-m-18);
  overflow-wrap: anywhere;
}
.dsh-openspec-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
}
.dsh-openspec-segments {
  min-width: 0;
}
.dsh-openspec-missing-artifacts {
  margin: 0;
  font: var(--dsw-font-xxs-12);
  color: var(--dsw-alias-label-tertiary);
}
.dsh-openspec-scroll {
  display: flex;
  flex-direction: column;
  gap: 16px;
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow-x: hidden;
  overflow-y: auto;
}
.dsh-openspec-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}
.dsh-openspec-group-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font: var(--dsw-font-xxxs-strong-11);
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--dsw-alias-label-tertiary);
}
.dsh-openspec-refreshing {
  display: inline-flex;
  align-items: center;
  color: var(--dsw-alias-label-tertiary);
}
.dsh-openspec-spinner {
  display: inline-flex;
  flex: none;
  align-items: center;
  animation: dsh-openspec-spin 900ms linear infinite;
}
@keyframes dsh-openspec-spin {
  to {
    transform: rotate(360deg);
  }
}
.dsh-openspec-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}
.dsh-openspec-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  padding: 12px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-1);
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: background-color 120ms ease, border-color 120ms ease;
}
.dsh-openspec-card:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}
.dsh-openspec-card-archived {
  opacity: 0.8;
}
.dsh-openspec-card-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}
.dsh-openspec-card-title {
  font: var(--dsw-font-s-strong-14);
  overflow-wrap: anywhere;
}
.dsh-openspec-card-count {
  margin-left: auto;
  font: var(--dsw-font-xxs-12);
  color: var(--dsw-alias-label-tertiary);
  white-space: nowrap;
}
.dsh-openspec-card-tail {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
  margin-left: auto;
}
.dsh-openspec-card-tail .dsh-openspec-card-count {
  margin-left: 0;
}
.dsh-openspec-purpose {
  margin: 0;
  font: var(--dsw-font-xs-13);
  color: var(--dsw-alias-label-secondary);
  overflow-wrap: anywhere;
}
/* Cards clamp to three lines; detail headers keep the full purpose. */
.dsh-openspec-purpose-clamp {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
  overflow: hidden;
}
.dsh-openspec-purpose-one {
  -webkit-line-clamp: 1;
}
.dsh-openspec-purpose-two {
  -webkit-line-clamp: 2;
}
.dsh-openspec-producer {
  max-width: 100%;
  min-width: 0;
  white-space: normal;
  overflow-wrap: anywhere;
}
.dsh-openspec-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
  font: var(--dsw-font-xxs-12);
  color: var(--dsw-alias-label-tertiary);
}
.dsh-openspec-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  min-width: 0;
}
.dsh-openspec-card-labels {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
  font: var(--dsw-font-xxs-12);
  color: var(--dsw-alias-label-tertiary);
}
.dsh-openspec-artifact-link {
  display: inline-flex;
  align-items: center;
  cursor: pointer;
}
.dsh-openspec-artifact-tag {
  gap: 4px;
}
.dsh-openspec-artifact-link:hover {
  filter: brightness(1.2);
}
.dsh-openspec-artifact-count {
  font: var(--dsw-font-xxs-12);
  color: var(--dsw-alias-label-tertiary);
  white-space: nowrap;
}
.dsh-openspec-progress {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
/* Two bars side by side; each label stays under its own track and wraps alone. */
.dsh-openspec-card-progress {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 12px;
  min-width: 0;
}
.dsh-openspec-card-progress .dsh-openspec-progress {
  flex: 1 1 120px;
}
.dsh-openspec-progress-row .dsh-openspec-progress {
  flex: 1 1 120px;
}
.dsh-openspec-progress-track {
  display: block;
  height: 4px;
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-module-platform);
  overflow: hidden;
}
.dsh-openspec-progress-fill {
  display: block;
  height: 100%;
  background: var(--dsw-alias-state-business-primary);
}
.dsh-openspec-progress-label {
  font: var(--dsw-font-xxs-12);
  color: var(--dsw-alias-label-tertiary);
}
.dsh-openspec-progress-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
}
.dsh-openspec-change-row {
  display: grid;
  grid-template-columns: 72px minmax(0, 1fr);
  position: relative;
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-1);
  color: inherit;
  cursor: pointer;
  overflow: hidden;
  transition: background-color 120ms ease, border-color 120ms ease;
}
.dsh-openspec-change-row:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}
/* The numeric margin: one completion percentage per row, aligned down the list. */
.dsh-openspec-change-gutter {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  min-width: 0;
  padding: 12px 8px;
  text-align: center;
}
.dsh-openspec-change-percent {
  display: inline-flex;
  align-items: center;
  font: var(--dsw-font-m-18);
  font-variant-numeric: tabular-nums;
  line-height: 1;
  color: var(--dsw-alias-state-business-primary);
  white-space: nowrap;
}
.dsh-openspec-change-percent[data-state='empty'] {
  color: var(--dsw-alias-label-tertiary);
}
.dsh-openspec-change-percent[data-state='complete'] {
  color: var(--dsw-alias-state-success-primary);
}
.dsh-openspec-visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  border: 0;
  overflow: hidden;
  clip: rect(0 0 0 0);
  clip-path: inset(50%);
  white-space: nowrap;
}
.dsh-openspec-change-body {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  padding: 12px;
  border-left: 1px solid var(--dsw-alias-border-l1);
}
.dsh-openspec-change-facts {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 2px 12px;
  min-width: 0;
  font: var(--dsw-font-xxs-12);
  font-variant-numeric: tabular-nums;
  color: var(--dsw-alias-label-tertiary);
}
/* The planning repair is one text action beside its note. */
.dsh-openspec-change-repair-action {
  padding: 0 5px;
  border: 0;
  border-radius: var(--dsw-radius-sm);
  background: none;
  color: var(--dsw-alias-state-warn-label);
  font: inherit;
  cursor: pointer;
}
.dsh-openspec-change-repair-action:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}
/* Artifact entries and actions share one navigation row. */
.dsh-openspec-change-nav {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 2px;
  min-width: 0;
}
.dsh-openspec-change-nav-item {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 0 5px;
  border: 0;
  border-radius: var(--dsw-radius-sm);
  background: none;
  color: var(--dsw-alias-label-tertiary);
  font: var(--dsw-font-xxs-12);
  white-space: nowrap;
  cursor: pointer;
}
.dsh-openspec-change-nav-item:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}
.dsh-openspec-change-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-left: auto;
  min-width: 0;
}
.dsh-openspec-change-body .dsh-openspec-action-refusal {
  flex: none;
}
.dsh-openspec-action-refusal {
  flex: 1 1 160px;
  min-width: 0;
  margin: 0;
  font: var(--dsw-font-xxs-12);
  color: var(--dsw-alias-state-error-primary);
  overflow-wrap: anywhere;
}
.dsh-openspec-commit {
  display: inline-flex;
  align-items: center;
  /* The date is a peer fact: two 8px tag paddings plus the tag row's 10px gap. */
  gap: 26px;
  min-width: 0;
  font: var(--dsw-font-xxs-12);
}
.dsh-openspec-commit-ref {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}
.dsh-openspec-commit-ref > span,
.dsh-openspec-commit-ref > a {
  overflow-wrap: anywhere;
}
.dsh-openspec-commit-link {
  color: inherit;
  text-decoration: none;
}
.dsh-openspec-commit-link:hover {
  text-decoration: underline;
}
.dsh-openspec-state {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  padding: 12px;
  color: var(--dsw-alias-label-tertiary);
  font: var(--dsw-font-xs-13);
}
.dsh-openspec-error {
  display: flex;
  align-items: flex-start;
  flex-wrap: wrap;
  gap: 8px;
  padding: 12px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-state-error-primary);
}
.dsh-openspec-error p {
  flex: 1 1 160px;
  margin: 0;
  color: var(--dsw-alias-label-primary);
  font: var(--dsw-font-xs-13);
}
.dsh-openspec-diagnostics {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}
.dsh-openspec-diagnostics-line {
  margin: 0;
  color: var(--dsw-alias-label-tertiary);
  font: var(--dsw-font-xxs-12);
  overflow-wrap: anywhere;
}
.dsh-openspec-empty-title {
  margin: 0;
  font: var(--dsw-font-s-strong-14);
}
.dsh-openspec-action-card {
  display: flex;
  flex-direction: column;
  flex: 1 1 160px;
  gap: 4px;
  box-sizing: border-box;
  min-width: 0;
  padding: 12px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-1);
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: background-color 120ms ease, border-color 120ms ease;
}
.dsh-openspec-action-card:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}
.dsh-openspec-action-head {
  display: flex;
  align-items: center;
  gap: 6px;
}
.dsh-openspec-action-title {
  font: var(--dsw-font-s-strong-14);
}
.dsh-openspec-action-body {
  font: var(--dsw-font-xs-13);
  color: var(--dsw-alias-label-secondary);
}
.dsh-openspec-filter {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.dsh-openspec-filter-row {
  display: flex;
  align-items: flex-end;
  gap: 8px;
  min-width: 0;
}
.dsh-openspec-filter-row .dsh-openspec-filter {
  flex: 1;
}
.dsh-openspec-filter-label {
  font: var(--dsw-font-xxs-12);
  color: var(--dsw-alias-label-tertiary);
}
.dsh-openspec-detail-header {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}
.dsh-openspec-body {
  box-sizing: border-box;
  min-width: 0;
  padding: 12px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-1);
  overflow-x: auto;
}
.dsh-openspec-deltas {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}
.dsh-openspec-delta-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
}
.dsh-openspec-rename {
  margin: 0;
  font: var(--dsw-font-xs-13);
  color: var(--dsw-alias-label-secondary);
  overflow-wrap: anywhere;
}
.dsh-openspec-requirement {
  display: flex;
  flex-direction: column;
  gap: 8px;
  box-sizing: border-box;
  min-width: 0;
  padding: 12px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-1);
}
.dsh-openspec-requirement-title {
  margin: 0;
  font: var(--dsw-font-s-strong-14);
  overflow-wrap: anywhere;
}
.dsh-openspec-requirement-text {
  margin: 0;
  font: var(--dsw-font-xs-13);
  color: var(--dsw-alias-label-secondary);
  overflow-wrap: anywhere;
}
.dsh-openspec-keyword {
  color: var(--dsw-alias-state-business-primary);
}
.dsh-openspec-code {
  font: var(--dsw-font-markdown-code);
  padding: 0 4px;
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-module-platform);
}
.dsh-openspec-scenario {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 4px 0 4px 8px;
  border-left: 2px solid var(--dsw-alias-state-business-primary);
}
.dsh-openspec-scenario-name {
  font: var(--dsw-font-xxs-12);
  color: var(--dsw-alias-label-secondary);
}
.dsh-openspec-step {
  display: flex;
  align-items: baseline;
  gap: 6px;
  font: var(--dsw-font-xs-13);
  color: var(--dsw-alias-label-secondary);
  overflow-wrap: anywhere;
}
.dsh-openspec-step-tag {
  flex: none;
  font: var(--dsw-font-xxxs-strong-11);
  letter-spacing: 0.04em;
  color: var(--dsw-alias-label-tertiary);
}
.dsh-openspec-task-group {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}
.dsh-openspec-task-group-head {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 6px;
}
.dsh-openspec-task {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  font: var(--dsw-font-xs-13);
  overflow-wrap: anywhere;
}
.dsh-openspec-task-dot {
  margin-top: 2px;
}
.dsh-openspec-task-done {
  color: var(--dsw-alias-label-tertiary);
}
.dsh-openspec-history-row {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 8px;
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  padding: 8px 12px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-1);
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: background-color 120ms ease;
}
.dsh-openspec-history-row:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}
.dsh-openspec-history-date {
  flex: none;
  min-width: 84px;
  font: var(--dsw-font-xxs-12);
  color: var(--dsw-alias-label-tertiary);
}
.dsh-openspec-reviewers-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: 12px;
}
.dsh-openspec-reviewers-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
  font: var(--dsw-font-xs-13);
}
.dsh-openspec-reviewers-field > span {
  color: var(--dsw-alias-label-primary);
  font: var(--dsw-font-xxs-strong-12);
}
.dsh-openspec-reviewers-field select {
  box-sizing: border-box;
  width: 100%;
  min-height: 32px;
  padding: 5px 8px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font: inherit;
}
.dsh-openspec-reviewers-field select:disabled {
  opacity: .6;
}
.dsh-openspec-reviewers-field small {
  color: var(--dsw-alias-label-tertiary);
  font: var(--dsw-font-xxs-12);
}
.dsh-openspec-reviewers-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
.dsh-openspec-reviewers-facts {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 0;
  padding-left: 18px;
  color: var(--dsw-alias-label-secondary);
  font: var(--dsw-font-xs-13);
}
.dsh-openspec-reviewers-unavailable {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  flex-wrap: wrap;
}
.dsh-openspec-rulebook {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
}
.dsh-openspec-rulebook-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px;
}
.dsh-openspec-rulebook-header h3 {
  margin: 0 0 4px;
  font: var(--dsw-font-s-strong-14);
}
.dsh-openspec-rulebook-header p {
  margin: 0;
  color: var(--dsw-alias-label-tertiary);
  font: var(--dsw-font-xs-13);
}
.dsh-openspec-rule-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  box-sizing: border-box;
  min-width: 0;
  padding: 14px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-1);
}
.dsh-openspec-rule-card h4 {
  margin: 0;
  font: var(--dsw-font-s-strong-14);
}
.dsh-openspec-rule-card h5 {
  margin: 4px 0 0;
  color: var(--dsw-alias-label-secondary);
  font: var(--dsw-font-xxs-strong-12);
}
.dsh-openspec-rule-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
}
.dsh-openspec-rule-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 999px;
  color: var(--dsw-alias-label-secondary);
  font: var(--dsw-font-xxxs-strong-11);
}
.dsh-openspec-rule-badge[data-custom='true'] {
  border-color: var(--dsw-alias-state-business-primary);
  color: var(--dsw-alias-state-business-primary);
}
.dsh-openspec-rule-facts {
  display: grid;
  grid-template-columns: minmax(120px, max-content) minmax(0, 1fr);
  gap: 4px 12px;
  margin: 0;
  font: var(--dsw-font-xs-13);
}
.dsh-openspec-rule-facts dt {
  color: var(--dsw-alias-label-tertiary);
}
.dsh-openspec-rule-facts dd {
  min-width: 0;
  margin: 0;
  overflow-wrap: anywhere;
}
.dsh-openspec-rule-code {
  box-sizing: border-box;
  max-height: 420px;
  margin: 0;
  padding: 12px;
  overflow: auto;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-module-platform);
  color: var(--dsw-alias-label-primary);
  font: var(--dsw-font-markdown-code);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.dsh-openspec-rule-text {
  margin: 0;
  color: var(--dsw-alias-label-secondary);
  font: var(--dsw-font-xs-13);
}
.dsh-openspec-rule-notes {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 0;
  padding-left: 18px;
  color: var(--dsw-alias-label-secondary);
  font: var(--dsw-font-xs-13);
}
@media (max-width: 600px) {
  .dsh-openspec-rule-facts {
    grid-template-columns: minmax(0, 1fr);
  }
}
@media (prefers-reduced-motion: reduce) {
  .dsh-openspec-card,
  .dsh-openspec-change-row,
  .dsh-openspec-action-card,
  .dsh-openspec-history-row {
    transition: none;
  }
  .dsh-openspec-spinner {
    animation: none;
  }
}
.dsh-openspec-gate {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-1);
}
.dsh-openspec-gate-head,
.dsh-openspec-lifeline-head,
.dsh-openspec-lifeline-status {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  min-width: 0;
}
.dsh-openspec-gate-head h3 {
  margin: 0;
  font: var(--dsw-font-m-14);
}
.dsh-openspec-gate-steps {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 0;
  padding-left: 18px;
  color: var(--dsw-alias-label-secondary);
}
.dsh-openspec-gate-copy {
  margin: 0;
  color: var(--dsw-alias-label-secondary);
}
.dsh-openspec-gate-findings p {
  margin: 4px 0 0;
}
.dsh-openspec-gate-actions,
.dsh-openspec-lifeline-actions {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  align-items: center;
}
.dsh-openspec-locked {
  padding: 16px 12px;
  border: 1px dashed var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-md);
}
.dsh-openspec-lifeline {
  position: relative;
  isolation: isolate;
  display: flex;
  flex-direction: column;
  gap: 6px;
  box-sizing: border-box;
  width: calc(100% - 2 * var(--dsh-composer-side-clearance) - 4 * var(--dsh-composer-dock-inset));
  max-width: calc(var(--dsh-composer-card-max-width) - 4 * var(--dsh-composer-dock-inset));
  margin: 0 auto;
  padding: 8px 12px;
  border: 0;
  --dsw-elevation-stroke-color: var(--dsw-alias-border-l1);
  border-radius: var(--dsw-radius-md);
  box-shadow: var(--dsw-elevation-panel);
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  line-height: 20px;
}
.dsh-openspec-lifeline::before {
  position: absolute;
  z-index: -1;
  inset: 0;
  border-radius: inherit;
  background: var(--dsw-specific-menu);
  backdrop-filter: var(--dsw-menu-backdrop-filter);
  content: '';
  pointer-events: none;
}
.dsh-openspec-lifeline-brand {
  font-weight: 500;
}
.dsh-openspec-lifeline-context {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--dsw-alias-label-secondary);
}
.dsh-openspec-lifeline-badge {
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--dsw-alias-bg-module-platform);
  color: var(--dsw-alias-label-secondary);
}
.dsh-openspec-lifeline-ready .dsh-openspec-lifeline-badge,
.dsh-openspec-lifeline-implementation .dsh-openspec-lifeline-badge,
.dsh-openspec-lifeline-verification .dsh-openspec-lifeline-badge,
.dsh-openspec-lifeline-done .dsh-openspec-lifeline-badge {
  color: var(--dsw-alias-state-success-primary);
}
.dsh-openspec-lifeline-findings .dsh-openspec-lifeline-badge {
  color: var(--dsw-alias-state-error-primary);
}
.dsh-openspec-lifeline-pending .dsh-openspec-lifeline-badge,
.dsh-openspec-lifeline-stale .dsh-openspec-lifeline-badge,
.dsh-openspec-lifeline-unavailable .dsh-openspec-lifeline-badge,
.dsh-openspec-lifeline-draft .dsh-openspec-lifeline-badge,
.dsh-openspec-lifeline-cancelled .dsh-openspec-lifeline-badge {
  color: var(--dsw-alias-state-warn-primary);
}
.dsh-openspec-lifeline-reviewing .dsh-openspec-lifeline-badge {
  color: var(--dsw-alias-state-business-primary);
}
.dsh-openspec-lifeline-steps {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 10px;
  align-items: center;
}
.dsh-openspec-lifeline-step {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--dsw-alias-label-tertiary);
}
.dsh-openspec-life-done {
  color: var(--dsw-alias-state-success-primary);
}
.dsh-openspec-life-active {
  color: var(--dsw-alias-label-primary);
  font-weight: 600;
}
.dsh-openspec-life-warn {
  color: var(--dsw-alias-state-warn-primary);
  font-weight: 600;
}
.dsh-openspec-life-bad {
  color: var(--dsw-alias-state-error-primary);
  font-weight: 600;
}
.dsh-openspec-lifeline-status p {
  margin: 0;
  flex: 1;
  min-width: 160px;
  color: var(--dsw-alias-label-secondary);
}
.dsh-openspec-lifeline-action {
  padding: 2px 8px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-primary);
  cursor: pointer;
  font: inherit;
}
.dsh-openspec-lifeline-primary {
  background: var(--dsw-alias-button-primary-fill);
  color: var(--dsw-alias-label-primary-foreground);
}
@media (hover: hover) {
  .dsh-openspec-lifeline-primary:hover {
    background: var(--dsw-alias-button-primary-hover);
  }
}
`
