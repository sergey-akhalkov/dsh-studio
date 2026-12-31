# openspec-delivery-flow Specification

## Purpose
Defines the single plugin-owned OpenSpec execution contract: independent spec, lane and integration review, durable review records, conformance, TDD, worktree and lane rules, GIF evidence, PR finalization, and source-of-truth guards.

## Requirements

### Requirement: Single plugin-owned delivery guidance

The OpenSpec guidance bundle SHALL ship one generic execution policy as
`assets/guidance/delivery-guidance.md`, appended to the loaded bodies of the official
`openspec-propose`, `openspec-update-change` and `openspec-apply-change` skills. It SHALL be the
only packaged source for generic scope, review, task-shape, worktree, delivery and PR rules;
`openspec/config.yaml` MUST NOT duplicate them, and the guidance MUST NOT reference removed
Workflows services.

#### Scenario: Loaded skills receive the policy

- **WHEN** the model or user loads `openspec-propose`, `openspec-update-change` or
  `openspec-apply-change`
- **THEN** the loaded body contains the plugin-owned delivery guidance after the upstream body and
  before the adapter note

#### Scenario: Explore stays separate

- **WHEN** the model loads `openspec-explore`
- **THEN** it receives the plugin-owned Explore collaboration guidance appended to the loaded body,
  not the Propose/Update/Apply delivery guidance

#### Scenario: Repository config carries facts only

- **WHEN** the repository's `openspec/config.yaml` contains language, repository rules or issue
  conventions
- **THEN** it does not contain the Explore collaboration or delivery-policy markers owned by the
  OpenSpec plugin

### Requirement: Independent model authoring and review

The lead SHALL author or repair proposal, design, delta specs and tasks unless the user names
another author. The reviewer of any plan, lane or integration unit SHALL be a fresh non-author
session. Codex MAY research or review, but MUST NOT review a plan it authored. Before any Codex
call the lead SHALL redact credentials, tokens, keys and secret values.

#### Scenario: Lead author and Codex reviewer

- **WHEN** the lead authors a proposal and the plan is ready for model review
- **THEN** a fresh read-only Codex session reviews the committed artifacts and returns the verdict

#### Scenario: Codex authored the plan

- **WHEN** Codex authored the plan
- **THEN** the reviewer is the lead or another fresh non-author context, never the authoring Codex
  session

#### Scenario: Secret in the reviewed request

- **WHEN** the request or evidence contains a credential or secret
- **THEN** the outgoing Codex prompt replaces it with a synthetic marker and the lead names the
  redacted category without revealing its value

### Requirement: Spec review precedes the human handoff

`openspec-propose` SHALL obtain an independent model spec-review PASS before presenting the plan
to the user as ready. `openspec-update-change` SHALL invalidate the PASS on material content edits
and obtain a new review. `openspec-apply-change` MUST refuse code edits while the record is
missing, stale or not a PASS.

#### Scenario: Plan reaches the user only after PASS

- **WHEN** `openspec-propose` finishes the artifacts and the spec review returns PASS
- **THEN** the plan is presented to the user with the reviewed commit and review record

#### Scenario: Plan edit after PASS

- **WHEN** proposal, design, delta specs or tasks change after a spec-review PASS
- **THEN** the prior PASS is stale, `update` requests a new spec review, and `apply` refuses to edit
  code until the new PASS is recorded

#### Scenario: Checkbox-only progress does not stale the plan

- **WHEN** only task checkbox state, review records or delivery evidence change after a spec PASS
- **THEN** the spec-review PASS remains current for the purpose of the implementation gate

#### Scenario: Spec-less change

- **WHEN** a change declares `skip_specs: true`
- **THEN** the reviewer still reviews proposal, design and tasks as a complete plan

#### Scenario: Review criteria

- **WHEN** the reviewer checks a plan
- **THEN** it checks outcome and non-goals, observable requirements and failure paths,
  traceability, interfaces and values, lane shape, final conformance and review tasks, and relevant
  data, security, compatibility and migration risks

#### Scenario: No runtime reproduction required

- **WHEN** the reviewed behavior does not exist yet
- **THEN** the spec reviewer judges feasibility from the artifacts and existing contracts without
  requiring a runtime reproduction

### Requirement: Blocking review findings

A review SHALL return PASS or blocking findings that name the location, concrete failure or
contradiction, and required repair. Findings block on contradiction of the request, approved goal,
design, requirement or scenario, conformance gap, missing verification, broken contract, or
data, security or privacy risk. Conformance gaps block regardless of P0/P1 severity. Style and
optional simplification comments MUST NOT block.

#### Scenario: Blocking conformance gap

- **WHEN** an approved requirement or scenario has no implementation or check evidence
- **THEN** the verdict is FINDINGS and the gap blocks PASS even when its severity is P1

#### Scenario: Optional style suggestion

- **WHEN** a reviewer proposes only a stylistic rewrite or optional simplification
- **THEN** the suggestion is recorded as non-blocking and does not prevent PASS

### Requirement: Review repair and re-review loop

After a blocking verdict the author SHALL repair the cause. A later reviewer SHALL receive the
changed inputs and prior finding inventory and MUST NOT review unchanged inputs again. Reusing the
same reviewer context is preferred when supported; a fresh non-author session is acceptable. After
two rounds of the same blocker class, the work SHALL return to design or the user. No review cap
grants PASS.

#### Scenario: Repair before re-review

- **WHEN** a review returns FINDINGS and the author repairs the cause
- **THEN** the same reviewer checks the repairs and prior findings, and no unchanged review is run

#### Scenario: Repeated same-class blocker

- **WHEN** the same blocker class survives two repair rounds
- **THEN** the plan or implementation returns to design or the user rather than starting another
  identical round

#### Scenario: No PASS without repair

- **WHEN** the author asks for another review without changing the blocking inputs
- **THEN** the prior FINDINGS remains authoritative and no new review round starts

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
`openspec/changes/<name>/reviews/`: `spec-review.md`, `lane-<N>.md` and
`integration-review.md`. Each SHALL name reviewer, session, reviewed commit, verdict, findings
and closure. Missing, non-PASS or stale records stop the next gate; checkbox state, review
records and delivery evidence do not stale a record. Workflows records MUST NOT be used.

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

- **WHEN** only task checkboxes, a review record or delivery evidence changed after the reviewed
  commit
- **THEN** the record stays current for its gate

### Requirement: Final serial task group and conformance

The final serial task group SHALL end with conformance, full-gate, integration-review, conditional motion-evidence and PR tasks. The conformance task SHALL map every delta requirement and scenario, proposal goal and design decision to concrete code and test/check evidence. It MUST be complete before integration review.

#### Scenario: All lanes ready

- **WHEN** all implementation tasks and lane reviews are complete on the merged tree
- **THEN** conformance, full gate, integration review, motion-evidence and PR tasks run in the final serial group

#### Scenario: Conformance coverage

- **WHEN** the conformance task is checked
- **THEN** every requirement, scenario, proposal goal and design decision has code and test/check evidence

### Requirement: Integration review before PR

Integration review SHALL run on the combined tree after all lane reviews pass, lanes merge and the full gate passes. It SHALL return `met` or `gap` evidence for every requirement and scenario; any gap, missing row or proposal/design contradiction blocks PASS. The first round SHALL be full; later rounds SHALL focus on changed inputs and prior findings. New code, merges or base updates invalidate PASS; checkbox state, review records and motion-evidence bookkeeping do not. No code changes follow a PASS before PR.

#### Scenario: Integration gate

- **WHEN** all tasks, lane reviews and the full integrated gate are green
- **THEN** an independent reviewer checks the combined tree and returns the complete conformance verdict

#### Scenario: Conformance gap

- **WHEN** any requirement or scenario lacks `met` evidence
- **THEN** integration review returns FINDINGS and the PR task cannot close

#### Scenario: Code changes after PASS

- **WHEN** code changes after a recorded integration PASS
- **THEN** the PASS is stale and must be re-obtained before the PR is opened

### Requirement: TDD and executable task shape

Each behavior-changing implementation task SHALL state the failing test first, expected RED,
minimal implementation and verification command with expected result. Bug tasks SHALL name a
regression of the original trigger. Refactoring tasks SHALL keep tests green; non-behavioral tasks
SHALL name a lint, build or schema check. Separate test or commit checkboxes MUST NOT be required.

#### Scenario: Behavior task

- **WHEN** a task adds or changes behavior
- **THEN** its text names the failing test first, the expected RED and the post-fix verification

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

The PR task SHALL open the PR after integration PASS and motion-evidence preparation, include the change link, review records, checks, motion evidence and deferred findings, and keep the worktree. Before opening or updating it, the task SHALL refresh the branch from the current target branch, resolve conflicts, rerun required checks when code or base changed, and verify no merge conflicts. Every change's final `tasks.md` group SHALL include that refresh and check. Merge, spec sync and archive stay separate.

#### Scenario: PR review

- **WHEN** the PR is opened
- **THEN** the human reviewer can see the change link, review records, checks, motion evidence and deferred non-blocking findings, and the worktree remains available

#### Scenario: Merge is separate

- **WHEN** the PR is open and reviewed
- **THEN** no merge, spec sync or archive has been performed by the PR task

#### Scenario: Branch refreshed before PR

- **WHEN** the PR is opened or updated after the target branch advanced
- **THEN** the working branch contains the current target branch, conflicts are resolved, required checks are rerun when code or the base changed, and the PR is mergeable with no merge conflicts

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
