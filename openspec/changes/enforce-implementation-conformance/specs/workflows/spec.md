## ADDED Requirements

### Requirement: Plan review requires the final conformance task

The shipped whole-spec review SHALL report a blocking P0 `plan-shape` finding when the plan lacks
a final serial task that checks the delivered implementation against proposal goals, design
decisions, and every delta-spec requirement and scenario with code and test/check evidence and
discrepancy repair.

#### Scenario: Missing final task blocks PASS

- **WHEN** a change plan has no final task that checks the delivered implementation against the
  approved change
- **THEN** the whole-spec review reports a P0 `plan-shape` finding and does not return `PASS`

#### Scenario: Inadequate final task blocks PASS

- **WHEN** the task omits proposal or design commitments, a requirement or scenario, concrete code
  and test/check evidence, or repair of discovered discrepancies
- **THEN** the whole-spec review reports a P0 `plan-shape` finding naming the omitted element

#### Scenario: Adequate final task is accepted

- **WHEN** the final serial task covers proposal goals, design decisions, every delta-spec
  requirement and scenario, code and test/check evidence, and repair of discrepancies
- **THEN** the whole-spec review raises no missing-task finding for that plan

### Requirement: Integration review conformance ledger

Integration review SHALL return a conformance row for every requirement and scenario in the
change's delta specs, each with a stable ID built from capability path, requirement key, and
scenario key, `met` or `gap` status, and non-empty evidence naming implementation and a test or
check. Missing, duplicate, unknown, or evidence-free rows MUST invalidate the verdict; a change
with `skip_specs: true` keeps the existing review without delta-spec rows.

#### Scenario: Complete ledger is valid

- **WHEN** every expected requirement and scenario appears exactly once with a status and
  non-empty implementation plus test/check evidence
- **THEN** the conformance ledger is accepted for verdict evaluation

#### Scenario: Missing, duplicate, or unknown row invalidates the verdict

- **WHEN** a returned ledger omits an expected ID, repeats an ID, or names an unknown ID
- **THEN** the verdict is invalid output and no `PASS` is written

#### Scenario: Evidence is required

- **WHEN** a conformance row has missing or empty evidence
- **THEN** the verdict is invalid output and no `PASS` is written

#### Scenario: Duplicate full key fails closed

- **WHEN** two requirements or two scenarios under the same requirement share the same normalized
  key in one capability
- **THEN** the expected conformance set is invalid and the review cannot publish `PASS` until the
  plan headings are unique

#### Scenario: Spec-less change keeps existing review

- **WHEN** the change sets `skip_specs: true` and has no delta spec
- **THEN** integration review requires no delta-spec rows

### Requirement: Conformance gaps block PASS

A demonstrated failure of an approved proposal goal, design decision, or delta-spec requirement or
scenario SHALL be a blocking conformance gap and force `FINDINGS`, even when its general defect
severity would be P1. General P1 observations outside approved change commitments remain
non-blocking and may accompany `PASS`.

#### Scenario: P1 conformance gap blocks

- **WHEN** the implementation contradicts an approved requirement or scenario and the reviewer
  records it as a `gap` with general severity P1
- **THEN** the verdict must be `FINDINGS`, never `PASS`

#### Scenario: Proposal or design contradiction blocks

- **WHEN** the delivered behavior contradicts an approved proposal goal or design decision
- **THEN** the reviewer records a blocking conformance gap and returns `FINDINGS` even if the
  general severity would be P1

#### Scenario: Unrelated P1 remains non-blocking

- **WHEN** every conformance row is `met`, no P0 remains, and the only observation is a P1 defect
  outside approved change commitments
- **THEN** `PASS` may retain that P1 observation

### Requirement: Focused integration preserves complete conformance coverage

A focused integration re-review SHALL include the prior conformance ledger in its prompt and
SHALL require the new verdict to carry the complete current ledger. Rows affected by the reviewed
change MUST be re-verified against the current tree; unaffected rows MAY retain prior evidence; a
dropped row MUST NOT permit `PASS`.

#### Scenario: Focused verdict carries every row

- **WHEN** a focused integration round reviews a diff affecting some conformance rows
- **THEN** its verdict includes every current expected ID, re-verifies affected rows, and may
  reuse prior evidence for unaffected rows

#### Scenario: Dropped row is rejected

- **WHEN** a focused verdict omits any expected conformance row
- **THEN** the verdict is invalid output and no `PASS` is written

#### Scenario: Changed plan selects a full round

- **WHEN** the frozen plan changes so the expected conformance IDs differ from the prior round
- **THEN** the integration review runs full rather than focused and requires the complete new
  ledger

### Requirement: Archive requires current complete conformance

For a complete, non-empty plan, the agent archive SHALL refuse unless the current integration
`PASS` contains an all-`met` conformance ledger bound to the current plan and worktree. The
refusal MUST NOT depend on `openspec/review-approval.json`; an old integration record without the
ledger MUST be refused with the fresh-review remedy. The explicit user-click archive remains the
override.

#### Scenario: No project marker still refuses

- **WHEN** the workspace has no `openspec/review-approval.json` and the complete plan lacks a
  current all-`met` integration conformance `PASS`
- **THEN** the agent archive is refused and names the fresh integration-review action

#### Scenario: Old integration record needs a fresh review

- **WHEN** an active change has a current integration `PASS` that predates the conformance ledger
- **THEN** the agent archive is refused until a fresh integration review publishes the complete
  ledger

#### Scenario: Current complete ledger satisfies this gate

- **WHEN** the current integration `PASS` carries every expected ID as `met` with the current plan
  and worktree digest
- **THEN** this conformance archive gate does not refuse the archive

#### Scenario: User click remains the explicit override

- **WHEN** the user clicks archive while integration conformance evidence is stale or incomplete
- **THEN** the existing click authorization remains the explicit human override

#### Scenario: Archived history is untouched

- **WHEN** a change was archived before this change is installed
- **THEN** its archived files and old review records are neither rewritten nor invalidated

## MODIFIED Requirements

### Requirement: Review verdict contract

A review SHALL compute the scope digest, run the resolved reviewer with the bundled instruction
and change, task, and digest context, and accept one fenced JSON verdict echoing that digest.
The reviewer SHALL return `FINDINGS` for any reproducible in-envelope P0 or any blocking
conformance gap and `PASS` otherwise, listing remaining non-blocking P1 observations in either
case. The engine SHALL validate focused confirmations and conformance coverage, reject a `PASS`
containing a P0 or a conformance gap, treat missing or malformed conformance coverage as invalid
output, and never convert `FINDINGS` or `ERROR` into approval.

#### Scenario: Passing review

- **WHEN** the reviewer returns zero P0/P1 findings, complete all-`met` conformance coverage where
  required, and the matching digest in the reviewing session
- **THEN** the engine writes a `PASS` record carrying the reviewing session and settles the step from it

#### Scenario: Findings

- **WHEN** the reviewer reproduces at least one in-envelope P0 or records at least one blocking
  conformance gap
- **THEN** the engine writes a `FINDINGS` record and reports every blocking P0 and conformance gap with evidence and fix
- **AND** the record retains any additional non-blocking P1 observations and the unit remains unapproved

#### Scenario: Malformed verdict

- **WHEN** the reviewer returns no single matching verdict, an invalid severity, incomplete or
  malformed conformance coverage, or prose only
- **THEN** an `ERROR` record is written, no `PASS` exists, and the run names the failure and the next action

#### Scenario: Matching verdict is reused

- **WHEN** the unit's record already holds a `PASS`, `FINDINGS`, or terminal `ERROR` at the current digest
- **THEN** that verdict is reused and no second reviewer starts for the same snapshot

#### Scenario: Scheduled observations remain visible

- **WHEN** a full spec, task, section, or integration review identifies only non-blocking P1
  observations outside approved-change conformance gaps and has all-`met` coverage where required
- **THEN** the reviewer returns `PASS` and lists those observations with their evidence and fixes
- **AND** the engine retains them in the local record and settles the review step without another round
- **AND** any committed portable task approval retains its existing empty findings array

#### Scenario: A claimed PASS contains a P0

- **WHEN** a reviewer returns `PASS` with a P0 finding or an unresolved conformance gap
- **THEN** the engine rejects the verdict as invalid output and writes no `PASS`

#### Scenario: The verdict record preserves its review context

- **WHEN** the engine publishes a valid review verdict
- **THEN** it atomically writes the definition, scope, task ID when task-scoped, digest, verdict, findings, and integration conformance coverage, reviewer identity, time, and reviewing session

#### Scenario: A stale whole-scope record cannot approve current inputs

- **WHEN** a whole-scope record binds a digest different from the current reviewed inputs
- **THEN** the engine ignores that record for current approval and applies the existing review restart rules

#### Scenario: A failure without a verdict remains retryable

- **WHEN** a start, transport, or discarded-input failure produces no verdict
- **THEN** the engine retains the existing retry behavior
- **AND** only an `ERROR` whose attempt produced unusable output is terminal

### Requirement: Previous-finding confirmation

For both `PASS` and `FINDINGS`, focused review SHALL check one `closed` or `open` confirmation
per ID against the frozen prior inventory. Each open ID MUST have one linked finding. Its severity
and any explicit confirmation severity MUST match the recorded severity through every round. A
closed or unknown ID MUST NOT be referenced. `PASS` MUST close all prior P0s, contain no open
blocking conformance gap, and report only P1s, explicitly confirmed when open. Violations SHALL
yield invalid output and no approval.

#### Scenario: PASS closes every prior finding

- **WHEN** the verdict confirms each prior id `closed` and reports no new P0/P1
- **THEN** the review writes a `PASS` for the reviewed digest and publishes committed task approvals only for task or section scope

#### Scenario: Open prior finding stays actionable

- **WHEN** one prior id is `open`
- **THEN** exactly one finding names that id through `previousId` with its recorded severity, evidence, and fix
- **AND** an unresolved prior P0 or an open blocking conformance gap requires `FINDINGS`, while an open non-blocking P1 alone permits `PASS`

#### Scenario: Missing confirmation is invalid

- **WHEN** the verdict omits one prior id or names an unknown or duplicate id
- **THEN** the review settles as an `ERROR` with invalid output and writes no `PASS`

#### Scenario: Closed finding is not reported again

- **WHEN** the verdict marks a prior id `closed` and a finding still names that id
- **THEN** the verdict is invalid output

#### Scenario: An open prior P1 stays actionable

- **WHEN** every prior P0 is closed, one prior non-blocking P1 is confirmed `open` with severity `P1`, and no new P0 or blocking conformance gap exists
- **THEN** the reviewer returns `PASS` and exactly one P1 finding names that ID with its evidence and fix
- **AND** the local record retains the observation

#### Scenario: A severity downgrade cannot close a prior P0

- **WHEN** a verdict claims `PASS` while confirming a recorded prior P0 as `open` with severity `P1`
- **THEN** the engine rejects the verdict as invalid output and writes no `PASS`

#### Scenario: An intermediate FINDINGS cannot downgrade an open P0

- **WHEN** a prior record contains P0 finding A and the next `FINDINGS` confirms A as open with severity P1 while introducing P0 finding B
- **THEN** the engine rejects the intermediate verdict as invalid output before publishing its findings
- **AND** the downgraded A cannot become an authoritative P1 in a successor inventory
- **AND** the unit remains unapproved

#### Scenario: Confirmation and linked finding severities are checked independently

- **WHEN** a recorded P0 remains open and either its explicit confirmation or its linked finding declares severity P1
- **THEN** the engine rejects the verdict on both `PASS` and `FINDINGS`
- **AND** omitting the optional confirmation severity on `FINDINGS` does not permit a downgrade through the linked finding

#### Scenario: An unresolved P0 survives successive valid verdicts

- **WHEN** the first `FINDINGS` records A as P0 and the second `FINDINGS` correctly carries A as P0 and introduces B as P0
- **AND** a subsequent verdict closes B but claims `PASS` with A still open as P1
- **THEN** the engine rejects the claimed `PASS` against A's preserved original severity
- **AND** changing the order of findings or their per-record IDs does not permit the downgrade
- **AND** the task remains due and no portable approval is issued

#### Scenario: A rejected intermediate inventory cannot establish closure

- **WHEN** an intermediate downgrade produces `ERROR` and a later verdict replays the rejected inventory's prior IDs to claim `PASS`
- **THEN** those IDs provide no authoritative confirmation of closure and the claimed `PASS` is rejected
- **AND** a fresh full review without an eligible focused inventory must independently establish its verdict

#### Scenario: An unclassified open confirmation cannot pass

- **WHEN** a verdict claims `PASS` with an open confirmation that omits its severity
- **THEN** the engine rejects the verdict as invalid output and writes no `PASS`

#### Scenario: An open finding requires exactly one reference

- **WHEN** an open prior ID has no linked finding or more than one linked finding
- **THEN** the verdict is invalid output and the engine writes no `PASS`

### Requirement: Focused integration re-review

A due `integration-review` SHALL use the latest authoritative `PASS` or `FINDINGS` for context
only. A focused review requires a changed digest or an uncovered conflict resolution, the same
frozen plan, a complete bounded tree diff, and a valid prior conformance ledger. Otherwise review
SHALL be full. A focused `PASS` MUST bind the current digest and any reviewed resolution, confirm
all prior IDs, close every prior P0, contain no new P0 or blocking conformance gap, and carry the
complete current all-`met` ledger. Non-blocking P1 observations SHALL be permitted and recorded.

#### Scenario: Small edit after a clean PASS

- **WHEN** a code edit makes a clean integration `PASS` stale and its tree-to-tree diff fits all bounds
- **THEN** the reviewer receives both tree IDs, all changed paths, the complete patch, the new digest, an empty prior inventory, and the prior conformance ledger
- **AND** the gate still requires the reviewer’s verdict for the new digest, including `previous: []` for a focused `PASS`

#### Scenario: Stored findings are confirmed in full

- **WHEN** the eligible integration record contains findings, including observations attached to a prior `PASS`
- **THEN** the prompt lists every prior ID, severity, title, evidence, and fix, and directs the reviewer to examine the diff, the frozen plan, and affected behavior
- **AND** an inventory exceeding the existing hard limit settles as `ERROR` without dropping findings or writing `PASS`

#### Scenario: An open or new finding prevents focused PASS

- **WHEN** a focused integration verdict claims `PASS` with an unresolved prior P0, any new P0, or any blocking conformance gap
- **THEN** the executor rejects the verdict as invalid output and writes no `PASS`

#### Scenario: First round or unusable baseline receives a full review

- **WHEN** there is no prior record, its latest verdict is `ERROR`, its identity or contents fail validation, its conformance ledger is missing or invalid, either frozen tree is unavailable, or Git cannot read the comparison
- **THEN** the reviewer receives the ordinary full integration prompt without focused sections or a partial patch

#### Scenario: Large diff receives a full review

- **WHEN** the changed-path list would exceed 200 paths or the patch would exceed 400 lines or 32 KiB
- **THEN** the reviewer receives the full integration prompt even if the bounded portion could be rendered

#### Scenario: A plan edit changes the review scope

- **WHEN** the current frozen plan digest combined with the prior reviewed tree does not reproduce the prior verdict digest
- **THEN** the reviewer receives the full integration prompt, including when the worktree patch is empty

#### Scenario: A later edit makes the focused verdict stale

- **WHEN** another reviewed input changes after the focused integration snapshot was captured
- **THEN** the verdict binds only the captured digest, and a stale `PASS` cannot satisfy the agent archive gate for a complete, non-empty plan or authorize a managed merge

#### Scenario: Open and new P1 observations permit focused PASS

- **WHEN** every prior P0 is closed, a prior non-blocking P1 is correctly confirmed and repeated, no blocking conformance gap exists, and the reviewer identifies a new non-blocking P1 without a new P0
- **THEN** the executor accepts `PASS` for the current digest and retains both P1 observations in the local record
- **AND** neither observation requires another integration round

#### Scenario: A clean baseline permits a new P1

- **WHEN** a focused integration review has an empty prior inventory, complete all-`met` conformance coverage, and identifies only a new non-blocking P1
- **THEN** the executor accepts a matching `PASS` with `previous: []` and the new P1 finding

#### Scenario: Focused integration preserves severity across intermediate findings

- **WHEN** a focused integration `FINDINGS` carries an unresolved prior P0 alongside another defect
- **THEN** the same authoritative severity validation applies as for focused task and section reviews
- **AND** an attempted downgrade cannot supply a valid baseline for a later integration `PASS`

#### Scenario: Small conflict resolution receives focused review

- **WHEN** the resolved change has an eligible prior integration verdict, the same frozen plan, and a complete non-binary comparison within 200 paths, 400 lines, and 32 KiB
- **THEN** the reviewer receives the complete comparison, prior inventory, prior conformance ledger, and identification of the conflict resolution requiring a new verdict

#### Scenario: Conflict resolution reproduces the previous tree

- **WHEN** a conflict was resolved, both frozen trees are available, the plan is unchanged, and their complete comparison is empty
- **THEN** the reviewer receives the verified empty comparison and the outstanding conflict obligation
- **AND** the previous `PASS` cannot satisfy that obligation without a fresh verdict

#### Scenario: Unusable conflict comparison receives full review

- **WHEN** the resolution comparison is binary, truncated, unavailable, outside any bound, or based on a live-worktree fallback
- **THEN** the reviewer receives a full integration review and the conflict obligation stays open until a current `PASS`

### Requirement: Review finding classification

Every review finding SHALL carry a class from the fixed vocabulary `spec-ambiguity`, `missing-test`,
`path-boundary`, `state-persistence`, `stale-input`, `api-contract`, `plan-shape`, `docs-drift`,
`security`, `spec-conformance`, and `other`. The bundled review instructions SHALL request it, and
the verdict parser SHALL store a valid class, normalize an absent or unknown class to `other`, and
MUST NOT reject a verdict for a malformed class.

#### Scenario: Class is stored

- **WHEN** a review returns a finding with class `path-boundary`
- **THEN** the local review record carries that class with the finding

#### Scenario: Spec conformance class is stored

- **WHEN** a review returns a finding with class `spec-conformance`
- **THEN** the local review record carries that class with the finding

#### Scenario: Unknown class is normalized

- **WHEN** a finding names a class outside the vocabulary
- **THEN** the record stores `other` and the verdict is still accepted

### Requirement: Settled verdict surfacing

A current `FINDINGS` or terminal `ERROR` SHALL keep the unit due and the close unapproved without
starting another reviewer. Refusals MUST name the verdict, digest, record, and explicit fresh-round
action. Initial and repeated `FINDINGS` messages SHALL direct the lead to fix reproduced P0s and
blocking conformance gaps and defer only non-blocking P1 observations. The per-turn delivery bound
MAY end the turn with the unit still due. A pending review step without a live executor MUST NOT
justify a waiting close.

#### Scenario: FINDINGS surfaces with the next action

- **WHEN** the close evaluates a unit settled on `FINDINGS` at its current digest
- **THEN** the close stays unapproved, the text names the verdict, digest, and record, and it offers repairing reproduced P0s or starting a fresh round explicitly
- **AND** the guidance directs the lead to retain and defer non-blocking P1 observations and repair blocking conformance gaps

#### Scenario: ERROR surfaces with its failure class

- **WHEN** the close evaluates a unit settled on a terminal `ERROR` at its current digest
- **THEN** the close stays unapproved and the text names the failure class and the explicit fresh-round action

#### Scenario: A blocked run is not live coverage

- **WHEN** a review run's review step is pending and no executor holds it and it waits on no live covering review
- **THEN** the close does not treat that run as a live review and does not become a silent waiting close because of it

#### Scenario: A foreign verdict refuses the close without a local run

- **WHEN** another session published the settled non-`PASS` verdict and this session's close owns no review run for the unit
- **THEN** the close stays unapproved with the verdict, digest, record, and explicit action, and no reviewer starts

#### Scenario: A settled verdict starts no reviewer

- **WHEN** the close evaluated a unit settled at its current digest
- **THEN** no reviewer child starts for that unit until the digest or coverage changes or a fresh round is explicitly requested

#### Scenario: Initial mixed findings distinguish repair from deferral

- **WHEN** an initial review settles on `FINDINGS` containing a reproduced P0 and a scheduled non-blocking P1
- **THEN** the settlement message directs the lead to repair the P0 and retain the P1 for deferral in the local review record
- **AND** the message does not require the P1 to be fixed before re-review
- **AND** the run remains blocked and no approval is published

#### Scenario: A conformance gap is a repair obligation

- **WHEN** an initial or repeated `FINDINGS` includes a blocking conformance gap whose general severity is P1
- **THEN** the message directs the lead to repair that conformance gap and does not defer it as a scheduled observation

#### Scenario: Repeated mixed findings preserve the same guidance

- **WHEN** the same mixed verdict is presented through stored settlement, scheduler reconciliation, recovery, a turn-close refusal, or an integration-readiness refusal
- **THEN** each applicable repair instruction distinguishes P0 and conformance-gap repair from non-blocking P1 deferral
- **AND** existing verdict details, finding counts, class summaries, evidence references, and explicit retry selectors are preserved where applicable
- **AND** presenting the verdict changes neither its structured settlement nor its blocking effect

#### Scenario: A historical P1-only FINDINGS remains unapproved

- **WHEN** a previously recorded `FINDINGS` contains only non-blocking P1 observations with no conformance gap
- **THEN** the engine retains the recorded verdict and existing explicit fresh-round remedy
- **AND** the guidance does not demand P1 repairs or silently convert the record into a `PASS`

#### Scenario: A historical conformance gap remains blocking

- **WHEN** a previously recorded `FINDINGS` contains a conformance gap whose general severity is P1
- **THEN** the gap remains a repair obligation and deferral cannot convert the record into a `PASS`

#### Scenario: The delivery bound grants no approval

- **WHEN** the per-turn refusal delivery bound is exhausted with a settled non-passing verdict
- **THEN** the turn may end while the unit remains due and completion remains unapproved

### Requirement: Review risk posture

A change MAY declare `## Risk posture` in `design.md` with its deployment and threat model,
data loss and security criteria, and P1 defect budget. Every review instruction SHALL apply it
within the approved envelope or use the conservative rubric if absent. Only a reproduced blocking
failure SHALL be P0. Other demonstrated in-envelope defects SHALL be P1. A blocking conformance
gap is a separate blocking condition and forces `FINDINGS` regardless of whether its general
severity is P0 or P1. The posture MUST NOT hide findings or downgrade safety violations.
Unsupported or speculative concerns MUST NOT be findings.

#### Scenario: A real in-posture failure stays P0

- **WHEN** a change declares a risk posture that includes concurrent local modification of the managed files and a reproducible probe shows the task's behavior loses one such modification
- **THEN** the review reports the failure as P0 with its evidence and fix

#### Scenario: A real out-of-posture failure is reported as P1

- **WHEN** a supported operation produces a reproducible defect outside the declared blocking risk posture without data loss, a safety violation, or another applicable blocking failure
- **THEN** the review reports the failure as P1 with its same evidence and fix, and the finding is not dropped
- **AND** that observation alone does not block the unit unless it is a blocking conformance gap

#### Scenario: Conformance gap blocks outside the P0 rubric

- **WHEN** the delivered implementation contradicts an approved requirement, scenario, proposal goal, or design decision and its general severity is P1
- **THEN** the conformance gap forces `FINDINGS` and is not deferred as a scheduled observation

#### Scenario: No posture keeps today's behavior

- **WHEN** the reviewed change has no `## Risk posture` section
- **THEN** the review applies the current conservative rubric and its verdict is unchanged by the absence of that section, except for the separate blocking conformance gap rule

#### Scenario: An implementation blocker requires a reproduction

- **WHEN** a task or integration reviewer proposes a P0
- **THEN** the reviewer supplies a reproducible test or probe within the supported envelope showing lost or corrupted persisted state, a gate or security bypass, reviewer activation contrary to a stop recorded in the same process, or a main-path crash

#### Scenario: An unsupported scenario does not expand the review

- **WHEN** a concern depends exclusively on behavior outside the approved envelope and no supported path reproduces the failure
- **THEN** the reviewer reports no P0 or P1 finding for that concern and requests no additional round

#### Scenario: A theoretical interleaving is hardening

- **WHEN** a reviewer identifies a hypothetical ordering without a concrete reproduction
- **THEN** the concern is P2 hardening and does not enter the verdict's findings or require another review round

#### Scenario: A plan contradiction has concrete evidence

- **WHEN** two approved requirements impose mutually exclusive behavior for the same supported input
- **THEN** the spec reviewer identifies both requirements and demonstrates how the contradiction prevents the approved outcome before assigning P0

### Requirement: Bounded review and repair guidance

Shipped guidance SHALL budget one initial review and at most one repair and re-review per unit.
The lead SHALL use the first sufficient in-scope repair, preserve safety checks, and defer only
non-blocking P1 observations in existing local records without editing reviewed inputs. A blocking
conformance gap or P0 that survives re-review MUST send the work back to design or park the
change. The budget MUST NOT grant approval or cap engine review eligibility. Only a current `PASS`
ends the obligation.

#### Scenario: The initial review has only scheduled observations

- **WHEN** the initial review identifies only non-blocking P1 observations and no qualifying P0 or blocking conformance gap
- **THEN** the reviewer returns `PASS`, the local record retains the observations, and no repair round is required

#### Scenario: A conformance gap requires repair

- **WHEN** the initial review identifies a blocking conformance gap whose general severity is P1
- **THEN** the verdict is `FINDINGS`, the lead repairs the gap within the approved contract, and the gap is not deferred as a scheduled P1 observation

#### Scenario: The lead selects the first sufficient repair

- **WHEN** a reproduced defect requires a repair
- **THEN** the guidance directs the lead to consider removing the unnecessary path, eliminating the state that permits the failure, simplifying or tightening the contract, reusing or consolidating existing mechanisms, and repairing the shared root cause, in that order
- **AND** the lead adds a local guard only when the preceding options cannot satisfy the approved contract

#### Scenario: One repair removes the cause

- **WHEN** the initial review reproduces a P0 or a blocking conformance gap and removing an unnecessary path resolves it without changing approved behavior
- **THEN** the lead removes the path, verifies the regression at the affected boundary, and obtains a re-review of the affected unit

#### Scenario: A blocker survives the repair round

- **WHEN** the re-review reproduces an unresolved or new in-envelope P0 or blocking conformance gap
- **THEN** the unit stays unapproved and the lead revisits the design or parks the change instead of continuing local patch rounds

#### Scenario: A repeated failure class prompts design reassessment

- **WHEN** successive findings expose the same structural cause
- **THEN** the lead reassesses the design before proposing another repair
- **AND** the concentrated finding class summary remains advisory and changes no review obligation

#### Scenario: A deferred observation returns without new evidence

- **WHEN** a later review encounters an accepted or deferred non-blocking observation without new evidence of a P0 or blocking conformance gap
- **THEN** the reviewer does not reopen it as blocking work or require another repair round
- **AND** focused review still confirms and reports the observation when the prior inventory requires it

#### Scenario: A proposed repair expands scope

- **WHEN** a suggested fix requires a new supported scenario, public behavior, or mechanism beyond the approved plan
- **THEN** the lead records the proposed scope change separately and keeps the repair within the approved contract

#### Scenario: The working budget cannot approve a unit

- **WHEN** the working budget is exhausted and the unit lacks a current `PASS`
- **THEN** the review obligation remains due and the existing review, completion, merge, and archive rules continue to apply
- **AND** engine review eligibility remains uncapped, digest and coverage requirements remain enforced, and `maxBlocks` continues to bound steering

### Requirement: Deferral preserves review evidence

Before archive, the lead SHALL use existing local review records and lane handoffs for deferred
non-blocking P1 observations without changing reviewed inputs or portable approvals. A blocking
conformance gap is never deferred as a scheduled observation. The standard archive MUST preserve
the reviewed contents. The lead SHALL consolidate unresolved observations into the archived
change's `issues.md` in a separate documentation follow-up after archive and any managed merge
that depends on the current integration evidence.

#### Scenario: Deferring P1 preserves task and whole-spec approval

- **WHEN** a change has current task approvals and a whole-spec `PASS`, and the lead defers non-blocking P1 observations by retaining them in the existing local review records
- **THEN** the reviewed change files, normalized artifact digest, and portable task approvals remain unchanged
- **AND** task approval coverage and the whole-spec `PASS` remain current without another review

#### Scenario: Deferring P1 preserves integration approval

- **WHEN** a current integration `PASS` carries only non-blocking P1 observations and the lead uses the prescribed local deferral procedure
- **THEN** the current change digest and integration worktree digest remain unchanged
- **AND** the existing integration `PASS` continues to satisfy its review obligation without another round

#### Scenario: A conformance gap cannot be deferred

- **WHEN** an integration record carries a blocking conformance gap
- **THEN** no current `PASS` exists, the agent archive is refused, and the gap remains a repair obligation rather than a deferred observation

#### Scenario: Editing active issues still invalidates reviewed inputs

- **WHEN** someone creates or edits the active change's `issues.md` after whole-scope review
- **THEN** the artifact digest changes and the existing whole-spec and integration freshness rules apply
- **AND** the deferral guidance creates no exception to digest validation

#### Scenario: A lane hands off unresolved observations

- **WHEN** a local review record containing deferred non-blocking P1 observations is about to be superseded or its lane worktree retired
- **THEN** the lead collects the unresolved observations through the existing handoff before the local evidence becomes unavailable
- **AND** no review record or additional finding field is copied into a portable approval

#### Scenario: Closeout preserves the standard archive transition

- **WHEN** a reviewed change with deferred non-blocking P1 observations enters the standard archive and managed merge process
- **THEN** the archive moves the reviewed change unchanged and synchronizes its reviewed delta specifications without adding a deferral edit
- **AND** the existing archive continuity and managed merge checks remain in force

#### Scenario: Deferred observations are consolidated after closeout

- **WHEN** the standard archive and any managed merge relying on its integration evidence have completed
- **THEN** the lead consolidates outstanding P1 observations into the archived change's `issues.md` through a separate documentation follow-up
- **AND** the follow-up preserves existing entries, avoids duplicates, and follows the normal archive audit rules

#### Scenario: A parked change retains local deferrals

- **WHEN** the change is parked or an archive or dependent managed merge remains incomplete
- **THEN** the lead retains the outstanding observations in local records and handoffs and postpones the archived documentation update
