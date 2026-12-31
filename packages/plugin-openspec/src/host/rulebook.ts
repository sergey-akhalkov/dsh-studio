import type { ReviewerSettingsView } from './reviewers.js'
import type { RuntimeStatus } from './runtime.js'

export type RulebookWorkflowId = 'explore' | 'propose' | 'update' | 'apply' | 'archive'

export interface RulebookWorkflow {
  readonly id: RulebookWorkflowId
  readonly label: string
  readonly skill: string
  readonly draft: string | null
  readonly custom: boolean
  readonly instructions: string
  readonly notes: readonly string[]
}

export interface OpenSpecRulebook {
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
  readonly reviewers?: ReviewerSettingsView
}

/**
 * The single read-only description of every business rule the plugin applies
 * to each OpenSpec workflow. Every workflow uses its official skill with the
 * matching plugin-owned guidance appended at load time.
 */
export function buildOpenSpecRulebook(
  guidance: string,
  runtime: RuntimeStatus | undefined,
  archiveGuidance: string | null,
  reviewers?: ReviewerSettingsView,
): OpenSpecRulebook {
  if (archiveGuidance === null || archiveGuidance.trim() === '') {
    throw new Error('The OpenSpec archive guidance asset is unavailable.')
  }
  return {
    ...(reviewers === undefined ? {} : { reviewers }),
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
        instructions:
          guidance.trim() === ''
            ? 'The Explore guidance asset is unavailable; the official openspec-explore skill is delivered without plugin-owned guidance.'
            : guidance.trim(),
        notes: [
          'Applies only while the official Explore workflow is running or the user explicitly asks for Explore.',
          'Appended to the delivered openspec-explore skill body at load time; the cached upstream SKILL.md and workspace files are never modified.',
          'Local user/project skills keep normal precedence; the plugin never overwrites local skill files.',
          'For substantive Explore work, the lead and Codex independently investigate and draft from the user request; the lead merges the best ideas with Codex attribution.',
          'Options and prototypes are verified against actual contracts of the pinned/installed target version and allowed repositories before they are offered.',
          'On approval, the selected prototype path, approved states/flows and decision are handed off to Propose/Update for tracked capture; Explore writes no OpenSpec artifacts.',
          'Accepting change creation loads openspec-propose and its complete planning workflow; references/create-change.md is not terminal and every capture produces the full plan before independent spec-review PASS and handoff.',
        ],
      },
      {
        id: 'propose',
        label: 'Propose',
        skill: 'openspec-propose',
        draft: '/openspec-propose ',
        custom: true,
        instructions:
          "The official openspec-propose skill is loaded with the plugin-owned delivery guidance: fresh main before any code work, scope and consent, complete plan before any handoff or implementation, no plan handoff without current independent spec-review PASS, reviewer-neutral route and fallback with unavailable draft-discussion rule, verified feasibility of options and prototypes before user handoff, recorded journey and three-variant selection, Don't Make Me Think and pixel-perfect product consistency, recording the tracked approved prototype reference before spec review, model spec review before human handoff with independent feasibility checks against real contracts and allowed scope and verification of the tracked approved prototype reference and the recorded journey with variant-selection evidence, executable tasks with bounded post-GREEN simplification before lane review, a change-scoped seam pass before conformance, lane reviews, conformance and the full gate, integration review with final rendered/interaction comparison against the approved prototype and UI and journey audit in integration review, motion-evidence UX/UI audit, repair and re-record, and the PR task including updating the branch from the current target branch and verifying no merge conflicts. The PR flow opens a plan-only PR after current spec-review PASS with only the plan, requires human owner merge before Apply, and starts Apply from the refreshed target in a new branch; agents never merge any PR. Each PR is opened for the human owner and is never merged by an agent. The explicit delivery record reviews/delivery.json schema 1 is written, committed and pushed at each handoff: planPr open after the plan PR opens; planPr merged with the verified mergeCommit on the refreshed implementation branch after owner-confirmed merge and before Apply; implementationPr open after the implementation PR opens; implementationPr is recorded merged with the verified mergeCommit, release and sync true in the third (archive) PR prepared by `/openspec-archive-change <name>` after owner merge and release verification, and the owner merges that PR; never infer confirmed facts from branch/tasks/version/git; alpha releases under the project's documented release policy are optional internal test builds and do not count as delivery release; a verified RC release completes agent delivery and counts as delivery release; owner-requested stable release, sync, archive and non-release direct pushes remain owner-owned; no not-required release, and no agent merge, auto-merge or archive. Missing records keep legacy progress; invalid records show file/reason correction, grant no milestone after Explore, block managed Apply writes and never Done-Done. Host Apply requires a merged plan PR whose mergeCommit matches current plan inputs, plus current spec-review PASS; a plan edited after merge stays closed even with fresh PASS until an updated/new plan PR is merged and recorded. Confirmed PR milestones and Done-Done survive later warnings. Done-Done requires archive in main, all tasks checked, release released and sync true.",
        notes: [
          'Official skills are materialized from the selected managed OpenSpec CLI into the plugin cache and refreshed automatically when the runtime selection changes.',
          'Spec, lane and integration reviewers follow the configured reviewer tools and fallback order in the generated routing block.',
          'Local user/project skills keep normal precedence; missing or overridden skills are reported, and local files are never overwritten.',
          'The panel draft keeps its literal trailing space and is never submitted.',
          'The Host review gate withholds plan text and refuses implementation until current spec-review PASS; unavailable or cancelled review stays closed and draft discussion is labelled, never handoff.',
          "The delivery record reviews/delivery.json is written and pushed at plan PR open; missing records keep legacy progress, invalid records show a correction warning and grant no milestone after Explore; alpha releases under the project's documented release policy are optional internal test builds and do not count as delivery release; a verified RC release completes agent delivery and counts as delivery release; implementation merge, release and sync true are recorded in the third (archive) PR of the three-PR cycle; Done-Done requires archive in main, all tasks checked, release released and sync true.",
          'A local motion-evidence path is not an attachment: keep the PR task open until the motion evidence is authorized and uploaded.',
        ],
      },
      {
        id: 'update',
        label: 'Update',
        skill: 'openspec-update-change',
        draft: '/openspec-update-change <name>',
        custom: true,
        instructions:
          'The official openspec-update-change skill is loaded with the plugin-owned delivery guidance, generated reviewer routing and update-polish procedure: when run for a selected change, including /openspec-update-change <name>, it audits the change against the current loaded customizations, reports met, missing, stale, not applicable or unresolved gaps, and after user confirmation polishes planning artifacts one at a time. It may create missing required planning artifacts, an already-approved tracked reference and the spec-review record when the current customizations and schema allow. It never edits code, runs implementation or execution reviews, captures evidence or fabricates verdicts; remaining work is handed to Apply. Material edits require a fresh independent spec review with its true verdict recorded.',
        notes: [
          'Update polish guidance is appended to the delivered openspec-update-change skill body after the delivery guidance and reviewer routing and before the adapter note; cached upstream SKILL.md and workspace files are never modified.',
          'The audit checklist comes from the current loaded customizations rather than a duplicated policy list; local user/project skills keep normal precedence.',
          'There is no panel button for Update; enter /openspec-update-change <name> in chat. A named accepted spec resolves to its related active change without editing accepted specs.',
          'Update polish is plan-only: implementation code, execution reviews, motion evidence, archive and spec sync remain outside it, and missing execution work is recorded for Apply or a verification pass.',
        ],
      },
      {
        id: 'apply',
        label: 'Apply',
        skill: 'openspec-apply-change',
        draft: '/openspec-apply-change <name>',
        custom: true,
        instructions:
          "The official openspec-apply-change skill is loaded with the plugin-owned delivery guidance: current spec-review PASS before implementation, no handoff or implementation without it, reviewer-neutral route and fallback with unavailable draft-discussion rule, fresh main before any code work, scope and consent, recorded journey and three-variant selection, Don't Make Me Think and pixel-perfect product consistency, executable tasks with bounded post-GREEN simplification before lane review, a change-scoped seam pass before conformance, lane review, conformance, full gate, integration review with final rendered/interaction comparison against the approved prototype and UI and journey audit in integration review, motion-evidence UX/UI audit, repair and re-record, and the PR task including updating the branch from the current target branch and verifying no merge conflicts. The PR flow opens a separate implementation PR after integration PASS, requires human owner merge before Archive; the owner then runs `/openspec-archive-change <name>` to create the third archive PR; agents never merge any PR. Each PR is opened for the human owner and is never merged by an agent. Milestone Apply admission requires a valid reviews/delivery.json record with planPr merged whose mergeCommit plan digest matches current plan inputs and current spec-review PASS; an open plan PR, invalid record or edited plan after merge denies managed implementation writes even after fresh PASS until an updated/new plan PR is merged and recorded. Write, commit and push the delivery record at each handoff: planPr open after plan PR opens; planPr merged with verified mergeCommit after owner-confirmed plan merge before Apply; implementationPr open after implementation PR opens; implementationPr merged with verified mergeCommit, release and sync true are recorded in the third archive PR created by `/openspec-archive-change <name>` after owner merge and release verification; never infer them, never accept not-required release; alpha releases under the project's documented release policy are optional internal test builds and do not count as delivery release; a verified RC release completes agent delivery and counts as delivery release; never merge, auto-merge, sync, archive or direct push except the project-authorized release-commit procedure, and owner-requested stable remains owner-owned. Missing records keep legacy progress; invalid records show file/reason correction and grant no milestone after Explore. Confirmed milestones and Done-Done survive later warnings; Done-Done requires archive in main, all tasks checked, release released and sync true.",
        notes: [
          'Official skills are materialized from the selected managed OpenSpec CLI and refreshed automatically with the runtime; local user/project skills keep precedence.',
          'Spec, lane and integration reviewers follow the configured reviewer tools and fallback order in the generated routing block.',
          'The panel fills /openspec-apply-change <name> only for an incomplete change and never submits it.',
          'The panel Archive action only inserts `/openspec-archive-change <name>` into the composer; it does not mutate project files or call an archive route; the command preflight verifies the merged implementation, release and evidence-backed closeout tasks.',
          'If the platform base, allowed scope, approved prototype reference or approved UX changes, update the plan and its review instead of applying stale feasibility assumptions.',
          'The Host review gate refuses managed implementation writes without current spec-review PASS; the plan stays locked in the panel and unavailability or cancellation keeps Apply and handoff closed until explicit retry.',
          'The Host milestone Apply gate requires a merged plan PR whose mergeCommit matches current plan inputs plus current spec-review PASS; an invalid record grants no milestone, an edited plan after merge stays closed with the updated-plan reason, and confirmed PR milestones/Done-Done never revert on later warnings.',
          'A local motion-evidence path is not an attachment: keep the PR task open until the motion evidence is authorized and uploaded.',
        ],
      },
      {
        id: 'archive',
        label: 'Archive',
        skill: 'openspec-archive-change',
        draft: '/openspec-archive-change <name>',
        custom: true,
        instructions: archiveGuidance.trim(),
        notes: [
          'The archive completion guidance is appended to the delivered openspec-archive-change skill body at load time; cached upstream SKILL.md and workspace files are never modified.',
          'Preflight verifies the merged implementation, confirmed release and evidence-backed closeout tasks; it stops on any gap without changing main.',
          'Creates or resumes the archive PR with synced specs, archive and final schema-1 delivery facts; owner-only merge and main is authoritative.',
          'The panel Archive action only inserts the archive command into the composer; the panel never archives directly.',
          'Archive guidance carries no reviewer-routing block and needs no new implementation review for its documentation-only PR.',
        ],
      },
    ],
  }
}
