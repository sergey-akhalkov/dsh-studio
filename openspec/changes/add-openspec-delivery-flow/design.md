# Design

## Context

`plugin-openspec` currently appends a task-lane addendum to propose, update and apply. That
addendum tells the agent to start Workflows reviews, which no longer exist. Its always-on
change-delegation section tells the lead to send planning artifacts to Codex for authoring, then
leaves review to the removed engine. The repository's `openspec/config.yaml` also carries a
different Explore policy, while `plugin-working-principles` keeps Workflows-specific procedures in
its always-on contract and duplicates many of them in a 17 KB rationale skill. `plugin-backlog`
still reads removed Workflows services.

The historical review process supplies the practices worth keeping. Per-task review evolved into
section review and then lane-owned review because reviewing every checked task individually cost
hours without reducing finding classes. Whole-spec review, the final conformance task, the
integration conformance ledger, and repair-before-re-review all survived the final engine. GIF and
an explicit PR finalization were not part of Workflows and are new requirements.

## Goals / Non-Goals

**Goals:**

- Make plugin-owned OpenSpec guidance the single source for generic change execution.
- Keep the always-on working contract small and purely fallback for work without OpenSpec.
- Make model review gates, lane review, conformance, integration review, GIF and PR explicit and
  visible in the plan and review records.
- Remove Workflows and Backlog from every live surface without rewriting historical records.
- Keep the process executable with native model sessions, worktrees and Git. Do not add another
  review engine.

**Non-Goals:**

- No review scheduler, queue, dashboard, JSON approval protocol, digest service, archive gate or
  merge authorization.
- No automatic code fixes by reviewers; reviewers are read-only and authors apply fixes.
- No per-task review requirement, per-task portable approvals or task-progress ledger.
- No migration of Backlog automation and no replacement automation for it.
- No change to the six pinned upstream OpenSpec skill bytes, their lock, or their shipped catalog
  descriptions.
- No required GIF for changes with no visible user behavior.

## Decisions

### D1. OpenSpec guidance owns the process; the working contract is a fallback

The generic process belongs in one plugin-owned asset,
`packages/plugin-openspec/assets/guidance/delivery-guidance.md`, appended to `propose`, `update`
and `apply`. Explore keeps its separate `explore-handoff.md`. The repository config carries only
facts (language, repository checks, issue conventions), never generic review or delivery policy.
The alternative of expanding the always-on contract was rejected: it would pay for OpenSpec-only
rules on every task and recreate the current duplication.

### D2. The working contract becomes small and defers to the active workflow

`@dsh-studio/plugin-working-principles` keeps a short always-on fallback and the on-demand
`verify-change` skill. The fallback states: active workflow guidance wins; stay in the user's
request and ask before scope expansion, destructive actions, external publication or irreversible
choices; ask one question with options only for material ambiguity; claims need observed evidence;
use an isolated worktree and protect secrets and data.

The goal-loop, pending-question, checkpoint, delegation, review-dispatch, capacity, interface-design
and instruction-budget paragraphs leave this package. Interface criteria move into the OpenSpec
propose/design guidance. The goal-loop plugin keeps its runtime behavior; this change does not
create a new home for the removed general prompt text. The alternative of deleting the plugin was
rejected because adhoc work would lose its only baseline for scope and evidence.

### D3. Reviews are independent model sessions with durable Markdown records

The lead authors the plan. Codex may research and may review, but the reviewer is a fresh read-only
session and the author never reviews its own plan. If Codex authored the plan, the lead or another
fresh context reviews it. Reusing the reviewer context across rounds is preferred when the native
route supports it; a one-shot route may use a fresh non-author session that receives the prior
finding inventory and changed diff. The alternative of using one Codex session for authoring and
review was rejected because it is self-review.

Review records are committed Markdown under `openspec/changes/<name>/reviews/`:
`spec-review.md`, `lane-<N>.md` and `integration-review.md`. Each names the reviewer, reviewed
commit, verdict, blocking findings and their closure. Currency is checked against the reviewed
commit with Git; no digest service or JSON schema is introduced. These records are evidence and
guidance, not a cryptographic gate. The process stops on a missing or stale record, but a later
change may add a small recorder if repeated skips show that prompt-level discipline is insufficient.

### D4. Spec review happens before the user sees a ready plan

`propose` writes the complete artifact set, commits it, and runs the spec review before presenting
the plan as ready. Blocking findings are fixed and re-reviewed until PASS. A material edit to the
content of proposal, design, delta specs or tasks invalidates the PASS; `update` must re-review,
and `apply` checks the record and the relevant content before the first code edit. Checkbox-only
progress, review records and delivery evidence do not invalidate the spec PASS. Spec review is not
a task in `tasks.md`: a checkbox could be ticked without a review, and `tasks.md` is itself under
review.

A spec review checks outcome and non-goals, testable requirements and failure paths, traceability,
pinned interfaces, lane independence, final conformance/review tasks and relevant data, security,
migration and compatibility risks. A conformance contradiction blocks regardless of a P0/P1 label.
If one blocker class survives two rounds, the plan changes design instead of resending the same text.

### D5. Every implementation lane has an explicit review task

A lane is one top-level `## N.` group of implementation tasks. Its last tracked task is
`N.x Lane review`, scoped to the lane's implementation tasks. The task is checked only after an
independent reviewer returns PASS. If the lane has one implementation task, its lane review is the
task review. Additional per-task reviews are allowed for risk but are not mandatory.

The review checks task behavior, tests that fail on revert, surrounding contracts, errors and
boundaries. Parallel lanes use disjoint worktrees and can be reviewed concurrently. New code in a
lane invalidates its lane PASS. Lane reviews are explicit tasks rather than an automatic service,
which keeps the gate visible in progress without rebuilding Workflows.

### D6. Integration review is a whole-change conformance gate before PR

The final serial task group contains, in order: conformance check, full integrated gate,
integration review, conditional GIF, and PR. Conformance maps every delta requirement and scenario,
proposal goal and design decision to code and test/check evidence. The independent integration
reviewer returns one row per expected requirement and scenario with `met` or `gap`, plus evidence.
Any gap blocks PASS even when its general severity is P1. A proposal or design contradiction also
blocks. Non-blocking P1 observations are recorded in the PR.

The first integration round is full; after fixes it is focused on the changed tree and prior
findings. Any new integrated code, merge conflict, rebase or base update invalidates PASS.
Checkbox-only task progress, review records and GIF evidence do not invalidate PASS. The review
runs after all lane reviews have passed and lanes are merged, and before PR. It does not re-require
per-task review approval records.

### D7. GIF and PR are explicit final tasks, not review-engine behavior

After integration PASS, a change with visible behavior records one sanitized GIF of the approved
scenario, inspects it, and attaches it to the PR. A change with no visible behavior records why the
GIF is not applicable. If the demo exposes a defect, code changes invalidate the gate and the
conformance, full gate, integration review and GIF cycle repeats. Local files are not attachments;
the PR task stays open when no authorized upload mechanism is available.

The PR task runs after integration PASS and GIF preparation, includes the change link, review
records, checks, GIF and deferred non-blocking findings, and leaves the worktree in place. Merge,
spec sync and archive remain separate. The plan approval covers opening the PR when the proposal
states that delivery mode; it does not authorize merge or release.

### D8. Task shape enforces TDD and execution rules without extra checkboxes

Behavior tasks state the test to write first, the expected RED, the minimal implementation and the
verification command/result. Bugs name a regression that reproduces the original trigger. Refactors
use tests that are green before and after; docs, config and generated work use lint, build or schema
checks. Rules that govern how every task is written stay in guidance and task content. Explicit
checkboxes are reserved for actions with their own evidence: lane review, conformance, full gate,
integration review, GIF and PR.

Worktree entry, spec-review currency and the approved `tasks.md` are preconditions. Scope and consent
questions live in Explore and Propose; the fallback keeps one short guard. An approved plan is consent
for its listed tasks and does not authorize new scope or destructive or external actions.

This change itself uses three disjoint package lanes: the working-principles fallback, the
OpenSpec plugin, and the runtime consumers (session-retro, issue-triage, weekly cleanup). Shared
documentation, setup metadata, generated output, release scripts, repository config and guards sit
in a fourth serial implementation lane with its own lane review. A final delivery group follows
with conformance, the full gate, integration review, GIF and PR.

### D9. Workflows and Backlog are deleted from the live tree

Remove all Workflows-related guidance, host/client optional service reads, review UI, archive-gate
checks, tests, active docs and repository-local Explore and apply policy. Replace the OpenSpec
panel's double task/review readiness count with plain completed/total task counts. Remove the
archive requirement for a whole-spec PASS at the click boundary; completed tasks and the Host's
normal checks remain.

Delete `@dsh-studio/plugin-backlog` completely: package sources, assets, tests, setup dependency,
bundle selection, owner defaults, vendored install copy, dedicated docs, release/acceptance scripts
and generated inventory entries. Move release helpers still used by repository release scripts into
`scripts/lib` before deleting the package. No compatibility row, disabled plugin or migration is
kept. The historical archive changes and release notes remain as records and are excluded from the
cleanup guards. The repository guard fails if active guidance, docs, code or config depends on
removed Workflows services or records, if a Backlog package or setup row returns, or if
`openspec/config.yaml` carries the plugin's Explore/delivery policy markers. Bounded negative
fixtures and assertions that prove absence are allowed; they are not a dependency.

The remaining engine consumers are removed or adapted: dev-host rebuilds apply without review
deferral; session-retro stops reading Workflows JSON review records and approvals; issue-triage
writes drafts under its own `.dsh/issue-triage/drafts` path and promotes through the normal OpenSpec
propose flow; and the Backlog daily-release jobs, Host tool, scheduler, recovery, monitoring and
activation requirements are removed while the general release scripts remain. The
`goal-continuity` runtime was already replaced by the validated `goal-loop` wrapper in base commit
`1219b7798`, so this change carries no goal-continuity delta.

### D10. Managed runtime stays; plugin skill delivery uses materialized official skills

Keep the managed standalone runtime, PATH exposure, automatic updates, Explore context
synchronization and panel reads from main. When a runtime selection is available and whenever it
changes, run the selected executable's `openspec init --tools dsh --scope project` in a private
staging directory under `<cacheDir>/skill-cache/` with an isolated home environment and bounded
process handling. Validate the six official `SKILL.md` files, publish them atomically under
`<cacheDir>/skill-cache/<version>/`, and serve them through the plugin's bundled-rank skill provider.
A failed refresh keeps the previous usable catalog; the plugin never writes workspace or user skill
files. Append the plugin-owned `delivery-guidance.md` to propose, update-change and apply-change,
keep the short `change-delegation.md` always-on pointer with `alwaysOn: false` opt-out, and keep
Explore collaboration appended to the delivered `openspec-explore` body the same way, never written
into workspace configuration.

The guidance and every future change's final `tasks.md` serial group include branch freshness and
mergeability: fetch the current target branch, merge or rebase it into the working branch, resolve
every conflict, rerun required checks when code or the base changed, and verify the GitHub PR has no
merge conflicts before asking the user to merge. The delivery-guidance budget is 10,240 UTF-8 bytes.

## Risks / Trade-offs

- **A prompt-only review gate can be skipped.** → Make the gate, record paths, reviewed commit and
  blocking criteria explicit; add repository guards and tests. Revisit a small recorder only if
  observed skips justify it; do not rebuild Workflows.
- **Lane-level review can miss a defect fixed by a later task in another lane.** → Lane reviews
  cover their own tasks and integration review covers combined behavior, regressions and every
  conformance row on the integrated tree.
- **Removing the large working contract can lose useful goal-loop guidance.** → Goal-loop runtime
  and its own prompt surfaces are unchanged; this change removes it from the universal fallback,
  not from the goal plugin; re-evaluate a goal-specific prompt pack if a real gap appears.
- **No runtime enforcement of review freshness.** → Commit review records and compare the reviewed
  commit to the current artifacts or tree with Git; `apply` and final delivery stop on stale data.
- **GIF upload may be unavailable programmatically.** → The task requires a visual inspection and
  leaves the PR task open when no authorized attachment mechanism exists; it never reports a local
  path as an attachment.
- **Backlog removal breaks references outside the package.** → Remove setup, release, inventory,
  tests, docs and generated references in the same change and run the full affected gate.
- **Panel archive semantics change.** → The panel keeps completed-task and user-click checks, but no
  longer depends on a removed review service; update specs and tests with the implementation.
- **Review-round inflation.** → Same reviewer retains findings, focused re-review follows fixes,
  unchanged inputs are not reviewed again, and one blocker class repeated twice returns to design.
- **Guidance bloat in a per-skill asset.** → Keep one delivery guidance file under the documented
  per-load budget; detailed rules stay there rather than in always-on prompts.

## Migration Plan

1. Replace the working-principles assets and provider, keeping `verify-change` and removing the
   superseded skills and prompt variables.
2. Introduce the delivery guidance and change-delegation pointer in `plugin-openspec`, update its
   provider, manifest and tests.
3. Remove Workflows hooks and review UI from the OpenSpec panel.
4. Adapt dev-loop, issue-triage and session-retro consumers; remove Backlog and all remaining
   Workflows references, generated copies and docs.
5. Remove the repository-local Explore and apply policy copies and add live-reference/single-source
   guards.
6. Regenerate and run affected tests, `pnpm gen:check`, `pnpm validate:repo`, and the final
   integration gate. The change is reversible by reverting the commit; no data migration or
   compatibility layer is required. Historical archives are not edited.
7. Merge the current `origin/main` into the working branch before delivery, keep the managed runtime
   and Explore context work from main, and resolve conflicts in favor of the combined architecture
   above. Refresh the branch again before updating the PR and confirm GitHub reports no merge
   conflicts.
