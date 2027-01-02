# Spec Delta

## REMOVED Requirements

### Requirement: Audit change contract
**Reason**: Replaced by the refactoring candidate issue and versioned HTML rationale under the shared retro artifact model; a separate read-only `audit-*` OpenSpec change would duplicate the candidate record and approval gate.
**Migration**: See `Refactoring candidate record` and the refactoring lane in the `session-retro` delta spec. Existing archived `audit-*` changes remain historical records.

## MODIFIED Requirements

### Requirement: Opt-in packaged method
The setup SHALL ship the refactoring method as an opt-in `refactoring` skill and a lane in the session-retro run, both delivered by `@dsh-studio/plugin-session-retro`. It MUST NOT ship a separate `@dsh-studio/plugin-refactoring` package, bundle row, dependency or vendored copy. Registration MUST add no always-on prompt, automatic work, Client surface or runtime dependency.

#### Scenario: Catalog only
- **WHEN** the retro plugin is enabled and the skill is not invoked
- **THEN** the skill catalog lists `refactoring` and the full skill body is absent from the assembled prompt

#### Scenario: Explicit invocation
- **WHEN** the user or the model invokes `refactoring`
- **THEN** the method body loads from the packaged assets and uses the same refactoring lane, assets and state as the retro run; if a RetroRun is active it resumes that lane without starting a parallel run

#### Scenario: Disabled row
- **WHEN** the retro bundle row is disabled
- **THEN** both `session-retro` and `refactoring` skills are absent from the catalog

#### Scenario: Registration stays idle
- **WHEN** the retro row is enabled and no run or skill invocation has started
- **THEN** registration and enablement create no automation task, scan, edit, tracker call or publication

#### Scenario: Single plugin delivery
- **WHEN** setup manifests, workspace references, generated links or vendored packages are inspected
- **THEN** the refactoring method is delivered only by the retro plugin and no separate refactoring plugin bundle, row or dependency exists

### Requirement: Evidence-based audit
Before a refactor, the read-only audit phase SHALL record the project profile, baseline evidence and ROI register in local refactoring technical state and present the selected candidate through the issue and versioned HTML rationale. Every candidate path MUST carry the nine factor values, its score and an evidence reference. The audit MUST examine available host review history: fresh reproductions support D and the structural decision they expose supports A.

#### Scenario: Ranked register
- **WHEN** the audit runs
- **THEN** every candidate path has H, C, D, A, M, B, E, R, F values, a score and evidence references in local state or the candidate rationale

#### Scenario: Missing evidence
- **WHEN** a candidate's factor value has no evidence
- **THEN** the value is not accepted and the candidate is not eligible for selection

#### Scenario: No justified path
- **WHEN** no candidate has a justified gap
- **THEN** the method records that no refactor is needed in local state and creates no candidate issue or refactor Change

#### Scenario: Review history supports the factor values
- **WHEN** fresh reproductions reopen a P0 class across rounds in one area
- **THEN** the auditor cites the reproductions as evidence for D and the structural decision they expose when using them as evidence for A

#### Scenario: Review evidence is incomplete
- **WHEN** review history is unavailable or the records cannot establish the round, area, class or fresh reproduction
- **THEN** the auditor records the evidence gap, excludes the unsupported rounds from the count and continues with other available sources

#### Scenario: No audit change or per-candidate ledger
- **WHEN** the audit completes with a justified candidate
- **THEN** raw evidence and history stay in local refactoring state, the candidate issue and HTML rationale carry the public record, and no `audit-*` OpenSpec change or per-candidate `findings/P-*.md` ledger is created

### Requirement: ROI selection and overrides
The method SHALL select the highest-ROI eligible path. A hard override MUST outrank the score and MUST be exempt from repeat exclusion: an active P0/P1 defect or incident, a security or data risk, a critical contract contradiction, or fresh reproductions reopening the same P0 class in the same area in three or more distinct review rounds. Each reproduction MUST trace the failure to the same structural decision. A threshold set by the host project's non-convergence policy MUST take precedence.

#### Scenario: Highest ROI
- **WHEN** several candidates are eligible and no hard override exists
- **THEN** the highest-ROI candidate is selected and the rejected candidates are recorded

#### Scenario: Hard override
- **WHEN** an active P0/P1, a security or data risk, or a critical contract contradiction exists
- **THEN** that path is selected before score-based candidates

#### Scenario: Previous area excluded
- **WHEN** the top-scored path is the previous cycle's area and no hard override applies
- **THEN** the next eligible path is selected

#### Scenario: WIP limit
- **WHEN** a refactoring candidate awaits a decision or an accepted refactor Change is active
- **THEN** no new audit starts

#### Scenario: Third qualifying round in the previous area
- **WHEN** the host policy supplies no threshold and a fresh reproduction reopens the same P0 class in the same area in each of three distinct review rounds, with all three reproductions tracing the failure to the same structural decision
- **THEN** the auditor records a hard override and presents that path for approval ahead of higher-scoring candidates, even if it was the previous cycle's area

#### Scenario: Host policy sets a four-round threshold
- **WHEN** the host policy requires four qualifying rounds and only three qualify
- **THEN** ordinary selection applies, including any independently justified hard override
- **AND** a fourth distinct round triggers the review-round override when its fresh reproduction reopens that class in that area through the same structural decision

#### Scenario: Duplicate reports and multiple findings in one round
- **WHEN** one reproduction is reported repeatedly or several findings are recorded in a single round for one area and class
- **THEN** repeat reports add no qualifying round and each round with a fresh reproduction tied to the same structural decision counts once
- **AND** two qualifying rounds under the default threshold leave ordinary selection in effect, including any independently justified hard override

#### Scenario: Findings span classes or areas
- **WHEN** the findings reach the effective threshold only by combining different P0 classes or different areas
- **THEN** the auditor evaluates each area and class separately and applies ordinary selection to each path, including any independently justified hard override

#### Scenario: Same area and label with independent causes
- **WHEN** three distinct rounds under the default policy report lost records labeled `state-persistence` in one storage module, and the fresh reproductions trace the losses to three independent causes (a migration error, a write to the wrong path, and a stale-copy overwrite)
- **THEN** each cause has one qualifying round, so none reaches the three-round threshold and ordinary selection applies, including any independently justified hard override

### Requirement: Safety-net approval gate
The method SHALL present the safety-net proofs to the user and MUST NOT edit production code until the user approves the net. The decision MUST be recorded in the candidate issue/state and the Change record outside review-admission planning inputs.

#### Scenario: Approval
- **WHEN** the user approves the safety net
- **THEN** the refactor steps may start and the decision is recorded

#### Scenario: Refusal
- **WHEN** the user refuses the net
- **THEN** no production edit starts and the missing proof is recorded

#### Scenario: Pending
- **WHEN** the user has not decided
- **THEN** the refactor waits

### Requirement: Knowledge and state continuity
At close, the method SHALL update the local refactoring state used by the next audit and write a local Hindsight digest when Hindsight is available. The next audit MUST read the latest project profile, ROI register, previous cycle decisions, accepted Change and ratchet facts, and the digest before scoring candidates.

#### Scenario: Next input
- **WHEN** a new audit starts
- **THEN** it reads the latest local refactoring state, candidate/Change decision records and digest

#### Scenario: Digest
- **WHEN** local Hindsight is available
- **THEN** the close writes a declarative local digest of invariants, oracles, traps and confirmed or refuted risks; when unavailable it records the gap

#### Scenario: No report-only
- **WHEN** a cycle ends
- **THEN** it updates local state and leaves the candidate issue and, when accepted, the refactor Change, or records the no-path decision; a standalone report is not the only output

## ADDED Requirements

### Requirement: Shared WIP admission
Before starting an audit, a PC SHALL atomically create a repository-scoped WIP claim ref in the canonical target repository after inventory. At most one active pipeline MAY exist per repository; only its holder MAY audit or advance the lane. Claims MUST compare-and-swap. Only the owner MAY transfer a lost claim after the holder stops and pending intents resolve. An active candidate/Change without a claim MUST still block admission.

#### Scenario: Two PCs audit the same repository
- **WHEN** two PCs both see no active refactoring pipeline and try to start audits for different candidates
- **THEN** exactly one atomic WIP ref creation succeeds, only that PC audits or publishes a candidate, and the other records a WIP wait

#### Scenario: Holder stops before publishing
- **WHEN** the owner confirms the audit holder stopped and resolves pending writes
- **THEN** a reassigned holder resumes the same audit state without starting a competing audit or duplicate candidate

#### Scenario: Active issue exists without a WIP ref
- **WHEN** a candidate issue awaits a decision or a refactor Change is active but the WIP ref is missing
- **THEN** admission still blocks a new audit until the state is reconciled

### Requirement: Plugin migration and disabled override
Setup migration from the removed refactoring plugin SHALL distinguish standalone and full-setup profiles. A standalone profile replaces the old plugin dependency/selection with the retro bundle; a full setup profile receives the retro row from the setup patch and vendored files without an individual retro bundle selection, and removes a duplicate standalone refactoring selection. Migration MUST be idempotent and MUST preserve an explicit profile override disabling the retro row.

#### Scenario: Standalone profile migrates
- **WHEN** a standalone profile selects `@dsh-studio/plugin-refactoring`
- **THEN** migration replaces it with `@dsh-studio/plugin-session-retro`, removes the old package dependency/selection and makes the refactoring skill available from the retro plugin

#### Scenario: Full setup profile migrates
- **WHEN** a profile selects `@dsh-studio/setup`
- **THEN** the updated setup provides the retro row from the meta-bundle without adding an individual retro bundle selection, and any standalone refactoring selection is removed

#### Scenario: Migration runs twice
- **WHEN** the same migration runs again
- **THEN** the profile remains unchanged, with no duplicate selections or dependency

#### Scenario: Owner explicitly disabled retro
- **WHEN** the profile has an explicit override disabling `dsh-studio-session-retro`
- **THEN** migration preserves that override and does not silently enable the row

### Requirement: Refactoring candidate record
When an audit selects a justified path, the method SHALL publish one self-contained refactoring candidate issue and a versioned HTML rationale. It MUST NOT create an `audit-*` change or per-candidate ledger files. The issue SHALL record the ROI register summary, selected path, rejected candidates, target, risk, safety-net plan and gate 1 decision; for a review-round override it MUST also record the effective threshold/source, qualifying rounds and structural class-removal target.

#### Scenario: Candidate created
- **WHEN** the audit selects a justified path and WIP allows it
- **THEN** after verified Codex formation/RCA and selection review for that revision, one `proposed` candidate issue with `kind: refactoring`, `retro`, `openspec-explore-review`, exactly one `retro:status-proposed`, theme/confidence labels, status card and state fields is published without creating a Change or editing production code

#### Scenario: Owner replaces the path before approval
- **WHEN** the owner chooses another ranked candidate before accepting the path
- **THEN** the designated writer updates the same canonical issue and versioned rationale with the chosen path and overridden score, creating no duplicate candidate issue or audit change

#### Scenario: Path approval starts the Change
- **WHEN** the owner approves the path
- **THEN** the issue records gate 1 acceptance and only then may the conditional standard Change for exactly one path be created or linked

#### Scenario: Audit phase closes while issue stays active
- **WHEN** the accepted refactor Change exists or the owner rejects the path and no justified alternate remains
- **THEN** the local audit phase closes and local refactoring state is updated without an `audit-*` change, while a `proposed` candidate issue leaves proposed state only by the lifecycle: accepted path moves to `accepted`/`implementing` and stays open until the refactor result; rejection records `rejected`

#### Scenario: Change exists but gate 2 is pending
- **WHEN** the refactor Change was created after path approval but safety-net approval is still pending, with no higher-priority safety hold, state conflict, explicit pause or unverified rollback
- **THEN** the candidate issue stays open, its status label/card show accepted/implementing and `Тестируется на бою: нет`, gate 2 prevents production edits, and the issue is not closed merely because the Change exists; with a higher-priority blocker the label/card show paused/`приостановлено` instead

#### Scenario: Review-round evidence is available at path approval
- **WHEN** the auditor proposes a path under the review-round override
- **THEN** the candidate issue/rationale cites the source findings, records the area, P0 class, qualifying rounds and structural decision, and explains the effective threshold, its source and the selection decision before approval

### Requirement: Refactoring evidence and planning boundary
The accepted Change SHALL hold the target structure, class-removal target, Mikado graph, step plan, safety-net plan, verification contract and ratchet. Safety-net proofs, verification results, gate decisions and class-removal evidence MUST be recorded in the issue, local refactoring state or versioned HTML evidence, not by changing approved Change planning inputs. Any planning-input change SHALL pass fresh independent spec review and an owner-approved updated plan.

#### Scenario: Proof results arrive
- **WHEN** safety-net proofs or verification evidence are recorded
- **THEN** they are appended to the issue/local state or HTML evidence and the approved Change planning digest stays unchanged

#### Scenario: End-to-end candidate lifecycle
- **WHEN** a refactoring candidate moves through path approval, Change creation, safety-net gate 2, implementation, verification and close
- **THEN** its issue stays open through implementation and closes only at the final result by its designated writer or owner, with `Refs #N` for its entire lifetime, a visible final outcome/reason and no audit or per-candidate ledger files; CI/release/merge/archive never close it

#### Scenario: Gate 2 is decided
- **WHEN** the owner approves or refuses the safety net
- **THEN** the decision is recorded in the issue/state and Change task evidence, and production edits remain blocked on refusal or pending decision

#### Scenario: Refactor plan changes
- **WHEN** the target structure, step plan, safety-net contract, verification contract or ratchet changes after approval
- **THEN** the Change receives a fresh independent spec review and owner-approved updated plan before apply or further implementation
