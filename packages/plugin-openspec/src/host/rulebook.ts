import { EXPLORE_CONTEXT_POLICY_REVISION, managedExploreBlock } from './explore-context.js'
import type { RuntimeStatus } from './runtime.js'

export type RulebookWorkflowId = 'explore' | 'propose' | 'apply' | 'archive'

export interface RulebookWorkflow {
  readonly id: RulebookWorkflowId
  readonly label: string
  readonly skill: string
  readonly draft: string | null
  readonly custom: boolean
  readonly source: 'managed-project-context' | 'none'
  readonly target?: string
  readonly instructions: string
  readonly notes: readonly string[]
}

export interface OpenSpecRulebook {
  readonly policyRevision: number
  readonly sync: {
    readonly trigger: string
    readonly timeoutSeconds: number
    readonly successRecheck: string
    readonly failureBackoff: string
  }
  readonly runtime: {
    readonly phase: RuntimeStatus['phase']
    readonly selection: RuntimeStatus['selection'] | null
    readonly autoInstall: boolean
    readonly updateIntervalHours: number
    readonly cacheDir: string | null
    readonly exposure: RuntimeStatus['exposure']
    readonly lastError: string | null
  } | null
  readonly workflows: readonly RulebookWorkflow[]
}

const COMMON_TARGET =
  'openspec/config.yaml context (openspec/config.yml only when config.yaml is absent)'

/**
 * The single read-only description of every business rule the plugin applies
 * to each OpenSpec workflow. The Explore instructions are the exact managed
 * block written to project context; propose and apply use the official skills
 * with the plugin-owned delivery guidance appended, while archive uses the
 * official skill unchanged.
 */
export function buildOpenSpecRulebook(
  guidance: string,
  runtime: RuntimeStatus | undefined,
): OpenSpecRulebook {
  const exploreBlock =
    guidance.trim() === ''
      ? 'The Explore guidance asset is unavailable; no project context will be written.'
      : managedExploreBlock(guidance)
  return {
    policyRevision: EXPLORE_CONTEXT_POLICY_REVISION,
    sync: {
      trigger: 'optional Host agent/pre-step hook before next()',
      timeoutSeconds: 5,
      successRecheck: '5 minutes',
      failureBackoff: '30 seconds',
    },
    runtime:
      runtime === undefined
        ? null
        : {
            phase: runtime.phase,
            selection: runtime.selection ?? null,
            autoInstall: runtime.autoInstall,
            updateIntervalHours: runtime.updateIntervalHours,
            cacheDir: runtime.cacheDir ?? null,
            exposure: runtime.exposure,
            lastError: runtime.lastError ?? null,
          },
    workflows: [
      {
        id: 'explore',
        label: 'Explore',
        skill: 'openspec-explore',
        draft: '/openspec-explore ',
        custom: true,
        source: 'managed-project-context',
        target: COMMON_TARGET,
        instructions: exploreBlock,
        notes: [
          'Applies only while the official Explore workflow is running or the user explicitly asks for Explore.',
          'Written only into an existing OpenSpec project; no root, config, or skill is created.',
          'User context, comments, order, unrelated values, BOM, and line endings are preserved by source-range YAML edits.',
          'Invalid or ambiguous YAML, unsafe files, duplicate or unowned markers, and manually edited managed blocks are rejected without overwriting.',
          'Synchronization is bounded to five seconds, never blocks the model step, and is never triggered by panel browsing or Retry.',
          'Content-addressed backups and ownership metadata live outside the project; the managed block and backups remain after plugin removal.',
          'For substantive Explore work, the lead and Codex independently investigate and draft from the user request; the lead merges the best ideas with Codex attribution.',
        ],
      },
      {
        id: 'propose',
        label: 'Propose',
        skill: 'openspec-propose',
        draft: '/openspec-propose ',
        custom: true,
        source: 'none',
        instructions:
          'The official openspec-propose skill is loaded with the plugin-owned delivery guidance: scope and consent, model spec review before human handoff, executable tasks and lane reviews, conformance and the full gate, integration review, GIF evidence, and the PR task including updating the branch from the current target branch and verifying no merge conflicts. The project-wide Explore block is inactive in this workflow.',
        notes: [
          'Official skills are materialized from the selected managed OpenSpec CLI into the plugin cache and refreshed automatically when the runtime selection changes.',
          'Local user/project skills keep normal precedence; missing or overridden skills are reported, and local files are never overwritten.',
          'The panel draft keeps its literal trailing space and is never submitted.',
        ],
      },
      {
        id: 'apply',
        label: 'Apply',
        skill: 'openspec-apply-change',
        draft: '/openspec-apply-change <name>',
        custom: true,
        source: 'none',
        instructions:
          'The official openspec-apply-change skill is loaded with the plugin-owned delivery guidance: scope and consent, executable tasks, lane review, conformance, full gate, integration review, GIF evidence, and the PR task including updating the branch from the current target branch and verifying no merge conflicts. The project-wide Explore block is inactive in this workflow.',
        notes: [
          'Official skills are materialized from the selected managed OpenSpec CLI and refreshed automatically with the runtime; local user/project skills keep precedence.',
          'The panel fills /openspec-apply-change <name> only for an incomplete change and never submits it.',
          'The panel Archive action keeps its completion and user-click authorization checks; it does not consult review records or a whole-spec PASS.',
        ],
      },
      {
        id: 'archive',
        label: 'Archive',
        skill: 'openspec-archive-change',
        draft: null,
        custom: false,
        source: 'none',
        instructions:
          'No plugin-owned instructions. The official openspec-archive-change skill is used unchanged. The managed Explore block is project-wide, but its wording applies only to Explore and is inactive in this workflow.',
        notes: [
          'Panel Archive is the only project mutation initiated by the panel.',
          'It runs only for a completed change after current artifact checks and user-clicked authorization; review records and whole-spec PASS are not required.',
          'Runtime refresh or selection changes do not restart or duplicate an in-flight Archive.',
        ],
      },
    ],
  }
}
