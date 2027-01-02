# Spec Delta

## REMOVED Requirements

### Requirement: Opt-in weekly execution
**Reason**: Replaced by independent local per-PC runs triggered by the daily automation task.
**Migration**: See the new local execution and run-plan requirements.

### Requirement: Completed workspace sessions enter consecutive windows
**Reason**: The new run analyzes only ordinary root DSH sessions local to the PC and excludes subagents and Codex.
**Migration**: See the local execution and metric collection requirements.

### Requirement: Bounded evidence with explicit coverage
**Reason**: Exact local evidence remains the basis, but the digest is no longer the product boundary and coverage now feeds the local dashboard and hypothesis review.
**Migration**: See the metric collection and per-PC dashboard requirements.

### Requirement: Recommendations identify an earlier intervention
**Reason**: Recommendations now require pattern validation, mandatory RCA, an issue with a structured state block, and a conditional OpenSpec Change.
**Migration**: See the pattern, RCA, hypothesis issue and OpenSpec Change requirements.

### Requirement: Deduplication precedes every create
**Reason**: Deduplication remains mandatory, but it now covers issues, active hypotheses and active OpenSpec Changes in the canonical target repository.
**Migration**: See the issue publication and canonical-record requirements.

### Requirement: Published issues remain implementable
**Reason**: A hypothesis issue must now be self-contained for review and must link a versioned HTML rationale; implementation facts move to the conditional OpenSpec Change.
**Migration**: See the hypothesis issue and HTML rationale requirements.

### Requirement: Exact public content passes a sanitizer
**Reason**: Sanitization remains mandatory and is extended to the HTML rationale and issue state block for GitHub and OneDev.
**Migration**: See the controlled publication and public content requirements.

### Requirement: Distinct windows determine priority
**Reason**: The fixed `retro:repeat`/`retro:hot` label scheme is replaced by theme labels, one confidence label and state fields.
**Migration**: See the label and state-block requirements.

### Requirement: Quiet issues close and returning ideas reopen
**Reason**: Quiet-window closure must not be confused with experimental effectiveness.
**Migration**: See the automatic evaluation and hypothesis lifecycle requirements.

### Requirement: Writes stay within the retrospective
**Reason**: The capability now creates and updates hypothesis issues, attaches versioned rationale and, after acceptance, may create an OpenSpec Change; it still must not implement changes or maintain a parallel idea ledger.
**Migration**: See the source-of-truth, issue and OpenSpec Change requirements.

## ADDED Requirements

### Requirement: Local per-PC execution
The capability SHALL run independently on each PC. Each automation-task firing SHALL start a fresh retrospective session for that PC. A run MUST analyze only ordinary root DSH sessions local to that PC and MUST exclude DSH subagents, Codex work and retrospective service sessions. Installation and registration MUST NOT scan sessions, create scheduled work or publish issues.

#### Scenario: Two PCs run independently
- **WHEN** the automation task fires on two PCs
- **THEN** each PC starts its own run and analyzes only its local eligible sessions

#### Scenario: Excluded work never enters a run
- **WHEN** a window contains DSH subagent sessions, Codex work, an earlier retrospective service session and ordinary root DSH sessions
- **THEN** only the ordinary root DSH sessions enter the metrics and hypothesis inputs

### Requirement: RetroRun plan and resumable execution
Each run SHALL generate a `tasks.md` from a versioned template and record its identifier, window, template version, status and action receipts in local technical state. The plugin MUST verify phase results and mark the run `completed` or `incomplete`. Scheduler delivery MUST NOT be treated as successful execution.

#### Scenario: Process stops between phases
- **WHEN** a run stops after metric collection and the same window fires again
- **THEN** the plugin resumes the same run, completes the remaining phases and does not duplicate already published output

#### Scenario: Scheduler delivered the task
- **WHEN** the scheduler reports delivery of the automation instruction to a session
- **THEN** the run is not marked complete until its phases and receipts succeed

### Requirement: Single active run and bounded recovery
At most one RetroRun SHALL be active per PC. A new firing SHALL resume the unfinished fixed-cutoff run, reuse a completed metric snapshot for that cutoff or collect it before due evaluation, and MUST NOT start a parallel run. Persistent unreadable evidence MUST be retried within a bounded budget, then recorded as a coverage gap with status `incomplete`; the next run starts after that terminal cutoff and records missed scheduled occurrences.

#### Scenario: Previous run stopped before completion
- **WHEN** the next day fires while the previous run is unfinished
- **THEN** the same run and fixed cutoff resume before any new run may start

#### Scenario: Evidence remains unreadable
- **WHEN** the retry budget is exhausted for unreadable evidence
- **THEN** the run becomes `incomplete` with a gap recorded, and the following firing covers the next window from its terminal cutoff without blocking future runs

### Requirement: Fresh local metrics before hypothesis review
Before evaluating active hypotheses, the run SHALL collect fresh local metric aggregates up to a fixed cutoff, persist them in the local aggregate store and regenerate the PC dashboard. Metrics MUST come from the local Observability/Statistics data and `sessionQuery`; service retro sessions, DSH subagents and Codex MUST be excluded. Missing, stale or partial data MUST be reported and MUST NOT be treated as proof of effectiveness or absence.

#### Scenario: Metrics precede due-hypothesis evaluation
- **WHEN** a hypothesis review date is due
- **THEN** the run evaluates it only after fresh aggregates for the same cutoff have been collected and stored

#### Scenario: Incomplete metric coverage
- **WHEN** the metric collector cannot read part of the requested window
- **THEN** the run reports the gap, does not infer improvement and does not automatically keep the hypothesis

### Requirement: Active hypothesis index and state block
Each hypothesis SHALL have one issue with a schema-versioned state block containing identity, state, protocol revision, metric, success criterion, guardrails, scope, baseline/exposure, `review_after`, deadline and decision fields. Due review SHALL select only open `retro` issues whose valid block has state `measuring`, an empty final decision and a reached `review_after`. Other states MUST NOT be due candidates. Free text and checked tasks MUST NOT be state.

#### Scenario: Active hypothesis is due
- **WHEN** automation reads an open `retro` issue whose valid block has state `measuring`, no final decision and a due `review_after`
- **THEN** the run includes that hypothesis in the separate due-analysis phase

#### Scenario: Invalid or missing state block
- **WHEN** an open issue lacks a valid state block or contains an unknown schema version
- **THEN** automation reports it as invalid and does not treat it as an active experiment

#### Scenario: Proposed or terminal issue is due by text
- **WHEN** an open `retro` issue is in state `proposed`, `accepted`, `rejected`, `adopted`, `ineffective`, `mixed` or `rolled_back` and contains a due date in free text
- **THEN** automation does not add it to due analysis

#### Scenario: Inconclusive continuation
- **WHEN** a hypothesis has a recorded `inconclusive` outcome and the owner chooses to continue
- **THEN** the responsible writer explicitly transitions it to `measuring` with a new `review_after`; otherwise it is not due-reviewed

#### Scenario: Owner stops an inconclusive experiment
- **WHEN** a hypothesis has a recorded `inconclusive` outcome and the owner decides not to continue
- **THEN** the issue remains `inconclusive` and may be closed by the responsible writer without any automatic `adopted`, `ineffective` or `rolled_back` transition

#### Scenario: External closure or invalid state with active exposure
- **WHEN** an issue is closed externally or its state block becomes invalid or missing while local exposure is active
- **THEN** automation records a state conflict, stops new exposure and automatic decisions while preserving measurements; a safety guardrail stop and pre-approved reversible rollback may still execute until the responsible writer or owner resolves it

### Requirement: Multi-PC hypothesis state
A hypothesis enrolled on multiple PCs SHALL record in its issue state block the designated aggregator, approved protocol revision, expected opaque participant ids, evaluation round, reporting deadline and global outcome. Per-PC outcomes live in issue receipts. `mixed` and `inconclusive` outcomes MUST NOT be due for automatic review; continuation requires explicit owner action and transition to `measuring` with a new `review_after`.

#### Scenario: Multi-PC fields are missing
- **WHEN** a multi-PC hypothesis lacks the aggregator, expected participant ids, protocol revision, round or deadline
- **THEN** multi-PC exposure and aggregation are blocked with a validation error

#### Scenario: Mixed outcome is recorded
- **WHEN** the responsible writer records `mixed`
- **THEN** automation does not schedule due analysis or treat the hypothesis as adopted, and only the owner decides on scope, rollback or an explicit new round

#### Scenario: Only the aggregator changes global outcome
- **WHEN** a participating PC finishes its round while another aggregator is designated
- **THEN** the PC appends its receipt only, and the designated aggregator alone updates the global state block

### Requirement: Federated result receipts
Each participating PC SHALL publish at most one compact, schema-versioned aggregate result receipt per hypothesis, protocol revision, participant id and round to the issue. Receipts MUST use a stable opaque participant id and protocol-defined aggregates, coverage, guardrails, local outcome and action. Raw sessions, quotes, secrets, absolute paths and unrelated project names MUST NOT be published.

#### Scenario: Several PCs report local outcomes
- **WHEN** three participating PCs complete the same round
- **THEN** each appends its own aggregate receipt to the issue while raw measurements stay local

#### Scenario: PC is enrolled before exposure
- **WHEN** the owner prepares a multi-PC protocol for a new PC
- **THEN** the PC shows a stable opaque participant id generated once, the owner lists it among expected participants before exposure, and a PC not listed cannot begin exposure

#### Scenario: Receipt names an unregistered PC or old revision
- **WHEN** a receipt names an unregistered participant id or a protocol revision other than the approved one
- **THEN** the aggregator reports it and does not count it in the round

#### Scenario: Receipt contains private content
- **WHEN** a draft receipt contains a raw session, quote, secret or absolute path
- **THEN** publication is blocked and the local receipt remains queued without a public write

### Requirement: Single aggregator and receipt identity
Only the designated responsible writer SHALL aggregate receipts and update the global issue body, state block and summary; other PCs MUST append only their own receipts. The aggregator MUST validate each receipt, count identical duplicates once and flag conflicting duplicates as an integrity gap.

#### Scenario: PCs append while the aggregator updates
- **WHEN** several PCs publish receipts concurrently and the responsible writer updates the state block
- **THEN** each receipt remains append-only and only the writer changes the global state without lost or duplicated local results

#### Scenario: Duplicate key has conflicting content
- **WHEN** two receipts share the same hypothesis, revision, participant id and round but disagree on metrics or outcome
- **THEN** the aggregator flags an integrity gap and blocks adoption until the conflict is resolved

#### Scenario: Aggregator is reassigned
- **WHEN** the owner reassigns the writer through the claim process while receipts are queued
- **THEN** the new aggregator validates and processes the existing receipts without creating duplicate results

### Requirement: Receipt submission identity
An ambiguous receipt post SHALL keep a pending local record and read back by canonical key. The PC MUST NOT post again under any key until the previous outcome is proven non-posting or a verified idempotency contract makes a same-key retry safe.

#### Scenario: Receipt response is lost or repeated
- **WHEN** a receipt post times out and the same result is read back or appears twice
- **THEN** the pending record stays blocked until read-back or proof resolves it, no new post is sent, and the aggregator counts any identical receipt once

### Requirement: Preapproved multi-PC decision rule
Before exposure, the approved protocol SHALL fix protocol revision, expected participant ids, unit of analysis, metric, sample and coverage, round window and cutoffs, reporting deadline, guardrail thresholds and decision rule for benefit, regression, heterogeneity and missing data. Sessions on one PC MUST NOT count as independent PCs. The rule MUST NOT be chosen after results, and receipts from different revisions MUST NOT be combined.

#### Scenario: Protocol omits decision fields
- **WHEN** a multi-PC protocol lacks expected participants, a decision rule, coverage or a reporting deadline
- **THEN** exposure and multi-PC evaluation are blocked until the owner approves a complete protocol

#### Scenario: Subgroup is proposed after results
- **WHEN** results show benefit on only some PCs and the proposed subgroup was not defined before exposure
- **THEN** the aggregator does not record conditional adoption and records `mixed` or `inconclusive` unless a revised protocol is approved

#### Scenario: Protocol revision changes mid-trial
- **WHEN** a protocol revision changes during measurement
- **THEN** new receipts carry the new revision, receipts from older revisions are not combined with them, and Change planning-input review gates apply when the protocol lives in a Change

### Requirement: Required receipts and coverage
The aggregator SHALL record an adopted, ineffective, inconclusive or mixed outcome only after every required exposed participant has a valid receipt or the reporting deadline has passed. Safety rollback MAY start earlier; `rolled_back` requires verified rollback on every exposed PC. Missing participants MUST be coverage gaps, never benefit, zero effect or safety. Missing receipts MUST block adoption, and a late receipt MUST NOT silently change a recorded outcome.

#### Scenario: Participant is offline at the deadline
- **WHEN** a required exposed PC has not reported by the reporting deadline
- **THEN** the aggregator records a coverage gap and blocks adoption instead of counting the PC as unaffected

#### Scenario: Receipt arrives late
- **WHEN** an offline PC publishes a valid receipt after a global outcome was recorded
- **THEN** the receipt is appended and reported without silently changing that outcome

#### Scenario: Late receipt reports guardrail harm
- **WHEN** a late receipt reports a guardrail violation after an outcome was recorded
- **THEN** the PC performs its approved local safety stop or rollback and the aggregator and owner review the violation without silently rewriting the recorded outcome

#### Scenario: Owner reopens after a gap
- **WHEN** the owner decides to continue after `inconclusive`
- **THEN** a new review round and `review_after` are explicitly recorded before new receipts count

### Requirement: Mixed outcomes and guardrail safety
A guardrail violation on any PC SHALL stop local exposure, allow only pre-approved local rollback and block global adoption. The aggregator SHALL set a global safety hold until resolved. Heterogeneous results MUST NOT be decided by majority: the global outcome SHALL be `mixed` or a preapproved conditional adoption. Global rollback SHALL require verified rollback on every exposed PC.

#### Scenario: Guardrail regresses on one PC
- **WHEN** one PC reports a guardrail violation
- **THEN** that PC stops and performs only the approved local rollback, the aggregator sets the global safety hold, and other PCs suspend new exposure and global adoption when they next read the issue

#### Scenario: Majority improves but one PC is harmed
- **WHEN** two PCs improve and one reports a guardrail violation
- **THEN** the hypothesis is not `adopted`, the safety hold remains until resolved, and majority results never override the violation

#### Scenario: Some PCs improve and another does not
- **WHEN** valid receipts show benefit on some participants and no effect or regression on another, with no preapproved applicability group
- **THEN** the outcome is `mixed`, not `adopted`, and per-PC dispositions remain visible

#### Scenario: Preapproved applicability group succeeds
- **WHEN** the protocol pre-defined an applicability group and the rule is met for that group with no unresolved guardrail violation
- **THEN** adoption is recorded only for that scope and exposure stays disabled for PCs outside it

#### Scenario: Primary metric regresses without guardrail violation
- **WHEN** a PC's primary metric materially regresses within guardrails
- **THEN** global adoption is blocked; that PC rolls back only under a pre-approved local rule, otherwise it stops new exposure and asks the owner

#### Scenario: Rollback is not verified everywhere
- **WHEN** global rollback is attempted but a PC cannot verify its rollback
- **THEN** `rollback_failed` is recorded, the hypothesis remains non-terminal and it is not marked `rolled_back` or closed

### Requirement: Hindsight provenance
Hindsight evidence SHALL be used only when its served writer or configured local store is on this PC, and each candidate case MUST resolve to this PC, workspace, ordinary local root session and evidence reference. Foreign-PC, unknown-origin, subagent, Codex and retrospective service sessions MUST be excluded. Unverifiable provenance skips discovery and reports a coverage gap. Shared experiment receipts MUST NOT enter Hindsight candidate evidence.

#### Scenario: Active Hindsight writer is another PC
- **WHEN** the local gateway serves Hindsight from a remote PC writer
- **THEN** the run skips Hindsight discovery, reports the gap and uses only local metrics

#### Scenario: Unknown or excluded source
- **WHEN** a candidate document references an unknown origin, a foreign PC, a DSH subagent, Codex or a retrospective service session
- **THEN** that case is excluded from pattern validation

#### Scenario: Shared experiment receipt is not local session evidence
- **WHEN** Hindsight ingest encounters a result receipt published for a shared hypothesis by another PC
- **THEN** it is excluded from local Hindsight candidate evidence

### Requirement: Theme and confidence labels
Every hypothesis issue SHALL carry `retro`, at least one theme label from the controlled set `performance`, `quality`, `economics`, `reliability`, `sdlc`, `tooling`, `architecture`, `developer-experience`, and exactly one `retro:confidence-*` label. Multiple theme labels MUST be allowed; missing, unknown or legacy `retro:repeat` and `retro:hot` labels MUST block publication. Status, dates, priority and outcomes MUST be state fields, not labels.

#### Scenario: Hypothesis concerns two themes
- **WHEN** a hypothesis is expected to improve both performance and quality
- **THEN** its issue carries `retro`, `performance`, `quality` and exactly one `retro:confidence-*` label

#### Scenario: Legacy or missing labels
- **WHEN** a draft issue omits a theme label or uses a legacy `retro:repeat` or `retro:hot` label
- **THEN** the publisher blocks publication and reports the label defect

### Requirement: Hindsight pattern discovery and evidence threshold
The run SHALL use only provenance-verified local Hindsight candidates. A candidate SHALL become eligible for hypothesis synthesis only after at least two independent local cases in at least two distinct root sessions are verified with adequate coverage, counterexamples and no unresolved coverage gap. Repeated attempts inside one case MUST NOT add cases; proof counts MUST NOT substitute for independent-case counts. Recurring evidence MUST update the canonical issue.

#### Scenario: Repeated failure inside one case
- **WHEN** Hindsight reports the same failure three times inside one root session and one independent case
- **THEN** the candidate remains ineligible for hypothesis synthesis

#### Scenario: Two independent cases
- **WHEN** two independent root sessions confirm the same mechanism and coverage is adequate
- **THEN** the candidate becomes eligible for RCA and hypothesis synthesis

### Requirement: Mandatory RCA before hypothesis publication
Before publishing a hypothesis, the run SHALL document an RCA with mechanism, evidence, alternatives, counterexamples, key cause, earliest controllable stage, causal confidence and falsifier. Only a confirmed RCA MAY produce a hypothesis; an inconclusive RCA MUST leave the pattern without a hypothesis. The rationale lives in the versioned HTML document and Hindsight references, not a separate ledger.

#### Scenario: RCA is inconclusive
- **WHEN** the evidence does not support a key cause or an alternative remains equally plausible
- **THEN** no hypothesis issue is published and the pattern remains available for later investigation

#### Scenario: RCA is confirmed
- **WHEN** the evidence supports a key controllable cause and alternatives are documented
- **THEN** a hypothesis with that mechanism and an earlier intervention may be published for review

### Requirement: Self-contained hypothesis issue
Each hypothesis SHALL be published as one issue in the target tracker. Its body MUST state the problem, evidence summary, scope, intervention, primary metric, success criterion, guardrails, review date, risks, current state and the decision required from the owner. The issue MUST remain the public status and owner-decision record until rejection or final outcome, with one responsible writer.

#### Scenario: Owner can decide without the attachment
- **WHEN** the owner opens the issue without downloading the HTML rationale
- **THEN** the issue body alone identifies the problem, intervention, metric, guardrails, review date, current state and decision required

#### Scenario: Two PCs update one hypothesis
- **WHEN** a hypothesis is active on more than one PC
- **THEN** only the designated responsible writer updates the issue state, while other PCs retain local measurements

### Requirement: Versioned HTML rationale and sanitization
The hypothesis issue SHALL reference a versioned HTML rationale on a retained target-repository branch at `docs/retro-hypotheses/<hypothesis-id>/<revision>.html`. The publisher MUST verify the committed file before creating the issue; missing checkout, credential or verification MUST block without creating a partial issue. Native HTML attachment is optional only where verified, never the sole copy. Each revision MUST carry its number and content hash and replace the prior version explicitly.

#### Scenario: Rationale is revised
- **WHEN** new evidence requires an updated rationale
- **THEN** the publisher creates a new retained-branch file and revision with its content hash, identifies the replaced version and leaves earlier versions traceable

#### Scenario: Repository write or verification fails
- **WHEN** the target repository checkout or credential is unavailable, or committed file verification fails
- **THEN** the publisher creates no partial issue, records a pending action receipt, and a retry reuses already written files

#### Scenario: Tracker exposes only a downloadable file
- **WHEN** the tracker does not render the HTML inline
- **THEN** the issue body remains sufficient for review and the verified commit-scoped repository link remains the durable rationale reference

### Requirement: Rationale content and privacy
The HTML rationale SHALL contain the evidence summary, RCA with alternatives, proposed intervention, metric and guardrail plan and rollback risks. It MUST NOT contain raw sessions, message quotes, credentials, tokens or absolute machine paths. The issue body MUST remain sufficient for the owner to decide without opening the file.

#### Scenario: Rationale includes private content
- **WHEN** generated rationale contains a session identifier, owner quote, secret or absolute path
- **THEN** publication is blocked before any issue is created or any rationale is committed as canonical

#### Scenario: Owner reviews the issue body only
- **WHEN** the owner opens the issue without opening the HTML file
- **THEN** the body states the problem, intervention, metric, guardrails, review date, current state and decision required

### Requirement: Controlled publication and target routing
All public issue text, comments and HTML SHALL pass exact-content sanitization before any write; session identifiers, session quotes, credentials, tokens, absolute paths, foreign project names and untracked paths MUST be rejected. The publisher MUST route project findings to the project tracker and DSH/setup findings to `dsh-studio` GitHub, and MUST read back after ambiguous responses without duplicating issues or comments.

#### Scenario: Setup finding observed in a project
- **WHEN** a setup finding is confirmed by a project retrospective
- **THEN** its public issue and rationale are published to `dsh-studio` without source-project names, local paths or session quotes

#### Scenario: Publication response is lost
- **WHEN** the tracker call succeeds remotely but the response is not received
- **THEN** the publisher reads the existing issue or comment markers and resolves the canonical target before retrying, without creating a duplicate

#### Scenario: Private content appears in a draft
- **WHEN** an outgoing issue, comment or HTML draft contains a session identifier, quote, credential or absolute path
- **THEN** the publisher blocks the publication and reports the failed rule without reproducing the private value

### Requirement: Publication deduplication and inventory
Before any create or comment, publication SHALL inventory open and closed issues, their comments and active Changes by both `Fixes` and `Refs`, and match semantic and hidden canonical keys. An incomplete or unreadable inventory MUST block publication; a concurrent PC that finds the canonical marker MUST reuse the issue. Publication MUST record pending action receipts and repair partial label, issue or comment writes without duplicates.

#### Scenario: Match found in a closed issue comment
- **WHEN** a closed issue's comment describes the same hypothesis through the hidden canonical key or semantic match
- **THEN** the publisher uses that canonical issue and creates no duplicate

#### Scenario: Active Change references the hypothesis
- **WHEN** an active Change names the issue through `Fixes #N` or `Refs #N`
- **THEN** the publisher treats it as existing work and does not create another issue

#### Scenario: Inventory is incomplete
- **WHEN** issues, comments or the active Change list cannot be read completely
- **THEN** the publisher blocks creation and comments until the inventory is complete

#### Scenario: Two PCs discover the same hypothesis
- **WHEN** two PCs attempt to publish the same canonical hypothesis concurrently
- **THEN** the first verified canonical marker is reused by the other PC and only one issue exists

### Requirement: Exclusive publication claim
Before creating a hypothesis issue, the publisher SHALL acquire an exclusive claim for its canonical key by atomically creating a dedicated ref in the canonical target repository. Only the current holder MAY create or modify the issue; others MUST reuse it. Updates MUST compare-and-swap the prior ref state. Only the owner MAY reassign an unreachable claim after stopping its holder.

#### Scenario: Both PCs complete inventory before any issue exists
- **WHEN** two PCs both find no matching issue and attempt to claim and create the same hypothesis
- **THEN** exactly one atomic ref creation succeeds, only that holder creates the issue, and the other PC does not create

#### Scenario: Create response is lost
- **WHEN** the claim holder created the issue but received no response
- **THEN** its pre-submission create receipt stays in `create_unknown`, it reads back the marker, binds the issue if found and sends no second create request

#### Scenario: Bound issue resumes later
- **WHEN** a hypothesis is `bound` to its issue and any later firing or newly assigned holder runs
- **THEN** it may update or repair that issue only and MUST NOT clear or create under a new receipt

#### Scenario: First create is still in flight during recovery
- **WHEN** the first create is delayed, read-back is still empty and the claim is assigned to a recovery writer for any reason
- **THEN** the durable `create_unknown` receipt transfers with the claim, the recovery writer sends no create, and when the delayed request finishes the marked issue is bound instead of duplicated

#### Scenario: Unknown create cannot be resolved
- **WHEN** a create has an unknown outcome and no definitive failure proof or verified idempotency contract exists
- **THEN** the hypothesis stays blocked with `create_unknown`, and an empty inventory alone never clears it or permits another create

#### Scenario: Present absence with unfinished request
- **WHEN** read-back currently shows no issue but the previous request is not proven finished without creation and unable to create later
- **THEN** the receipt is not cleared and no create is sent, including after claim reassignment

#### Scenario: Proven no-issue completion
- **WHEN** the tracker definitively rejected the request before creation, or the owner records authoritative evidence that the previous request finished without creating and cannot create later
- **THEN** the receipt may be cleared and creation may resume with a new receipt under the verified holder

#### Scenario: Verified idempotent retry
- **WHEN** the tracker has a verified idempotency contract for issue creation
- **THEN** the holder may retry with the same idempotency key without clearing the receipt, and the successful response binds the single resulting issue

#### Scenario: Unreachable holder is replaced
- **WHEN** the owner confirms the former holder process stopped and reassigns its claim to a recovery writer
- **THEN** the former holder fails ownership verification before any later write, and the recovery writer binds an existing marked issue or creates exactly one

#### Scenario: Stale holder attempts a write
- **WHEN** a holder's compare-and-swap uses a ref object ID that another claim update already replaced
- **THEN** the update fails and the stale holder cannot create or update the issue

### Requirement: Conditional OpenSpec Change after acceptance
An OpenSpec Change SHALL be created only after the owner accepts the hypothesis and only when a tracked change to code, specifications, documentation, instructions or configuration is required. A pure observation without a planned repository change MUST remain in the issue. The Change MUST record the approved protocol, baseline, exposure, observation, evaluation and rollback plan.

#### Scenario: Accepted hypothesis changes repository behavior
- **WHEN** the owner accepts a hypothesis that requires a repository change
- **THEN** a Change is created in the canonical target repository with the approved protocol and lifecycle tasks

#### Scenario: Pure observation hypothesis
- **WHEN** an accepted hypothesis is only a local observation with no planned repository change
- **THEN** no OpenSpec Change is created and the issue remains the lifecycle record

### Requirement: OpenSpec Change lifecycle and delivery boundary
The Change SHALL stay active through observation, MUST NOT be archived at merge, and MUST use `Refs #N` until the final decision rather than `Fixes #N` while the experiment runs. Final deltas MUST describe the behavior actually left in the repository. Review-approved design content, not arbitrary unreviewed metadata, MUST hold protocol criteria and rollback limits; `skip_specs` MAY be used only where supported and when no spec-level change exists.

#### Scenario: Implementation merged before observation ends
- **WHEN** the implementation is merged while the experiment is still measuring
- **THEN** the Change remains active and the issue remains open until the final decision

#### Scenario: Experiment rolled back
- **WHEN** the owner or an approved guardrail rollback removes the experimental behavior
- **THEN** the final Change deltas reflect the behavior actually present and the archive is prepared only after that reconciliation

### Requirement: Final planning changes and review gates
After merge, observation and decision tasks MAY remain open while the Change stays active; change-list labels and checked tasks MUST NOT be treated as effectiveness or completion. Checkbox-only toggles do not stale review. Any other change to review-admission inputs, including task wording or structure, SHALL require fresh independent spec review and owner-approved updated plan before apply or archive. Review and owner-merge gates MUST NOT be bypassed.

#### Scenario: Merged implementation still measuring
- **WHEN** implementation is merged while observation tasks remain open
- **THEN** the Change stays active, automation uses issue state and local measurements for lifecycle decisions, and does not infer effectiveness from the change-list label or checked tasks

#### Scenario: Rollback requires changed final deltas
- **WHEN** rollback or non-adoption requires changing proposal, design, final delta specs or task content beyond checkboxes
- **THEN** a fresh independent spec review and owner-approved updated plan are required before apply or archive

#### Scenario: Results do not change planning inputs
- **WHEN** observation records results outside planning inputs and only toggles task checkboxes
- **THEN** the current review remains valid and normal delivery gates proceed after required owner actions

#### Scenario: Task wording changes
- **WHEN** observation recording edits task text or adds or removes task lines in `tasks.md`
- **THEN** the review-admission digest changes, the current review is stale and existing fresh-review and owner-plan-approval gates apply before apply or archive

### Requirement: Automatic evaluation and bounded decisions
The run SHALL evaluate each due hypothesis separately against its approved protocol using fresh metrics, confirmed exposure and guardrails. Automation MAY pause exposure or perform a pre-approved reversible rollback on guardrail violation; a metric improvement SHALL produce a keep recommendation unless a pre-approved rule authorizes retention. Missing, confounded or insufficient data MUST produce `Inconclusive`, not retention or `Ineffective`.

#### Scenario: Guardrail regression
- **WHEN** a pre-approved guardrail is violated and the intervention has a tested reversible toggle
- **THEN** automation stops exposure and performs the approved rollback, recording the action and receipts

#### Scenario: Improvement with insufficient evidence
- **WHEN** the metric improves but coverage is incomplete or another change affects the same window
- **THEN** the result is `Inconclusive` and the owner receives a recommendation rather than an automatic keep decision

#### Scenario: Rollback fails
- **WHEN** an approved rollback cannot be verified as completed
- **THEN** the run records `rollback_failed`, keeps the hypothesis non-terminal, does not mark it `rolled_back` or close it, and notifies the responsible owner

### Requirement: Per-PC dashboard and durable metric history
Each PC SHALL generate its own `docs/retro-dashboard.html` from a local aggregate store as a read model, not canonical hypothesis state, and MUST NOT let several PCs independently overwrite it. Every recorded period MUST preserve window, cutoff, timezone, generation time, metric version, numerator, denominator, observation count, coverage, exclusions, gaps, setup/model version and experiment group; history MUST be append-only.

#### Scenario: Closed day is missing
- **WHEN** no eligible observations were collected for a day
- **THEN** the dashboard records a missing period, distinct from a day with zero failures

#### Scenario: Old metric is corrected
- **WHEN** a previously generated metric snapshot is found to be wrong
- **THEN** a new revision with the reason is appended and the earlier snapshot remains traceable

#### Scenario: Machine-readable dashboard data
- **WHEN** the dashboard embeds JSON for automation or analysis
- **THEN** the data carries a schema version, is validated and atomically written, and can be extracted without executing JavaScript

### Requirement: Source-of-truth boundaries and no extra ledger
The capability SHALL keep one canonical home per fact: run `tasks.md` and local plugin state for phases, gaps, recovery, assignment, exposure, cursors and measurements; the issue for public status, per-PC receipts, global outcome and owner decisions; the Change for protocol and implementation or rollback; the dashboard as a derived view; and Hindsight for memory. Separate Pattern, RCA, Hypothesis, Experiment, Snapshot or Outcome ledger files MUST NOT exist.

#### Scenario: Status is updated
- **WHEN** a hypothesis moves from `proposed` to `accepted` or `measuring`
- **THEN** the issue state block is updated by its responsible writer and linked Change or local state is synchronized without duplicating the status in a separate ledger

#### Scenario: HTML and dashboard disagree with the issue
- **WHEN** an old HTML attachment or dashboard view shows a different state
- **THEN** the issue state block and the Change or local state remain authoritative and the view is not used to overwrite them
