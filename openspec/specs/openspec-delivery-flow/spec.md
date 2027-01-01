# openspec-delivery-flow Specification

## Purpose
Defines the single plugin-owned OpenSpec execution contract: independent spec, lane and integration review, durable review records, conformance, TDD, worktree and lane rules, GIF evidence, PR finalization, and source-of-truth guards.

## Requirements

### Requirement: Single plugin-owned delivery guidance

The OpenSpec guidance bundle SHALL ship one generic execution policy as
`assets/guidance/delivery-guidance.md`, appended to the loaded bodies of the official
`openspec-propose`, `openspec-update-change` and `openspec-apply-change` skills. It SHALL ship
`assets/guidance/archive-guidance.md` appended only to `openspec-archive-change`. Each asset is
the packaged source for its rules; `openspec/config.yaml` MUST NOT duplicate them, and neither
guidance MAY reference removed Workflows services.

#### Scenario: Loaded skills receive the policy

- **WHEN** the model or user loads `openspec-propose`, `openspec-update-change` or
  `openspec-apply-change`
- **THEN** the loaded body contains the plugin-owned delivery guidance after the upstream body and
  before the adapter note

#### Scenario: Archive receives its completion guidance

- **WHEN** the model or user loads `openspec-archive-change`
- **THEN** the loaded body contains the plugin-owned archive guidance after the upstream body and
  before the adapter note, and contains neither the delivery guidance nor reviewer routing

#### Scenario: Explore stays separate

- **WHEN** the model loads `openspec-explore`
- **THEN** it receives the plugin-owned Explore collaboration guidance appended to the loaded body,
  not the Propose/Update/Apply delivery guidance or archive guidance

#### Scenario: Repository config carries facts only

- **WHEN** the repository's `openspec/config.yaml` contains language, repository rules or issue
  conventions
- **THEN** it does not contain the Explore collaboration or delivery or archive policy markers
  owned by the OpenSpec plugin

### Requirement: Independent model authoring and review

The lead SHALL author or repair proposal, design, delta specs and tasks unless the user names
another author. The reviewer of any plan, lane or integration unit SHALL be a fresh non-author
session selected by the configured review route and its fallback order. Codex MAY research or
review, but MUST NOT review a plan it authored. Before any reviewer call the lead SHALL redact
credentials, tokens, keys and secret values.

#### Scenario: Lead author and Codex reviewer

- **WHEN** the lead authors a proposal and the plan is ready for model review
- **THEN** a fresh read-only reviewer selected by the configured spec-review route reviews the committed artifacts and returns the verdict

#### Scenario: Fallback reviewer is acceptable

- **WHEN** the preferred reviewer is technically unavailable before a verdict and the next callable candidate returns a valid verdict
- **THEN** the verdict is accepted and the record names the preferred and actual reviewers

#### Scenario: Codex authored the plan

- **WHEN** Codex authored the plan
- **THEN** the reviewer is the lead or another fresh non-author context, never the authoring Codex session

#### Scenario: Secret in the reviewed request

- **WHEN** the request or evidence contains a credential or secret
- **THEN** the outgoing reviewer prompt replaces it with a synthetic marker and the lead names the redacted category without revealing its value

### Requirement: Spec review precedes the human handoff

The lead SHALL NOT present a plan to the user as a result and MUST NOT start implementation without
a current independent model spec-review PASS for the full plan. This applies to chat, change state,
Apply, skills and delegated work. Every capture prepares a complete plan; missing, stale or
unavailable review stays review-incomplete, while draft discussion is allowed with honest status.
`openspec-apply-change` MUST refuse implementation without current PASS. A plan PR MAY be opened
only after the same current PASS, and Apply MUST NOT start until that plan PR is merged by the
human owner.

#### Scenario: Plan reaches the user only after PASS

- **WHEN** planning artifacts are complete and the independent spec review returns PASS for the current plan
- **THEN** the plan is presented to the user with the reviewed commit and review record, and may be opened as a plan-only PR through the human-owned plan PR path

#### Scenario: No partial plan handoff

- **WHEN** a user asks to create a change, whether from Explore or Propose
- **THEN** the workflow prepares a complete proposal, design, delta specs and tasks before asking for spec review or handing off the plan

#### Scenario: Plan edit after PASS

- **WHEN** proposal, design, delta specs, tasks or tracked approved references change after a spec-review PASS
- **THEN** the prior PASS is stale, update requests a new spec review, and apply refuses to edit code until the new PASS is recorded

#### Scenario: Checkbox-only progress does not stale the plan

- **WHEN** only task checkbox state, review records or delivery evidence change after a spec PASS
- **THEN** the spec-review PASS remains current for the purpose of the implementation gate

#### Scenario: Spec-less change

- **WHEN** a change declares `skip_specs: true`
- **THEN** the reviewer still reviews proposal, design and tasks as a complete plan

#### Scenario: Review criteria

- **WHEN** the reviewer checks a plan
- **THEN** it checks outcome and non-goals, observable requirements and failure paths, traceability, interfaces and values, lane shape, final conformance and review tasks, and relevant data, security, compatibility and migration risks

#### Scenario: No runtime reproduction required

- **WHEN** the reviewed behavior does not exist yet
- **THEN** the spec reviewer judges feasibility from the artifacts and existing contracts without requiring runtime reproduction

#### Scenario: Review unavailable

- **WHEN** no independent reviewer route is callable or every route fails before a verdict
- **THEN** the state remains review-incomplete, the plan is not handed off as ready, Apply is closed, and the user may still discuss the draft with that status stated honestly

### Requirement: Lane review task in every implementation lane

Every implementation lane SHALL be a `## N.` section and end with tracked task `N.x Lane review`,
scoped to its implementation tasks. That task SHALL be checked only after an independent PASS
covers every implementation task in the lane. A one-task lane's review is its task review; a
separate review of every task is not required. New code SHALL invalidate the lane PASS.

#### Scenario: Lane completed

- **WHEN** every implementation task in lane `N` is checked
- **THEN** `N.x Lane review` remains open until a fresh reviewer returns PASS covering those tasks

#### Scenario: Lane review task is not self-reviewed

- **WHEN** the reviewer reviews lane `N`
- **THEN** the reviewed scope is `N.1` through the implementation tasks before the review task, not
  the review task's own checkbox

#### Scenario: Parallel lanes

- **WHEN** two lanes own disjoint paths and state
- **THEN** their workers use separate worktrees and their reviews may run concurrently before lane
  merge

#### Scenario: Review inputs

- **WHEN** a lane review starts
- **THEN** the reviewer receives the lane tasks, diff from the lane base, verification results and
  relevant specs/design, and does not receive the author's conversation history

### Requirement: Durable review records and currentness

Spec, lane and integration reviews SHALL commit Markdown records under
`openspec/changes/<name>/reviews/` (`spec-review.md`, `lane-<N>.md`, `integration-review.md`).
Missing, non-PASS or stale records stop the next gate. Checkbox, review-record and GIF-delivery
changes do not stale a record; reviewed code, requirements, design, tasks, tests or visual evidence
changes do; consistent supplementary evidence leaving inputs unchanged does not. Workflows records
MUST NOT be used.

#### Scenario: Record contents

- **WHEN** a review settles
- **THEN** its committed record names the reviewer and session, reviewed commit, verdict and
  findings with their closure

#### Scenario: Record current

- **WHEN** the current artifacts and code match the reviewed commit and the record is PASS
- **THEN** the next phase may proceed

#### Scenario: Record stale

- **WHEN** the current artifacts or reviewed code differ from the reviewed commit
- **THEN** the record is stale and the associated gate stops until a new PASS is recorded

#### Scenario: Progress and evidence stay current

- **WHEN** only task checkboxes, a review record or GIF-delivery evidence changed after the reviewed
  commit
- **THEN** the record stays current for its gate

#### Scenario: Comparison evidence changes

- **WHEN** reviewed visual comparison evidence changes, or newly added evidence contradicts the
  reviewed result
- **THEN** the affected review is stale and reopens
- **AND** consistent supplementary evidence that leaves reviewed inputs unchanged preserves PASS

### Requirement: Final serial task group and conformance

The final serial task group SHALL end with conformance, full-gate, integration-review, conditional
GIF and PR tasks. Before conformance it SHALL include a bounded change-scoped seam simplification
pass; when that pass changes code, affected lane reviews and checks SHALL be refreshed. The
conformance task SHALL map every delta requirement and scenario, proposal goal and design decision
to code and test/check evidence and MUST be complete before integration review.

#### Scenario: All lanes ready

- **WHEN** all implementation tasks and lane reviews are complete on the merged tree
- **THEN** the seam pass, conformance, full gate, integration review, GIF and PR tasks run in the
  final serial group

#### Scenario: Conformance coverage

- **WHEN** the conformance task is checked
- **THEN** every requirement, scenario, proposal goal and design decision has code and test/check
  evidence

### Requirement: Integration review before PR

Integration review SHALL run on the combined implementation tree after all lane reviews pass, lanes
merge and the full gate passes, before the implementation PR. It SHALL return `met` or `gap`
evidence for every requirement and scenario; any gap, missing row or proposal/design contradiction
blocks PASS. The first round SHALL be full; later rounds SHALL focus on changed inputs and prior
findings. New code, merges or base updates invalidate PASS; checkbox state, review records and GIF
evidence do not. No code changes follow a PASS before the implementation PR. The plan PR is a
separate gate governed by its own requirement and does not require integration review.

#### Scenario: Integration gate

- **WHEN** all tasks, lane reviews and the full integrated gate are green
- **THEN** an independent reviewer checks the combined tree and returns the complete conformance verdict before the implementation PR

#### Scenario: Conformance gap

- **WHEN** any requirement or scenario lacks `met` evidence
- **THEN** integration review returns FINDINGS and the implementation PR task cannot close

#### Scenario: Code changes after PASS

- **WHEN** code changes after a recorded integration PASS
- **THEN** the PASS is stale and must be re-obtained before the implementation PR is opened or updated

### Requirement: TDD and executable task shape

Each behavior-changing implementation task SHALL state the failing test first, expected RED,
minimal implementation, verification command and expected result, and a bounded behavior-preserving
simplification pass after GREEN before lane review. Bug tasks SHALL name a regression of the
original trigger. Refactoring tasks SHALL keep tests green; non-behavioral tasks SHALL name a
lint, build or schema check. Separate test or commit checkboxes MUST NOT be required.

#### Scenario: Behavior task

- **WHEN** a task adds or changes behavior
- **THEN** its text names the failing test first, the expected RED, the post-GREEN simplification
  pass before lane review and the post-fix verification

#### Scenario: Post-GREEN simplification

- **WHEN** the minimal implementation makes the task tests pass
- **THEN** before lane review the author removes removable paths, state, transformations or
  duplicate definitions within the task and its direct dependencies, keeps behavior, public
  contracts and tests green, and adds no separate artifact, checkbox or review

#### Scenario: No safe task simplification

- **WHEN** no safe task-scoped simplification exists
- **THEN** the task records that result and proceeds without adding an artifact, checkbox or review

#### Scenario: Task simplification leaves scope

- **WHEN** a simplification would change behavior or a contract, or require a repo-wide or
  architectural refactor
- **THEN** it is not part of the task pass and belongs to a separate change

#### Scenario: Non-behavioral task

- **WHEN** a task changes only documentation, configuration or generated output
- **THEN** its text names the applicable static or schema check and does not pretend a RED test exists

#### Scenario: Refactor task

- **WHEN** a task only changes structure without changing behavior
- **THEN** its text requires the existing tests to be green before and after

### Requirement: Worktree and lane preconditions

A change's code and implementation tasks SHALL run in its dedicated worktree entered before the
first edit. Lanes SHALL own disjoint paths and keep shared files, generated output and the full
gate in the serial tail. Parallel lanes MUST be disjoint in paths, state and environment.

#### Scenario: Dedicated worktree

- **WHEN** the first code edit of a change starts
- **THEN** the session has entered that change's worktree and all edits stay there

#### Scenario: Shared file

- **WHEN** two lanes would edit the same generated or shared file
- **THEN** that work is placed in the serial tail rather than run in parallel

### Requirement: Scope consent and approved plan

Explore and Propose SHALL own scope clarification and material questions, with options and costs when a real choice exists. The approved `tasks.md` SHALL authorize only its listed tasks, not new scope, destructive actions, external publication or changed contracts, except optional alpha test builds and final verified RC releases made under the project's documented release-channel policy. The fallback SHALL keep only one short guard against unapproved scope expansion.

#### Scenario: Approved plan

- **WHEN** the user approves a plan and asks to apply it
- **THEN** apply does not re-ask for each listed task and stops if the work needs new scope

#### Scenario: Authorized test release

- **WHEN** the project's documented release policy authorizes autonomous alpha or RC releases and the approved work needs an optional live test build or a final verified RC
- **THEN** apply may publish that alpha or RC release without a new owner approval

#### Scenario: Material choice

- **WHEN** a scope decision has real alternatives
- **THEN** Explore or Propose asks with the recommended option first and the cost of each option

### Requirement: Final motion evidence

For visible behavior, the final serial group SHALL record a sanitized single-play H.264 MP4 motion demonstration of the approved scenario on the final tree, inspect it, and attach it to the PR. A GIF MAY be used only when the destination explicitly requires GIF. For no visible behavior it SHALL state why motion evidence is not applicable. A local path MUST NOT be reported as a PR attachment. If the demo exposes a defect, code changes SHALL invalidate the gate.

#### Scenario: Visible behavior

- **WHEN** a change affects visible behavior and integration review has PASSed
- **THEN** the motion-evidence task records and inspects the approved scenario in an H.264 MP4, and the PR task attaches it

#### Scenario: Destination requires GIF

- **WHEN** the authorized destination explicitly requires GIF
- **THEN** a sanitized GIF of the approved scenario on the final tree MAY be recorded, inspected and attached instead

#### Scenario: No visible behavior

- **WHEN** a change has no visible behavior
- **THEN** the delivery record states why motion evidence is not applicable without inventing a demo

#### Scenario: Local path is not an attachment

- **WHEN** no authorized upload mechanism can attach the motion evidence to the PR
- **THEN** the PR task remains open and records that the attachment is pending

### Requirement: Final PR task

The PR task SHALL open the PR after integration PASS and GIF preparation, include the change link,
review records, checks, GIF and deferred findings, and keep the worktree. The implementation PR
SHALL stay separate from the plan PR and MUST NOT include an unmerged plan. Before opening or updating
it, the task SHALL refresh the branch from the current target branch, resolve conflicts, rerun
required checks when code or base changed, and verify no merge conflicts. Every change's final
`tasks.md` group SHALL include that refresh and check. Merge, spec sync and archive stay separate.

#### Scenario: PR review

- **WHEN** the implementation PR is opened
- **THEN** the human reviewer can see the change link, review records, checks, GIF evidence and
  deferred non-blocking findings, and the worktree remains available

#### Scenario: Separate plan and implementation PRs

- **WHEN** the change has a merged plan PR and completed implementation
- **THEN** the implementation PR contains only implementation, tests, generated outputs, task progress and review evidence, not the unmerged plan artifacts

#### Scenario: Merge is separate

- **WHEN** the implementation PR is open and reviewed
- **THEN** no merge, spec sync, archive or records-only PR has been performed by the PR task, and
  the owner merges and verifies the release separately

#### Scenario: Branch refreshed before PR

- **WHEN** the PR is opened or updated after the target branch advanced
- **THEN** the working branch contains the current target branch, conflicts are resolved, required
  checks are rerun when code or the base changed, and the PR is mergeable with no merge conflicts

#### Scenario: Release verification precedes archive

- **WHEN** the owner merges the implementation PR and verifies the published release
- **THEN** spec sync and archive remain untouched until the owner explicitly invokes
  `/openspec-archive-change <name>`, which opens the third PR

### Requirement: Repository guards for a single source

Repository validation SHALL fail when active guidance, documentation, code or configuration
depends on a removed Workflows service, command or record or a Backlog package or setup row, and
when `openspec/config.yaml` contains plugin-owned Explore or delivery policy markers. It SHALL
allow negative fixtures and assertions that prove absence. Historical change proposals, archives,
release notes, change-history and dated acceptance records are excluded.

#### Scenario: Removed Workflows reference returns

- **WHEN** active guidance, docs or a runtime path requires `workflows(...)`, Workflows review
  services or Workflows JSON approvals
- **THEN** repository validation fails and names the file

#### Scenario: Negative fixture is allowed

- **WHEN** a test fixture or assertion mentions a removed Workflows path only to prove that it is
  ignored or absent
- **THEN** repository validation accepts that bounded negative check

#### Scenario: Second policy copy appears

- **WHEN** `openspec/config.yaml` contains the Explore collaboration or delivery-policy marker
- **THEN** repository validation fails and tells the author to keep the rule in the plugin asset

#### Scenario: Historical record

- **WHEN** an archived change or release note describes the old Workflows engine
- **THEN** validation accepts it as history

### Requirement: Project release policy in packaged guidance

The packaged delivery and archive guidance SHALL defer release authority to the repository's documented release-channel policy. Alpha releases allowed by that policy are optional agent-internal test builds; a verified RC allowed by that policy completes the agent's delivery work; stable releases, PR merges, auto-merge, spec sync and archive remain owner-owned. Guidance MUST NOT ban project-authorized alpha/RC releases unconditionally or grant release authority without project policy.

#### Scenario: Project authorizes alpha and RC releases

- **WHEN** the repository release policy authorizes agent-released alpha or RC versions
- **THEN** the guidance does not require owner confirmation for optional alpha test builds or final verified RC releases and does not forbid the required release-commit push

#### Scenario: Project has no autonomous release policy

- **WHEN** the repository has no documented policy authorizing autonomous prerelease publication
- **THEN** the guidance does not grant autonomous alpha or RC release authority

#### Scenario: Owner-owned operations remain owner-owned

- **WHEN** a stable release, PR merge, auto-merge, spec sync or archive is required
- **THEN** the guidance still reserves the action to the owner

#### Scenario: Alpha does not satisfy delivery release

- **WHEN** only an alpha release has been published for a change
- **THEN** the delivery record MUST NOT mark the change released or treat it as satisfying Done-Done

#### Scenario: Verified RC satisfies delivery release

- **WHEN** a verified RC release has been published for a completed change
- **THEN** the delivery record MAY mark the change released with that RC version, and the agent's delivery work is complete
- **AND** archiving still requires the owner's explicit `/openspec-archive-change` command and archive PR merge

### Requirement: Verified design feasibility before options

The delivery guidance SHALL require the lead to verify each essential mechanism before offering
options or showing prototypes, including direct Propose or Update without Explore. Designs SHALL
use actual source and contracts of the pinned/installed target version and allowed repositories;
in-scope tasks SHALL themselves have verified feasibility. `design.md` SHALL record the target
base, allowed boundaries and checked evidence.

#### Scenario: Option recorded with evidence

- **WHEN** a plan offers an option for UI, API, tool or skill behavior
- **THEN** `design.md` records the pinned/installed target base, allowed change boundaries, the
  mechanism and its checked evidence, dependencies and unresolved assumptions

#### Scenario: Direct Propose shows no unverified prototype

- **WHEN** Propose or Update has had no preceding Explore and presents options or prototypes
- **THEN** the lead verifies each essential mechanism before showing them
- **AND** interactions with unresolved critical assumptions are excluded from selectable or
  demonstrated behavior
- **AND** an in-scope task has verified feasibility rather than an unchecked assumption

#### Scenario: Out-of-scope or unavailable dependency

- **WHEN** an option requires an unapproved change to another repository or product, an
  unreleased API or unavailable source
- **THEN** it is recorded as a blocker and is not offered as a selectable implementation option
- **AND** approving a prototype does not authorize that change or waiting for its release

### Requirement: Prototype mapping and feasibility reassessment

Approving a prototype MUST NOT authorize changes outside the allowed scope. Approved prototype
interactions SHALL map to verified existing mechanisms or verified in-scope tasks. A changed
pinned/installed platform base, allowed change boundary or approved UX SHALL require reassessment
of the affected feasibility evidence before the plan remains ready.

#### Scenario: Approved prototype maps to mechanisms

- **WHEN** a prototype or UX direction is approved
- **THEN** every demonstrated interaction maps to a verified existing mechanism or verified
  in-scope task
- **AND** approval does not authorize changes outside the allowed scope

#### Scenario: Platform base or scope changes

- **WHEN** the pinned/installed platform base, allowed change boundaries or approved UX change
- **THEN** the affected feasibility evidence and review are reassessed before the plan remains
  ready

### Requirement: Tracked approved prototype reference

When a user approves a prototype or UX direction for a change, the lead SHALL copy the selected
original prototype, its required local assets and state captures into tracked
`openspec/changes/<name>/design/approved/` before spec review. `design.md` SHALL link that artifact
and record the approved states/flows, artifact revision and user approval. Scratch or ignored paths
SHALL NOT satisfy the requirement.

#### Scenario: Approved prototype baked into the change

- **WHEN** the user approves a prototype or UX direction
- **THEN** the selected original, required local assets and state captures are tracked under
  `openspec/changes/<name>/design/approved/`
- **AND** `design.md` links the artifact and records approved states/flows, artifact revision and
  user approval
- **AND** scratch or ignored paths are not the reference

#### Scenario: Spec review verifies the reference

- **WHEN** a plan with an approved prototype is reviewed
- **THEN** the reviewer verifies the tracked reference exists, is self-contained and matches the
  recorded approval
- **AND** a missing or mismatched reference blocks PASS

### Requirement: Approved reference validity

Direction selection SHALL NOT approve the complete plan or later material elaboration. Changes to
the tracked reference, approved states/flows or approved UX SHALL require renewed user approval and
a new spec review; the prior spec PASS is stale.

#### Scenario: Reference or approved UX changes

- **WHEN** the tracked reference, approved states/flows or approved UX changes after a spec PASS
- **THEN** the prior PASS is stale
- **AND** renewed user approval and a new spec review are required

### Requirement: Final rendered comparison with the approved prototype

Conformance SHALL map every approved prototype state and flow to implementation and final
rendered/interaction evidence captured from the reviewed tree under `reviews/ui/`, naming the
implementation commit, viewport/theme and scenario. The independent, read-only integration reviewer
SHALL compare that evidence with the tracked approved reference and record the comparison matrix
and verdict in `reviews/integration-review.md`.

#### Scenario: Final visual comparison passes

- **WHEN** final rendered and interaction evidence matches every approved prototype state and flow,
  or documents a user-approved deviation in `design.md`
- **THEN** integration review records `met` for the visual comparison and may return PASS

### Requirement: Visual comparison gate

Missing evidence, unavailable visual inspection or any unexplained visual or interaction difference
SHALL block integration PASS unless the user explicitly approved the deviation in `design.md` and
the current spec review covers it.

#### Scenario: Missing or mismatched visual evidence

- **WHEN** final evidence is missing, cannot be visually inspected, or differs from the approved
  prototype without explicit user approval in `design.md`
- **THEN** integration review returns a blocking finding and no PASS is recorded

### Requirement: Change-scoped seam simplification before conformance

Before conformance and the full gate, the final serial group SHALL include a bounded
behavior-preserving seam pass over the merged change diff. The pass SHALL keep behavior, public
contracts and tests green, remain within approved scope, refresh affected lane reviews and rerun
affected checks when it changes code, and add no separate artifact or user approval gate.
Repo-wide or architectural restructuring MUST remain a separate change.

#### Scenario: Seam pass before conformance

- **WHEN** all lanes are merged and the change enters the final serial group
- **THEN** a change-scoped seam pass runs over the merged diff before conformance and the full
  gate, looking for duplicate mechanisms for one responsibility, duplicate state or rules, and
  unnecessary adapters introduced by the change

#### Scenario: Seam edits refresh lane review

- **WHEN** the seam pass changes code in a lane
- **THEN** the affected lane review is refreshed and affected checks are rerun before conformance

#### Scenario: No safe seam simplification

- **WHEN** the merged diff has no safe change-scoped seam simplification
- **THEN** the pass records that result and conformance proceeds

#### Scenario: Large architectural change

- **WHEN** the seam pass would change behavior or require a repo-wide or architectural restructure
- **THEN** the pass stops and the work belongs to a separate change

### Requirement: Journey-first delivery contract for UX-affecting changes

The delivery guidance SHALL require UX-affecting changes to implement a user-approved journey and
selected variant. It SHALL record at least three complete journey variants shown and user-chosen
before implementation, including direct Propose/Update, and require Don't Make Me Think and
pixel-perfect product consistency. design.md SHALL link the tracked reference and record the journey,
states and selection; material UX changes need renewed approval, while polishing a chosen variant
does not.

#### Scenario: Direct Propose or Update

- **WHEN** Propose or Update handles a UX-affecting change without a preceding Explore
- **THEN** the guidance requires at least three complete journey variants to be shown and one chosen
  by the user before spec review and implementation
- **AND** the existing feasibility and approved-reference gates apply to the chosen variant
- **AND** the implementation task cannot be approved with only one variant or an agent-chosen variant

#### Scenario: Recorded journey and selection

- **WHEN** a plan is prepared for a UX-affecting change
- **THEN** `design.md` links the tracked approved reference and records the journey outcome, entry,
  steps, actors, handoffs, wait and recovery states, boundaries, selected variant and evidence that
  at least three complete variants were shown and the user chose one

#### Scenario: Small and non-UX changes

- **WHEN** a small change still affects what a user sees, reads, chooses, does or waits for
- **THEN** the three-variant requirement applies to the affected journey or fragment
- **WHEN** an internal change has no user-visible or user-journey effect
- **THEN** the three-variant and prototype requirements do not apply

#### Scenario: Polish and material UX change

- **WHEN** the work polishes the chosen variant without changing the approved journey or UX
- **THEN** no new set of three variants is required
- **WHEN** an improvement materially changes the approved journey, reference or UX
- **THEN** renewed user approval and a new spec review are required before implementation continues

#### Scenario: Spec review verifies the journey

- **WHEN** a spec reviewer checks a UX-affecting plan
- **THEN** the reviewer verifies the recorded journey, the evidence of three complete variants and
  user selection, the tracked reference and feasibility
- **AND** a missing or contradictory record blocks PASS

### Requirement: Integration review audit of final UI and user journey

Integration review SHALL evaluate the final UI and whole user journey, not only conformance and
fidelity to the approved prototype. The reviewer SHALL report a verdict on pixel-accurate product
consistency and on whether every step is self-evident under Don't Make Me Think, with concrete
evidence. Visible defects or justified simplifications inside the approved scope SHALL block PASS
until repaired and re-reviewed.

#### Scenario: Visible UI defect

- **WHEN** the final rendered interface is misaligned, clipped, inconsistent with the product, or
  otherwise visibly defective in the changed journey
- **THEN** the integration reviewer records a blocking finding with the affected state and evidence
- **AND** PASS is withheld until the defect is repaired and the affected review is repeated

#### Scenario: Journey friction

- **WHEN** a user must decode a label, guess the next action, repeat known input, wait without
  clarity, or follow an avoidable extra step in the changed journey
- **THEN** the integration reviewer records a blocking finding with the concrete user impact
- **AND** the finding is repaired within the approved scope or returned to the user when it changes
  the approved UX

#### Scenario: Clean UI and journey audit

- **WHEN** the reviewer finds no concrete visual defect or avoidable journey friction in the changed
  scope
- **THEN** `reviews/integration-review.md` records that verdict with the inspected evidence
- **AND** PASS may proceed only when all other integration requirements are also met

#### Scenario: Reviewer reports, author repairs

- **WHEN** integration review returns a UI or journey finding
- **THEN** the read-only reviewer does not edit the implementation
- **AND** the author repairs the cause, and any code change invalidates the prior PASS for re-review

### Requirement: GIF-stage UI and journey audit before PR

During GIF recording and inspection of the saved recording, the author SHALL walk the approved
journey as a first-time user and audit UI precision, Don't Make Me Think clarity and avoidable
effort. Concrete UI defects or justified simplifications in the approved scope SHALL be repaired
before the final GIF and PR; affected checks and review SHALL rerun and the GIF SHALL be recorded
again from the final reviewed tree.

#### Scenario: Recording-time audit

- **WHEN** the author records the final GIF on the approved tree
- **THEN** the author inspects both the live journey and the saved recording for alignment, spacing,
  typography, control states, copy, feedback, steps, waits, handoffs and recovery
- **AND** the audit applies the Don't Make Me Think and product-consistency criteria, not only the
  approved-prototype comparison

#### Scenario: Fix before final GIF and PR

- **WHEN** the recording-time audit finds a concrete UI defect or a justified simplification inside
  the approved scope
- **THEN** the author fixes it, reruns affected checks, repeats integration review when code changed,
  and records a new final GIF from the reviewed tree
- **AND** the PR is not opened or updated with the earlier GIF or known defect

#### Scenario: No masking or stale recording

- **WHEN** the recorded path contains avoidable friction or a visible defect
- **THEN** the author MUST NOT hide it by editing out steps or attach a GIF from an earlier build
- **AND** the final PR GIF reflects the final reviewed implementation

#### Scenario: Open PR update

- **WHEN** an already-open PR receives a changed result or GIF
- **THEN** the same audit, repair, re-review and re-record rules apply before publishing the update

#### Scenario: Material UX change during the audit

- **WHEN** an improvement would materially change the approved journey, reference or UX
- **THEN** renewed user approval and spec review are required before applying it
- **AND** a fix that only restores the approved result does not require a new design cycle

#### Scenario: No visible behavior

- **WHEN** a change has no visible behavior and GIF evidence is not applicable
- **THEN** the delivery record states why GIF evidence is not applicable
- **AND** no recording-time UI audit is invented

### Requirement: Review findings and verdicts

A review SHALL return PASS or FINDINGS. Each finding SHALL name its location, concrete failure or contradiction, and required repair. A finding SHALL be classified as must-fix or optional. Finding labels MUST NOT be called blockers unless the defect itself is a user-only dependency.

#### Scenario: Must-fix conformance gap

- **WHEN** an approved requirement or scenario has no implementation or check evidence
- **THEN** the verdict is FINDINGS and the gap prevents PASS even when its severity is P1

#### Scenario: Optional style suggestion

- **WHEN** a reviewer proposes only a stylistic rewrite or optional simplification
- **THEN** the suggestion is recorded as optional and does not prevent PASS

#### Scenario: Review finding is work

- **WHEN** a reviewer returns a defect in code, tests, design, or verification
- **THEN** the finding is recorded as must-fix work and not as a user-only blocker

### Requirement: Must-fix finding scope

MUST-FIX findings cover contradiction of the request, approved goal, design, requirement, or scenario; a conformance gap; missing verification; a broken contract; or a data, security, or privacy risk. Conformance gaps are must-fix regardless of P0/P1 severity. Style and optional simplification comments MUST NOT be must-fix.

#### Scenario: Conformance gap is must-fix

- **WHEN** an approved requirement has no implementation or check evidence
- **THEN** the finding is must-fix and prevents PASS even when its severity is P1

#### Scenario: Style comment stays optional

- **WHEN** a reviewer proposes only a stylistic rewrite or optional simplification
- **THEN** the finding is optional and does not prevent PASS

#### Scenario: Broken contract is must-fix

- **WHEN** the reviewed change contradicts a pinned interface, approved value, or supported behavior contract
- **THEN** the finding is must-fix

### Requirement: Review repair and finding re-review

After FINDINGS the author SHALL repair the cause. A later reviewer SHALL receive changed inputs and prior findings and MUST NOT review unchanged inputs. Reuse the same reviewer context when supported; a fresh non-author session is acceptable. After two rounds of the same finding class, work SHALL return to design and involve the user only for a user-only decision. No cap grants PASS.

#### Scenario: Repair before re-review

- **WHEN** a review returns FINDINGS and the author repairs the cause
- **THEN** the same reviewer checks the repairs and prior findings, and no unchanged review is run

#### Scenario: Repeated same-class finding

- **WHEN** the same finding class survives two repair rounds
- **THEN** the plan or implementation returns to design rather than starting another identical round
- **AND** the user is involved only when the remaining decision needs the user's direct action, knowledge, or authority

#### Scenario: No PASS without repair

- **WHEN** the author asks for another review without changing the finding inputs
- **THEN** the prior FINDINGS remains authoritative and no new review round starts

### Requirement: Plan PR after Propose

For a change that enters Propose under this contract, after Propose completes the full plan and
Review records a current independent spec-review PASS, the workflow SHALL open a separate plan PR
before Apply. The plan PR SHALL target the current target branch, contain only the change's
planning artifacts, tracked approved references and review records, and include the change and
review links. It MUST NOT contain implementation code. Before opening or updating it, the task
SHALL refresh the planning branch from the current target branch, resolve conflicts, verify no
merge conflicts and rerun spec review if plan inputs changed. Merging the plan PR is the human
owner's task; agents MUST NOT merge it or enable auto-merge. Apply MUST NOT start until the plan PR
is merged; Apply then starts in a fresh implementation branch from the refreshed target branch.
Plan changes after PASS stale the review; plan changes after the plan PR merged require fresh PASS
and a new merged plan PR before Apply continues. A change already in Apply with an open PR before
this contract takes effect continues its in-flight delivery under the prior contract; the plan and
implementation PR gates apply to every change that starts Propose afterward.

#### Scenario: Plan PR opens only after spec-review PASS

- **WHEN** Propose has drafted the complete plan but no current independent spec-review PASS exists
- **THEN** no plan PR is opened and Apply stays closed

#### Scenario: Plan PR contains only the plan

- **WHEN** the plan PR is opened after current spec-review PASS
- **THEN** it contains proposal, design, delta specs, tasks, tracked approved references and review records, with no implementation code

#### Scenario: Owner merges plan PR before Apply

- **WHEN** the plan PR is open and reviewed by the owner
- **THEN** the agent does not merge it or enable auto-merge, and Apply waits until the owner has merged it and a fresh implementation branch is created from the refreshed target branch

#### Scenario: Plan change reopens review

- **WHEN** proposal, design, delta specs, tasks or tracked approved references change after spec-review PASS
- **THEN** the prior PASS is stale, the plan PR is updated or replaced, fresh PASS is required, and Apply waits for the updated plan PR to be merged

#### Scenario: Separate from the implementation PR

- **WHEN** implementation starts after the plan PR merge
- **THEN** the later implementation PR is a distinct PR that does not contain the unmerged plan commits

### Requirement: Delivery milestone record

The workflow SHALL keep `openspec/changes/<name>/reviews/delivery.json`, schema `1`, holding only
delivery facts: optional `planPr` and `implementationPr` (`url`, `state: open|merged`, required
hex `mergeCommit` when merged and forbidden when open), optional `release` (`state: released`,
optional `version`) and optional boolean `sync`. Archive state derives from the change folder.
`reviews/**` SHALL be excluded from plan and integration digests.

#### Scenario: Plan PR record

- **WHEN** the plan PR opens
- **THEN** `planPr` holds its non-empty URL and `state: open`

#### Scenario: Merged PR record

- **WHEN** a PR is confirmed merged
- **THEN** its state is `merged` and its required `mergeCommit` is a 7–40 character hexadecimal SHA

#### Scenario: Implementation PR record

- **WHEN** the implementation PR opens
- **THEN** `implementationPr` holds its URL and `state: open`

#### Scenario: Release and sync confirmation

- **WHEN** the release is published or delta specs are confirmed synced
- **THEN** the record holds `release: { state: "released", version? }` and/or `sync: true` only from
  those confirmed facts

#### Scenario: Archive is derived

- **WHEN** the change is archived into its dated archive folder
- **THEN** archive state comes from that folder and is never stored in the record

#### Scenario: Record excluded from review digests

- **WHEN** `reviews/delivery.json` is added or updated
- **THEN** the plan-input and implementation-input digests remain unchanged and existing review PASS
  records stay current

#### Scenario: Optional fields

- **WHEN** a delivery event has not happened yet
- **THEN** its record field is absent and the UI reports it as pending rather than false

### Requirement: Delivery record sequence validation

The workflow SHALL reject `reviews/delivery.json` as a whole when its JSON or schema is invalid,
it contains unknown fields, `mergeCommit` is present on an open PR, `implementationPr` exists
without a merged `planPr`, `release` or `sync: true` exists without a merged implementation PR, or
both PR URLs match unless both are merged. A rejected record SHALL grant no delivery milestone and
SHALL show a correction diagnostic naming the file and reason.

#### Scenario: Implementation PR before plan merge

- **WHEN** the record has an `implementationPr` and `planPr` is absent or `open`
- **THEN** the record is invalid and no milestone after Explore is granted

#### Scenario: Merge commit on open PR

- **WHEN** `planPr` or `implementationPr` is `open` and carries `mergeCommit`
- **THEN** the record is invalid

#### Scenario: Missing merge commit on merged PR

- **WHEN** `planPr` or `implementationPr` has `state: merged` and no `mergeCommit`
- **THEN** the record is invalid

#### Scenario: Release or sync before implementation merge

- **WHEN** `release` exists or `sync` is true while `implementationPr` is absent or not merged
- **THEN** the record is invalid

#### Scenario: Duplicate PR URLs

- **WHEN** plan and implementation PR URLs are equal while either state is not `merged`
- **THEN** the record is invalid; equal URLs are accepted only when both are `merged` for the
  documented in-flight single-PR migration

#### Scenario: Schema and unknown fields

- **WHEN** `schema` is not `1`, JSON is malformed, a state is unknown, `release.state` is not
  `released`, a hex commit is malformed, an unknown field appears or an existing file cannot be read
- **THEN** the record is invalid and the correction warning names the problem

#### Scenario: Invalid record keeps only local facts

- **WHEN** the record is invalid for an existing change
- **THEN** Explore stays done when Propose has started, active stage is Propose, task counts,
  review facts and the archived-folder fact remain visible as warnings, no later stage is done,
  Apply and Archive are closed, and Done-Done is false

#### Scenario: Valid sequence

- **WHEN** the record progresses plan PR open, plan PR merged, implementation PR open,
  implementation PR merged, release `released` and `sync: true`
- **THEN** every intermediate record is valid and maps to its milestone

#### Scenario: Missing record

- **WHEN** a change has no `reviews/delivery.json`
- **THEN** the read returns legacy mode, no delivery milestone is invented and Done-Done is not shown

### Requirement: Delivery facts are confirmed at handoffs

An agent SHALL write or update a delivery fact only at the matching handoff or after the owner
confirms the underlying event, and SHALL deliver the update by commit and push on the branch, PR
or records-only follow-up it belongs to. It MUST NOT infer merge, release or sync from branch name,
task count, version bump or local git alone, and MUST NOT merge, auto-merge, release, sync or
archive.

#### Scenario: Plan PR opened

- **WHEN** the plan-only PR opens after current spec-review PASS
- **THEN** the agent writes `planPr` open, commits and pushes it to the planning branch, verifies
  the PR head contains it, links the plan and review, and requests the owner's merge without
  merging

#### Scenario: Owner confirms plan merge

- **WHEN** the owner confirms the plan PR merged
- **THEN** on the implementation branch created from freshly fetched `origin/main` the agent updates
  `planPr` to `merged` with `url` and the confirmed `mergeCommit`, commits and pushes it, and only
  then starts Apply; before that confirmation Apply does not start

#### Scenario: Plan edited after merge

- **WHEN** plan inputs change after the recorded plan PR merge
- **THEN** a fresh spec PASS alone does not enable Apply; the agent opens an updated or new
  plan-only PR containing the changed plan, waits for the owner to merge it, records the updated
  `planPr.url` and `mergeCommit` on the implementation branch by commit and push, and only then
  resumes Apply; Review stays confirmed and Apply shows an updated-plan warning until then

#### Scenario: Implementation PR opened

- **WHEN** the implementation PR opens after Apply, Verify, gates and integration PASS
- **THEN** the agent writes `implementationPr` open, commits and pushes it to the implementation
  branch, verifies the PR head contains it, links the evidence and requests the owner's merge
  without merging

#### Scenario: Owner confirms implementation merge

- **WHEN** the owner confirms that the implementation PR merged and its merge commit is verified
- **THEN** the agent prepares a records-only follow-up branch from refreshed `origin/main`, updates
  `implementationPr` to `merged` with the confirmed merge commit, ticks the PR-merged task, commits
  and pushes, opens the records-only follow-up PR and requests the owner's merge without merging

#### Scenario: Release and sync confirmation

- **WHEN** the release is published or the synced delta specs and archive are confirmed by the owner
- **THEN** `release.state: released` and/or `sync: true` are recorded only from that confirmation;
  release state `not-required` is never accepted and never grants Done-Done

#### Scenario: No invented facts

- **WHEN** a PR is only opened or a branch, task count or version changed without owner
  confirmation of merge, release or sync
- **THEN** the record keeps the earlier state and never records a later fact

#### Scenario: Missing and invalid records

- **WHEN** the record is missing or fails validation
- **THEN** the workflow keeps legacy progress or shows the correction error respectively and never
  claims Done-Done

### Requirement: Archive completion command and third PR

On explicit `/openspec-archive-change <name>` after release verification, the agent SHALL prepare
one archive PR from fresh main. It verifies the merged implementation PR and release, closes only
evidenced closeout tasks, syncs delta specs, archives the change and writes final delivery facts.
It MUST NOT merge, auto-merge, push to main, tick unevidenced work or create duplicate PRs.

#### Scenario: Three-PR normal cycle

- **WHEN** a change completes propose, apply and archive after release verification
- **THEN** the owner gets PR #1 for the plan, PR #2 for implementation and PR #3 for completion
- **AND** no records-only PR or manual panel Archive click is required
- **AND** additional PRs are allowed only for real additional review, defect or out-of-plan work

#### Scenario: Archive invocation is owner confirmation

- **WHEN** the owner invokes `/openspec-archive-change <name>`
- **THEN** the invocation confirms that the implementation PR was merged and the release was
  published and verified
- **AND** the agent verifies the merge commit and confirmed release version before preparing
  delivery facts
- **AND** it stops without changing main when the merge or release cannot be verified

#### Scenario: Evidence-backed task closure

- **WHEN** tasks remain unchecked at archive invocation
- **THEN** the agent checks only closeout tasks whose completion is evidenced by the verified merge
  or confirmed release
- **AND** it stops and names the task when any implementation, review or verification task is
  incomplete or lacks evidence, without ticking it or archiving the change

#### Scenario: Sync validation and archive collision

- **WHEN** every delta applies cleanly to main specs and validates
- **THEN** the archive PR contains the synchronized main specs and updated checked tasks
- **AND** when a delta conflicts with accepted requirements, validation fails, or the archive target
  already exists, the agent stops without changing main and preserves the prepared branch

#### Scenario: Archive PR contents and final confirmation

- **WHEN** archive preflight passes
- **THEN** the archive PR contains `delivery.json` with `implementationPr` merged and its verified
  merge commit, `release` released, `sync: true`, synchronized main specs, checked closeout tasks
  with evidence, and the change moved under `openspec/changes/archive/`
- **AND** the agent does not merge the PR; the owner merges it
- **AND** main shows Done-Done only after the archive PR merges, while before merge main keeps
  the previous committed state

#### Scenario: No self-recorded PR merge

- **WHEN** the archive PR is prepared
- **THEN** delivery schema 1 remains unchanged with no third-PR field and no post-merge PR is
  created
- **AND** the final confirmation in main is the presence of the archived change with final
  delivery facts and all tasks checked
- **AND** a prepared archive branch may display final state before merge while main remains
  authoritative

#### Scenario: Idempotent retry and recovery

- **WHEN** the command is repeated after a partial failure, a failed push or a failed PR creation,
  including after the change folder was already moved on the archive branch
- **THEN** the agent resumes or reuses the existing archive branch or PR, verifies its final facts
  and validation, pushes or updates it and reopens a closed PR when possible without creating a
  duplicate
- **AND** when the change is already archived in fresh `origin/main`, it reports completion
  without creating another PR

#### Scenario: Unmerged archive branch is not completion

- **WHEN** the change is archived only on a prepared branch or unmerged archive PR and fresh
  `origin/main` still has the active change
- **THEN** the agent does not report the change as completed in main and resumes that branch or PR
- **AND** only the archive present in fresh `origin/main` counts as final completion

#### Scenario: Failure or cancel leaves main unchanged

- **WHEN** validation or PR creation fails or the archive PR is closed without merge
- **THEN** main is unchanged and the change remains active
- **AND** the owner can repeat `/openspec-archive-change <name>` without data loss

### Requirement: Archive command binding and managed-write scope

The review gate SHALL recognize `/openspec-archive-change <name>` and bind an active named change
without widening managed writes. Archive preparation SHALL run on a fresh branch or worktree and
MUST NOT receive reviewer routing or require new implementation reviews for its documentation-only
PR.

#### Scenario: Explicit archive command binds the change

- **WHEN** a user or model invokes `/openspec-archive-change add-auth`
- **THEN** the review gate binds the session to the active change `add-auth` and marks the session
  as an OpenSpec workflow session

#### Scenario: Managed writes keep existing safeguards

- **WHEN** archive preparation edits specs, the change directory or review records
- **THEN** writes inside the change or review directories remain allowed and writes outside them
  require the existing current spec-review PASS, merged plan PR and current plan digest
- **AND** the archive change does not widen managed-write permissions for any session

#### Scenario: Archive is not a reviewer workflow

- **WHEN** the archive skill guidance is delivered
- **THEN** it carries no generated reviewer-routing block and grants no reviewer role

#### Scenario: Fresh archive branch

- **WHEN** archive preparation starts
- **THEN** the agent works on a separate branch or worktree from fresh `origin/main`
- **AND** when an unmerged archive branch or PR already exists, it resumes that branch or PR
  instead of creating a duplicate
- **AND** main remains untouched until the owner merges the archive PR

#### Scenario: Binding after an archive move

- **WHEN** archive move removes the active change directory from the working branch
- **THEN** clearing the session's active-change binding is expected and does not mark the change
  complete
- **AND** a repeat of the command checks fresh `origin/main` for final completion and otherwise
  resumes the prepared archive branch/PR by branch and PR state

#### Scenario: Documentation-only archive PR needs no new implementation review

- **WHEN** the archive PR contains only synchronized specs, archived change artifacts, checked
  closeout tasks and final delivery facts
- **THEN** no new lane or integration review is required
- **AND** the PR records `openspec validate --specs` and change validation results for owner review
