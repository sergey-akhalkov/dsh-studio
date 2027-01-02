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
**Reason**: The capability now creates and updates hypothesis issues, attaches versioned rationale and, after acceptance, may create an OpenSpec Change; unapproved changes must not be implemented and no parallel idea ledger is allowed, while approved refactoring tasks may execute only after both owner gates and the Change gates.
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

### Requirement: Refactoring lane in the retrospective run
Every RetroRun plan SHALL include a distinct refactoring lane after hypothesis discovery. The lane SHALL reconcile refactoring state for the target repository and, when WIP rules allow, run a read-only audit and advance approved refactoring work. It MUST record no-path, wait and skip outcomes, use the shared issue, Change and local-state model, and MUST NOT create a separate audit change, per-candidate ledger or refactoring plugin.

#### Scenario: Run plan contains the refactoring lane
- **WHEN** the run generates its `tasks.md` from the versioned template
- **THEN** the plan has a distinct ordered refactoring lane, and a no-path, WIP-blocked or owner-gate wait is recorded so the run can complete without forcing work

#### Scenario: No justified refactor candidate
- **WHEN** the read-only code audit finds no candidate with a justified evidence-backed gap
- **THEN** the lane records the no-path decision in local refactoring state and creates no issue or OpenSpec Change

#### Scenario: Refactoring candidate is ready
- **WHEN** the audit selects a justified candidate and WIP allows a new audit
- **THEN** the lane publishes one `proposed` refactoring candidate issue and creates no Change or production edit before owner path approval

#### Scenario: Approved refactor has gates pending
- **WHEN** the owner approved a refactoring path but safety-net approval or a Change review/merge gate is not recorded
- **THEN** the lane records the wait and does not edit production code

#### Scenario: Active refactor work blocks a new audit
- **WHEN** a refactoring candidate awaits a decision or an accepted refactor Change is active for the repository
- **THEN** the lane starts no second audit and only advances permitted work or records the wait

#### Scenario: Two PCs compete for the repository WIP
- **WHEN** two PCs try to start refactoring audits for the same repository with different candidates
- **THEN** only the holder of the atomically created repository WIP claim audits or advances the refactoring lane, and the other records a WIP wait

#### Scenario: Approved refactor advances within the Change
- **WHEN** the path gate, safety-net gate and normal Change gates are satisfied
- **THEN** the lane executes the next permitted behavior-preserving Change task or verification, records receipts, updates Change checkboxes and may leave remaining tasks for a later run

#### Scenario: Separate refactoring artifacts are absent
- **WHEN** setup, a run or a refactoring candidate is inspected
- **THEN** no separate refactoring plugin, audit OpenSpec change or per-candidate Markdown ledger is required; the issue, conditional Change and local state carry the workflow

### Requirement: Economics improvement lane
Every RetroRun SHALL have an economics lane after pattern discovery. It SHALL audit local cost evidence, apply the shared lane scoring rule, select and publish the highest-priority eligible candidate through the shared hypothesis issue and HTML path, record rejected candidates and create no separate ledger.

#### Scenario: Cost candidate is scored
- **WHEN** a cost candidate has six evidence-backed values
- **THEN** the lane records value, cost and priority and selects the highest-priority eligible candidate

#### Scenario: Selected cost candidate is published
- **WHEN** the economics lane selects a candidate
- **THEN** the issue state block records lane kind, factors, score, rejected-candidate summary and expected impact, and the HTML rationale carries the full register

#### Scenario: Missing cost evidence
- **WHEN** a candidate's frequency, cost impact, scope or another factor lacks evidence
- **THEN** the candidate is ineligible and the gap is recorded

#### Scenario: Cost saving has a tradeoff
- **WHEN** a cost-reduction candidate is expected to make work more expensive in another axis or lower quality or speed
- **THEN** the negative expected impact remains visible and the standard owner decision and experiment guardrails apply

#### Scenario: Safety overrides cost score
- **WHEN** an active P0/P1 or security defect exists alongside cost candidates
- **THEN** that safety path outranks ordinary cost score selection

#### Scenario: No cost candidate
- **WHEN** no candidate has a justified cost gap
- **THEN** the lane records the no-path decision and creates no issue or Change

#### Scenario: Cost lane creates no ledger
- **WHEN** the economics lane finishes
- **THEN** raw cost evidence and history stay in local state and the public record uses the shared issue, HTML rationale and conditional Change

### Requirement: Shared lane scoring rule
Economics and quality lanes SHALL score candidates 0-3 for F frequency, I impact per occurrence, S scope, E evidence strength, M effort and R verification risk, each with evidence. `value = (F + 1) * (I + 1) * (S + 1) * (E + 1)`; `cost = (M + 1) * (R + 1)`; `priority = value / cost`. Missing evidence makes a candidate ineligible; the score is a ranking aid.

#### Scenario: Complete scoring
- **WHEN** a lane candidate has six evidence-backed values
- **THEN** the lane records value, cost and priority for selection

#### Scenario: Lane protocol lacks anchors
- **WHEN** the economics or quality lane protocol does not fix its factor anchors before scoring
- **THEN** scoring and selection are blocked with a protocol error

#### Scenario: Incomplete scoring
- **WHEN** any factor lacks an evidence reference
- **THEN** the candidate is ineligible and the gap is recorded

### Requirement: Quality improvement lane
Every RetroRun SHALL have a quality lane after pattern discovery. It SHALL audit local correctness, review, rework, test and rollback evidence, apply the shared scoring rule with quality-specific anchors, select and publish the highest-priority eligible candidate through the shared issue and HTML path, record rejected candidates and create no separate ledger. Active P0/P1, security or reliability defects override ordinary score selection.

#### Scenario: Quality candidate is scored
- **WHEN** a quality candidate has six evidence-backed values
- **THEN** the lane records value, cost and priority and selects the highest-priority eligible candidate

#### Scenario: Selected quality candidate is published
- **WHEN** the quality lane selects a candidate
- **THEN** the issue state block records lane kind, factors, score, rejected-candidate summary and expected impact, and the HTML rationale carries the full register

#### Scenario: Active quality defect overrides score
- **WHEN** an active P0/P1, security or reliability defect exists
- **THEN** that quality path is surfaced before ordinary score-based candidates

#### Scenario: Quality gain has a tradeoff
- **WHEN** a quality candidate is expected to increase cost or slow work
- **THEN** the cost or speed impact remains visible and the standard owner decision and experiment guardrails apply

#### Scenario: Missing quality evidence
- **WHEN** a candidate's frequency, severity, scope or another factor lacks evidence
- **THEN** the candidate is ineligible and the gap is recorded

### Requirement: Expected impact estimate
Every published hypothesis and refactoring candidate SHALL carry a pre-implementation expected impact estimate for economics/savings, speed and quality. Each state-block axis MUST be -3..+3 or unknown with a basis and overall evidence grade; missing axis or basis blocks publication. Zero is neutral and distinct from unknown. Issue and HTML rationale MUST show symbols; estimates MUST NOT be rewritten after measurement.

#### Scenario: Mixed impact is shown
- **WHEN** a hypothesis is expected to speed work, cost more and leave quality neutral
- **THEN** the issue and rationale show `Скорость: +++`, `Экономия: --` (more expensive) and `Качество: 0`, and the state block stores signed values

#### Scenario: Neutral differs from unknown
- **WHEN** an axis is expected to have no material change or has insufficient basis for a direction
- **THEN** neutral displays `0` and unknown displays `?`; unknown is not counted as neutral or positive

#### Scenario: Missing impact field blocks publication
- **WHEN** a draft hypothesis lacks one of the three axes or its basis
- **THEN** publication is blocked and the issue is not created partially

#### Scenario: Estimate is not observed evidence
- **WHEN** an experiment observes an outcome different from the original estimate
- **THEN** the original expected estimate remains in revision history and observed results are recorded separately in the issue state and rationale

### Requirement: Multi-axis portfolio priority
After safety and hard overrides, cross-lane ordering SHALL prefer candidates with no material negative axis (`<= -2`) over candidates with one, then more positive axes (`>= +1`), higher signed net impact over known axes, fewer unknown axes, lane score/evidence and lower effort. Negative and unknown axes MUST remain visible. Portfolio priority MUST NOT replace a lane's own rule, override a guardrail or decide for the owner.

#### Scenario: Multi-axis candidate is preferred
- **WHEN** two otherwise comparable eligible candidates differ only in expected impact
- **THEN** the candidate improving two axes is surfaced before the single-axis candidate

#### Scenario: Large single-axis gain still matters
- **WHEN** a single-axis candidate has much stronger lane evidence or score than a weak multi-axis candidate
- **THEN** both are shown with lane scores and the owner can choose the stronger single-axis candidate

#### Scenario: Negative tradeoff stays visible
- **WHEN** speed is `+3`, economics is `-2` and quality is `0`
- **THEN** the candidate has one positive axis, the higher cost is shown, and it is not presented as multi-axis improvement

#### Scenario: Unknown is not a benefit
- **WHEN** economics is unknown, speed is `+1` and quality is `0`
- **THEN** only speed counts as positive, unknown remains visible, and it is not treated as neutral or as a benefit

#### Scenario: Hard override remains first
- **WHEN** a P0/P1 or security hard override exists
- **THEN** it outranks portfolio preference, and a refactoring lane still selects its highest-ROI eligible path under its own rule

### Requirement: Implementation cost estimate and issue header
Every published hypothesis or refactoring candidate SHALL carry an implementation-cost estimate on a three-level ordinal scale: low `$`, medium `$$`, high `$$$`, or unknown `?`, with a short basis. The issue body SHALL start with a concise summary followed immediately by all four visible parameters: `Скорость`, `Экономия`, `Качество` and `Стоимость реализации`, rendered with the defined symbols. The state block stores the canonical values; a missing parameter or basis MUST block publication.

#### Scenario: Four parameters are in the issue header
- **WHEN** the owner opens a hypothesis issue
- **THEN** immediately after the concise summary they see `Скорость: +++`, `Экономия: --`, `Качество: 0` and `Стоимость реализации: $$` (or the values for that hypothesis) before the detailed sections

#### Scenario: Implementation cost uses three levels
- **WHEN** the estimate is low, medium or high
- **THEN** the issue and rationale display `$`, `$$` or `$$$`; an inadequate basis displays `?` and remains visibly different from a known level

#### Scenario: Cost is separate from savings
- **WHEN** expected economics is negative (`--`, more expensive) and implementation cost is medium
- **THEN** both `Экономия: --` and `Стоимость реализации: $$` appear, and the cost estimate is not treated as the savings axis

#### Scenario: Missing header estimate
- **WHEN** the draft issue lacks the implementation-cost value or any required basis
- **THEN** publication is blocked and no partial issue is created

#### Scenario: Header is readable without the rationale
- **WHEN** the owner reads only the issue body
- **THEN** the first summary and the four-parameter header identify the expected stakes and implementation cost before detailed evidence

### Requirement: Fresh local metrics before hypothesis review
Before evaluating active hypotheses, the run SHALL collect fresh local metric aggregates up to a fixed cutoff, persist them in the local aggregate store and regenerate the PC dashboard. Metrics MUST come from the local Observability/Statistics data and `sessionQuery`; service retro sessions, DSH subagents and Codex MUST be excluded. Missing, stale or partial data MUST be reported and MUST NOT be treated as proof of effectiveness or absence.

#### Scenario: Metrics precede due-hypothesis evaluation
- **WHEN** a hypothesis review date is due
- **THEN** the run evaluates it only after fresh aggregates for the same cutoff have been collected and stored

#### Scenario: Incomplete metric coverage
- **WHEN** the metric collector cannot read part of the requested window
- **THEN** the run reports the gap, does not infer improvement and does not automatically keep the hypothesis

### Requirement: SDLC helicopter view
Each run SHALL build a bounded, derived end-to-end SDLC view from existing local evidence: stage flow/lead time, wait, WIP/handoffs/rework, quality/defects, economics/cost, reliability, architecture/code health and release/operations feedback. The per-PC dashboard MUST show a labeled helicopter section; local technical state/history carries the raw view. Missing or unobserved stages MUST be recorded as gaps, never as zero or green.

#### Scenario: Whole-process snapshot
- **WHEN** fresh metrics and available repository/review/release evidence cover the cutoff
- **THEN** the helicopter view records end-to-end stages, flow/quality/economics/reliability/code-health signals, window/cutoff, definitions, counts, coverage, exclusions, gaps and trend as a derived local view

#### Scenario: Stage is unobserved
- **WHEN** the project has no deployment or incident data for a stage
- **THEN** the view marks that stage unobserved/gap and does not infer zero defects, zero wait or safety

#### Scenario: View is not a new ledger or central service
- **WHEN** the dashboard or local history is inspected
- **THEN** the helicopter view is rendered from local aggregate state/Hindsight/Git and no separate SDLC Markdown ledger, central service or detailed cross-PC database exists

### Requirement: Helicopter view for hypothesis generation
Before candidate discovery, the run SHALL identify the end-to-end constraint, bottlenecks and feedback loops from the helicopter view, use them to seed or reframe candidates, and avoid preferring a local non-constraint optimization that shifts cost, delay, defects, WIP or risk elsewhere; safety/hard overrides still win. Codex formation/RCA and selection review MUST assess that helicopter context; a candidate without a whole-system assessment MUST NOT be selected or published.

#### Scenario: Local symptom is not the bottleneck
- **WHEN** a lane proposes a locally plausible optimization that does not address the observed SDLC constraint and may shift delay or cost elsewhere
- **THEN** it is deprioritized or reframed with the whole-system tradeoff visible, unless a safety/P0 override applies

#### Scenario: Candidate lacks helicopter assessment
- **WHEN** a candidate draft has no system-constraint analysis, cross-stage expected effects, counter-metrics or pre-mortem
- **THEN** Codex selection and publication block it until the assessment is added and reviewed

#### Scenario: Multi-axis whole-system candidate
- **WHEN** two comparable eligible candidates exist and one improves the actual system constraint across more positive axes without material harm
- **THEN** the helicopter context and portfolio ordering surface that candidate first, while lane formulas and owner decision remain

### Requirement: Helicopter validation before publication
Before selecting or publishing any candidate, the run and Codex SHALL validate it against the current helicopter view: it must name the actual end-to-end constraint, cross-stage/counter-metric risks and coverage gaps. A material whole-system conflict or missing helicopter assessment MUST block publication or require reframing before review.

#### Scenario: Candidate conflicts with whole-system constraint
- **WHEN** a candidate's helicopter assessment shows a material downstream or cross-stage conflict with the current view
- **THEN** publication is blocked until the candidate is reframed or its conflict is resolved; safety/P0 overrides remain explicit

#### Scenario: Assessment is absent or stale
- **WHEN** the issue draft lacks the current helicopter assessment or it does not match the evidence/cutoff being published
- **THEN** Codex selection and publication block the candidate

#### Scenario: Pre-publication and validation checks are separate
- **WHEN** a candidate passes the pre-publication helicopter check and is later measured
- **THEN** the approved protocol still carries counter-metrics/guardrails for the due-evaluation helicopter check; passing the first does not bypass the second

### Requirement: Helicopter guardrails for validation
Every hypothesis, rationale and approved protocol SHALL state the system constraint, cross-stage effects, counter-metrics, downstream pre-mortem, coverage gaps and applicability. Validation MUST judge the primary metric with these guardrails; local gain with material downstream regression MUST NOT be `adopted`. Missing mandatory protocol coverage blocks adoption; optional overview gaps stay visible and do not veto an unrelated hypothesis.

#### Scenario: Local metric improves but system worsens
- **WHEN** a local metric improves while end-to-end lead time, downstream cost, rework, defect escape, reliability or architecture guardrails materially regress
- **THEN** the result is not `adopted`; it is `mixed`, `inconclusive` or rollback according to the approved rule and safety vetoes

#### Scenario: Helicopter coverage is missing
- **WHEN** mandatory helicopter evidence required by the approved protocol is missing or unreadable during validation
- **THEN** positive adoption is blocked and the gap is reported; missing data is not neutral

#### Scenario: Optional helicopter overview is missing
- **WHEN** only optional overview helicopter signals are missing and all mandatory protocol guardrails are present
- **THEN** the gap stays visible, the unrelated hypothesis may proceed on its approved rule, and the gap is never rendered as zero/green

#### Scenario: Per-PC helicopter guardrails
- **WHEN** a shared hypothesis runs on several PCs
- **THEN** each PC reports its own outcome and helicopter guardrail results through existing receipts and the global decision respects them; no majority vote overrides a material whole-system regression

#### Scenario: Post-adoption second-order regression
- **WHEN** the ongoing helicopter view later shows a material regression or delayed side effect from an adopted change
- **THEN** a linked follow-up/owner review is opened (or a new hypothesis/Change when appropriate) and reversal follows bounded automatic/owner rules; history is not silently rewritten

#### Scenario: Local post-adoption monitoring
- **WHEN** the dashboard is regenerated for a later period
- **THEN** the helicopter view shows the adopted change's trend and counter-metrics, with missing coverage visible

#### Scenario: Refactoring reaches verification without measuring
- **WHEN** a refactoring candidate passes behavior oracles and ratchet but its approved helicopter guardrail regressed or mandatory helicopter coverage is missing
- **THEN** it is not recorded `adopted`; it follows the approved rule (mixed/inconclusive/hold/rollback) until the guardrail and coverage are resolved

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
- **THEN** the issue remains `inconclusive`; after exposure ends with verified rollback or recorded non-exposure the responsible writer may close it without any automatic `adopted`, `ineffective` or `rolled_back` transition, and closure is refused while an exposure lacks verified disposition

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
Each participating PC SHALL publish at most one compact, schema-versioned aggregate result receipt per hypothesis, protocol revision, participant id and round to the bound issue. Receipts MUST use a stable opaque participant id and protocol-defined aggregates, coverage, guardrails, local outcome and action. Raw sessions, quotes, secrets, absolute paths and unrelated project names MUST NOT be published.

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

### Requirement: Exposure status receipts
Each PC SHALL publish append-only bounded `exposure` receipts (`active`, `paused`, `stopped`, `not_exposed`) with participant id, protocol revision, sequence, observed/effective timestamps, confirmed exposure start, freshness horizon and reason. It MUST publish on start/change and refresh a fresh status on every daily run while active. Latest valid event per participant wins; stale, unreadable or absent status is `unknown`, never confirmed live. Exposure receipts MUST NOT count as round results.

#### Scenario: Exposure starts before first result
- **WHEN** a PC starts exposure before any result round completes
- **THEN** it publishes an `exposure: active` receipt and the aggregator can show live testing with that participant count before the first result arrives

#### Scenario: PC stops or pauses after a result
- **WHEN** a participant stops or pauses its exposure after a result receipt
- **THEN** a newer exposure receipt changes its current status to stopped/paused without changing the result or creating another result for that round

#### Scenario: PC becomes unreachable or stale
- **WHEN** no fresh exposure receipt arrives before `valid_until`
- **THEN** that participant becomes unknown and is not counted as confirmed live; live may remain for other fresh confirmed active participants with unknown shown separately

#### Scenario: Out-of-order exposure events
- **WHEN** exposure receipts arrive out of order or are duplicated
- **THEN** only the latest valid sequence/timestamp per participant wins and identical duplicates count once

### Requirement: Separate safety and rollback receipts
Safety and rollback events SHALL be append-only receipts with their own event keys. They MAY follow a result receipt, another safety event or a recorded outcome and MUST NOT alter an earlier result. Safety receipts MUST report trigger, local action, status and evidence; rollback receipts MUST identify an order and one attempt with verification status. Multiple rollback attempts MUST remain traceable.

#### Scenario: Result then rollback confirmation
- **WHEN** a PC has published its result and later verifies an ordered rollback
- **THEN** it appends a separate rollback receipt with the order and attempt ids, and the aggregator records the disposition without treating the result as a conflicting duplicate

#### Scenario: Failed rollback followed by success
- **WHEN** a rollback attempt fails and a later retry verifies rollback
- **THEN** both attempt receipts remain append-only and the latest verified attempt resolves the PC disposition

#### Scenario: Safety event follows an unknown result post
- **WHEN** a result post has an unresolved outcome and the PC then observes a guardrail violation
- **THEN** the local safety action executes and a safety receipt is queued under its own key even though the result event remains blocked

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
An ambiguous receipt post SHALL keep a pending local record for that event key and read back by that key. The PC MUST NOT retry that event under the same or a new key until the previous outcome is proven non-posting or a verified idempotency contract makes a same-key retry safe. Independent event keys MAY proceed, and local safety actions MUST NOT wait for receipt publication.

#### Scenario: Receipt response is lost or repeated
- **WHEN** a receipt post times out and the same result is read back or appears twice
- **THEN** the pending record stays blocked until read-back or proof resolves it, no new post is sent, and the aggregator counts any identical receipt once

#### Scenario: Independent safety receipt while result is unknown
- **WHEN** one event key is blocked by `receipt_unknown`
- **THEN** a separate safety or rollback event key can still be queued and published once its own submission is safe, without resolving or replacing the blocked event

### Requirement: Preapproved multi-PC decision rule
Before exposure, the approved protocol SHALL fix protocol revision, expected participant ids, unit of analysis, metric, sample and coverage, round window and cutoffs, reporting deadline, guardrail thresholds and decision rule for benefit, regression, heterogeneity and missing data. Sessions on one PC MUST NOT count as independent PCs. The rule MUST NOT be chosen after results, and effect results from different revisions MUST NOT be combined.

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

### Requirement: Event reconciliation outside due review
The daily run SHALL reconcile participant events for every bound shared hypothesis with a receipt, recorded outcome, safety hold or rollback obligation, including `inconclusive`, `mixed`, final-state and closed issues. Reconciliation MUST NOT recompute or silently change a recorded evidence outcome. Closed or locked comments leave events queued locally while local safety executes.

#### Scenario: Late receipt after a recorded outcome
- **WHEN** a valid result receipt arrives after `inconclusive`, `mixed`, `adopted`, `ineffective` or `rolled_back` was recorded
- **THEN** the event is appended and reported without changing that outcome or making the hypothesis due for effectiveness review

#### Scenario: Late guardrail harm
- **WHEN** a late safety receipt reports guardrail harm after an outcome was recorded
- **THEN** the PC executes its approved local safety action, the aggregator sets a safety hold and the owner reviews it without silently rewriting the recorded evidence outcome

#### Scenario: Closed issue rejects comments
- **WHEN** the bound issue is closed or locked and rejects a new receipt comment
- **THEN** the event remains queued locally and visible to the owner, the PC does not reopen or recreate the issue, and local safety still executes

#### Scenario: Non-due hypothesis has a pending event
- **WHEN** the daily run finds a queued receipt for a hypothesis not due for effectiveness review
- **THEN** reconciliation processes the receipt or safety obligation without adding that hypothesis to due analysis

### Requirement: Event intake and settlement
The aggregator SHALL keep intake active until each exposed participant individually has a settled receipt covering all received events for the terminal generation or an owner-recorded intake gap naming that same participant. A PC MUST NOT settle while an earlier local event is pending or unresolved. A late delivery MUST reopen intake for its participant and MAY set a hold or rollback obligation without changing the recorded evidence outcome.

#### Scenario: Last rollback arrives before delayed safety
- **WHEN** a rollback confirmation arrives before a still-pending safety event from the same PC
- **THEN** the PC has not settled because its local safety event is unresolved, the aggregator keeps intake open after `rolled_back`, and a later run processes the safety event without recomputing the recorded evidence outcome

#### Scenario: Next run after a terminal state or closure
- **WHEN** intake remains active for a hypothesis in `rolled_back`, `adopted`, `mixed` or a closed issue
- **THEN** the next daily run reconciles its events without adding it to due effectiveness review

#### Scenario: All participants settle
- **WHEN** every exposed participant has a settled receipt whose `through_seq` covers its highest received event and confirms the current terminal generation
- **THEN** the intake obligation ends until a later event reopens it

#### Scenario: Settlement conflicts with a pending event
- **WHEN** a settled receipt claims a sequence lower than an unresolved or pending local event
- **THEN** settlement is invalid, the intake remains open and the unresolved event must be published or otherwise resolved

#### Scenario: Owner records unreachable participant
- **WHEN** the owner records an explicit intake gap for an unreachable exposed participant after review
- **THEN** the gap remains visible, applies only to that named participant, never verifies rollback or an exposure disposition, and a later delivered event reopens intake for that participant

#### Scenario: One participant has a gap while another has pending safety
- **WHEN** the owner records an intake gap for unreachable PC A while reachable PC B has a rollback delivered and a safety event still pending
- **THEN** intake remains active for B, whose safety must still be delivered and processed before closure; the gap for A does not complete or waive B's settlement obligation

### Requirement: Protocol revisions preserve exposure obligations
A protocol revision SHALL change effect calculation only. Exposures, safety holds and rollback obligations from earlier revisions MUST remain tracked until verified rollback or recorded verified non-exposure. Removing a PC from a new expected set MUST NOT discharge an old obligation. Late safety from an earlier revision MUST remain actionable against the current revision.

#### Scenario: Excluded PC reports late harm from an earlier revision
- **WHEN** a new revision omits a previously exposed PC and that PC later reports a guardrail violation for the old revision
- **THEN** the old obligation remains, the late safety event blocks adoption of the current revision and its rollback must be verified

#### Scenario: Rollback unverified on an excluded participant
- **WHEN** global rollback is verified on current participants but an earlier exposed PC has unresolved or failed rollback
- **THEN** the trial is not recorded as `rolled_back` and the obligation remains visible across revisions

#### Scenario: Old effect results are excluded
- **WHEN** a round uses the current revision and receipts exist for an earlier revision
- **THEN** effect calculation excludes the older results but safety and rollback obligations from it remain active

### Requirement: Outcome precedence
An unresolved safety hold or pending rollback MUST dominate evidence outcomes. Without an active hold or pending rollback, missing, invalid, conflicting or integrity-gapped required receipts at the deadline SHALL yield `inconclusive`, even when partial results look positive or mixed. Complete valid receipts alone MAY yield `mixed`.

#### Scenario: Mixed partial results with one missing PC
- **WHEN** one PC improves, another regresses and a third required receipt is missing at the deadline with no active safety hold
- **THEN** the outcome is `inconclusive`, not `mixed` or `adopted`

#### Scenario: Missing receipt and guardrail violation together
- **WHEN** one PC reports a guardrail violation and another required PC is missing at the deadline
- **THEN** the global outcome remains non-terminal under the safety hold rather than being finalized as `inconclusive`, `mixed` or `adopted`

### Requirement: Owner authority limits
The owner MAY order or retry rollback, revise scope or protocol, reopen measurement, record an unreachable intake gap and reassign a fenced writer. The owner MUST NOT declare unverified rollback complete, adopt against a guardrail or missing-evidence veto, or choose a rule after results. An unresolved failed rollback remains non-terminal after owner review.

#### Scenario: Owner reviews a failed rollback
- **WHEN** the owner reviews an unresolved `rollback_failed` disposition
- **THEN** the issue remains non-terminal and the owner cannot record `rolled_back`, close completion or declare that PC rolled back without a verified attempt

#### Scenario: Owner attempts adoption against a veto
- **WHEN** a guardrail violation is unresolved or required receipts are missing
- **THEN** the owner cannot record `adopted` or waive the veto and must roll back, resolve the safety hold or reopen an approved round

### Requirement: Exposure disposition and trial closure
The trial SHALL close only after every exposed PC has a verified disposition for the final decision: retained use for `adopted` or an approved scope, or verified rollback or recorded non-exposure for withdrawal. Successful `adopted` requires no rollback. Unresolved safety holds or pending rollbacks MUST block adoption and closure. An intake gap covers only its named participant's intake and MUST NOT substitute for that participant's or another's verified exposure disposition.

#### Scenario: Successful adoption closes without rollback
- **WHEN** the pre-approved rule succeeds for the scope, no safety hold or pending rollback exists, and every exposed PC has a verified retained disposition and settled intake or recorded intake gap
- **THEN** the trial may close as `adopted` without any rollback

#### Scenario: Adoption with an open safety or rollback obligation
- **WHEN** an exposed PC still has an unresolved safety hold or pending rollback
- **THEN** adoption and closure are refused even when primary metrics improve

#### Scenario: Inconclusive trial closure
- **WHEN** the owner stops an inconclusive trial after every exposed PC has verified rollback or recorded non-exposure
- **THEN** the issue may close as inconclusive without being relabeled `adopted`, `ineffective` or `rolled_back`, subject to settled intake or a recorded intake gap

#### Scenario: Failed rollback blocks closure
- **WHEN** an exposed PC lacks a verified exposure disposition because its rollback failed or remains unverified
- **THEN** trial closure is refused and the issue remains non-terminal

### Requirement: Mixed outcomes and guardrail safety
A guardrail violation on any PC SHALL stop local exposure, allow only pre-approved local rollback and block global adoption. The aggregator SHALL set a global safety hold until resolved. Heterogeneous results with complete valid receipts MUST NOT be decided by majority: the global outcome SHALL be `mixed` or a preapproved conditional adoption. Global rollback SHALL require verified rollback on every exposed PC.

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

### Requirement: Hypothesis labels
At publication every hypothesis issue SHALL carry `retro`, `openspec-explore-review`, exactly one derived `retro:status-*` label from the controlled set, at least one controlled theme label and exactly one `retro:confidence-*` label. Multiple themes are allowed. Missing, duplicate, unknown or legacy labels block publication; canonical state, dates and priority remain state fields.

#### Scenario: Hypothesis concerns two themes
- **WHEN** a hypothesis is expected to improve both performance and quality
- **THEN** its issue carries `retro`, `openspec-explore-review`, exactly one `retro:status-proposed` label, `performance`, `quality` and exactly one `retro:confidence-*` label

#### Scenario: Legacy or missing labels
- **WHEN** a draft misses `openspec-explore-review`, a status/theme/confidence label, has multiple status labels or uses legacy `retro:repeat` or `retro:hot`
- **THEN** the publisher blocks publication and reports the label defect

#### Scenario: Issue is published already reviewed
- **WHEN** a hypothesis issue is created after the Explore-equivalent lead-and-Codex review
- **THEN** it carries `openspec-explore-review` immediately and never `openspec-explore`; the owner does not run `/openspec-explore` on it again

#### Scenario: Review marker is not a command
- **WHEN** the issue workflow observes only `openspec-explore-review` without an OpenSpec intent label
- **THEN** no Explore phase starts; if the owner later adds an OpenSpec intent, the issue workflow manages only its own phase labels, preserves `retro` and `retro:status-*`, and the retro state block remains retro authority

### Requirement: Derived status label
Exactly one `retro:status-*` label SHALL be derived from canonical state and testing status: `retro:status-proposed`, `retro:status-accepted`, `retro:status-implementing`, `retro:status-measuring`, `retro:status-live`, `retro:status-paused`, `retro:status-adopted`, `retro:status-rejected`, `retro:status-ineffective`, `retro:status-inconclusive`, `retro:status-mixed` or `retro:status-rolled-back`. The label is a read-only projection, never a command or canonical state.

#### Scenario: Lifecycle maps to one label
- **WHEN** canonical state changes through the lifecycle
- **THEN** exactly one label follows precedence: active safety hold/state conflict/explicit pause/unverified rollback maps to paused first; otherwise terminal/recorded outcome maps to its named label; otherwise `measuring` maps to live iff at least one PC has fresh confirmed active exposure, and to measuring otherwise

#### Scenario: Partial known and unknown exposure
- **WHEN** one PC has fresh confirmed active exposure and another is stale or unreachable while state is measuring and no higher-priority blocker applies
- **THEN** the label is live, the card says `Тестируется на бою: да — 1 из 2 ПК подтверждено; 1 неизвестно`, and the unknown PC is not counted as confirmed active or treated as harmless

#### Scenario: Unknown exposure is never live
- **WHEN** no PC has fresh confirmed active exposure, one or more are unreadable or unconfirmed, and no active hold/conflict/pause/unverified rollback applies
- **THEN** the issue is not labelled live and the status header MUST show `Тестируется на бою: неизвестно` while any exposure is unknown; `нет` is shown only when all required exposure is known inactive

#### Scenario: Outcome before exposure stops
- **WHEN** `inconclusive` is recorded because a required PC is missing, or `mixed`/`ineffective` is recorded while a participant's exposure is still active or disposition unverified
- **THEN** with no higher-priority hold/conflict/pause/unverified rollback the status label is the named evidence outcome, but the card's live-test line still shows active/paused/unknown exposure and unfinished dispositions; it does not claim testing stopped. With an unverified rollback or hold the label is paused and the recorded outcome remains separately visible

#### Scenario: Blocked measurement is not paused by itself
- **WHEN** a refactoring candidate waits for gate 2 or an accepted Change is blocked by another gate and no safety hold/state conflict/explicit pause/unverified rollback exists
- **THEN** its label stays accepted/implementing, the card says no live test and names the waiting gate

#### Scenario: Late hold or rollback failure
- **WHEN** a late safety event or unverified rollback affects an already recorded outcome
- **THEN** the label becomes paused while the header retains the recorded outcome separately; after the blocker resolves, the label returns to the recorded outcome

#### Scenario: Terminal status survives closure
- **WHEN** a hypothesis ends as `adopted`, `rejected`, `ineffective`, `inconclusive`, `mixed` or `rolled_back`
- **THEN** its terminal status label remains visible with the final reason after closure

#### Scenario: Status label is repaired from state
- **WHEN** a user manually edits, duplicates or removes the status label
- **THEN** no transition occurs and the next reconciliation restores the label derived from the canonical state

#### Scenario: Live projection spans old-revision obligations
- **WHEN** canonical state is `measuring`, a higher-priority hold/conflict/pause/unverified rollback is absent, and a PC exposed under an earlier protocol revision still has a fresh active exposure receipt after a new revision excludes it while the new cohort has not started
- **THEN** the label is live; the card shows the current cohort count (0 active) and the legacy obligation (1 active); the old PC still counts for live, not for the new effect calculation

#### Scenario: Recorded outcome with still-active legacy exposure
- **WHEN** canonical state is `inconclusive`, `mixed` or `ineffective`, a higher-priority blocker is absent, and an old-revision or current PC still has fresh confirmed active exposure
- **THEN** the status label remains the recorded outcome, while the card still shows active/unknown exposure and the unfinished disposition; it is not relabelled live

#### Scenario: Blockers outrank live and recorded outcome
- **WHEN** an old-revision or current participant remains active but an active hold/state conflict/explicit pause/unverified rollback exists; or an evidence outcome is recorded while such a blocker exists; or gate wait and state conflict coexist
- **THEN** the label is paused; the header says `приостановлено` with the blocker, preserves any recorded outcome separately and still shows active/unknown exposure counts; gate conflict does not masquerade as accepted/implementing or live

#### Scenario: Legacy exposure becomes stale
- **WHEN** a PC excluded from the current cohort but still under an old exposure obligation stops sending fresh exposure status
- **THEN** its exposure becomes unknown, is shown as unknown legacy exposure and is not counted as confirmed active

#### Scenario: Late exposure event from old revision
- **WHEN** an exposure receipt from an older revision arrives after the new revision started
- **THEN** it updates only the live/exposure projection and rollback obligation; it does not enter the new revision's effect calculation

### Requirement: Status header and decision history
The issue body SHALL show a concise summary and four impact parameters, followed immediately by a status card. The card MUST show phase, live-test status and counts, latest decision/outcome with reason, decider/time/evidence, next action/review and update time. Every material transition SHALL append a reason/evidence decision entry; missing reasons MUST block transition or closure.

#### Scenario: Owner reads one issue
- **WHEN** the owner opens a hypothesis issue
- **THEN** the summary, four impact parameters and status card show whether it is proposed, accepted, implementing, live-testing, paused or ended, and why

#### Scenario: Live test is visible
- **WHEN** testing is active on two of three PCs in canonical measuring state and no higher-priority blocker applies
- **THEN** the issue has `retro:status-live` and the card says `Тестируется на бою: да — 2 из 3 ПК`, with exceptions/paused participants and next review visible

#### Scenario: Paused or not live is explicit
- **WHEN** a safety hold, state conflict, gate wait or missing exposure confirmation blocks testing
- **THEN** the card says `Тестируется на бою: нет`, `неизвестно` or `приостановлено` with the reason and the label follows precedence; with no higher-priority blocker a gate wait keeps accepted/implementing, while a coexisting hold/conflict/pause/unverified rollback makes it paused

#### Scenario: Final outcome shows why
- **WHEN** a hypothesis is adopted, rejected, ineffective, inconclusive, mixed or rolled back
- **THEN** the header names the outcome and its reason, decider, evidence and post-mortem status; the live-test line is computed independently (no for adopted/rejected/rolled_back, actual still-open exposure for ineffective/mixed/inconclusive, paused/unknown when applicable)

#### Scenario: Missing outcome reason blocks closure
- **WHEN** a terminal transition or closure has no non-empty decision reason/evidence
- **THEN** the transition/closure is refused and the defect is reported

#### Scenario: Owner can reconstruct history
- **WHEN** the issue is opened after closure
- **THEN** the append-only decision entries remain available and the header mirrors the latest material decision

### Requirement: Status consistency and ownership
Only the designated responsible writer/aggregator SHALL update the state block, generated status card and derived status label under the claim/fencing rules. A transition is complete only after all three are written and read back; partial writes remain pending and are repaired without changing the decision. Manual edits never change lifecycle state.

#### Scenario: Partial status write
- **WHEN** the state block updates but the status label or header write fails
- **THEN** the transition is not complete, a pending action is recorded, a retry repairs all three idempotently and no duplicate decision entry is appended

#### Scenario: Header or label drifts
- **WHEN** a manual edit makes the header or label disagree with the state block
- **THEN** the writer restores the derived view from the canonical state and records no new lifecycle decision

#### Scenario: Issue workflow changes OpenSpec labels
- **WHEN** the owner starts an OpenSpec phase on a retro issue
- **THEN** only the OpenSpec marker changes, while retro status/theme/confidence labels and the retro state block remain authoritative for retro

### Requirement: Protected hypothesis closure
While the retro lifecycle controls an issue, closing-directive references (`Fixes`, `Closes`, `Resolves`) MUST NOT be used in its Change, PR, commits or release notes; `Refs #N` or a plain link is used. Merge, release, archive, phase completion and CI MUST NOT close it. Release closeout SHALL skip any issue carrying `retro`, post no closeout comment and report the skip.

#### Scenario: Release closeout sees a retro issue
- **WHEN** a stable release closeout finds an open issue labelled `retro` even with a stray `Fixes #N` in an archived proposal
- **THEN** closeout skips it without closing or commenting, reports the protected skip and remains idempotent; the release is not treated as retro completion

#### Scenario: Implementation merge or release happens
- **WHEN** a linked Change merges, archives or releases while the hypothesis is live, measuring or terminal awaiting owner closure
- **THEN** the retro issue remains open until its responsible writer or owner closes it after the final decision reason

#### Scenario: Retro Change templates avoid closing directives
- **WHEN** a Change or PR for a retro hypothesis is generated or reviewed
- **THEN** it uses `Refs #N` or a plain link and never a closing directive in proposal, PR body, commits or release notes

#### Scenario: Controlled templates cannot prevent external native closure
- **WHEN** a manually/agent-authored PR uses a closing keyword or a development-side closing link despite the controlled templates
- **THEN** tracker-native merge auto-close is external behavior the retro plugin cannot veto; the resulting external closure is detected as a state conflict and the controlled workflow is fixed to stop emitting the link

#### Scenario: External closure before final decision
- **WHEN** an external actor or automation closes a retro issue while its lifecycle is not terminally closed
- **THEN** it is a state conflict: local safety and receipts continue, no automatic outcome is invented, and the owner or responsible writer resolves and reopens if needed

#### Scenario: Only writer or owner closes
- **WHEN** the final recorded decision has a reason and required verified dispositions are complete
- **THEN** only the designated responsible writer or owner closes the issue, with the final outcome label/header/log preserved; CI and phase tools never close it

### Requirement: Explore-equivalent hypothesis output
New hypothesis formation SHALL be an Explore-equivalent investigation: independent lead and Codex drafts, evidence and feasibility checks, alternatives, no implementation, and one or more issues published in the repositories that own the changes. It MUST NOT produce only a chat report, and every issue is published as already reviewed with `openspec-explore-review`.

#### Scenario: One day yields several issues
- **WHEN** several distinct hypotheses survive the review after deduplication
- **THEN** each issue is published in the repository that owns its change, so the public result is the set of issues rather than a chat-only report

#### Scenario: Hypotheses belong to different repositories
- **WHEN** one hypothesis is a project-local improvement and another is a DSH/setup finding
- **THEN** each is published to its respective tracker with its own rationale, labels and review marker

#### Scenario: No issue survives
- **WHEN** no hypothesis survives Codex review and deduplication
- **THEN** no issue is published and the no-hypothesis decision is recorded only in private run state

#### Scenario: Issue already explored
- **WHEN** the owner opens a published retro hypothesis issue
- **THEN** its `openspec-explore-review` label and body show the exploration is complete, with no need to invoke `/openspec-explore` again

### Requirement: Hindsight pattern discovery and evidence threshold
The run SHALL use only provenance-verified local Hindsight candidates. A candidate SHALL become eligible for hypothesis synthesis only after at least two independent local cases in at least two distinct root sessions are verified with adequate coverage, counterexamples and no unresolved coverage gap. Repeated attempts inside one case MUST NOT add cases; proof counts MUST NOT substitute for independent-case counts. Recurring evidence MUST update the canonical issue.

#### Scenario: Repeated failure inside one case
- **WHEN** Hindsight reports the same failure three times inside one root session and one independent case
- **THEN** the candidate remains ineligible for hypothesis synthesis

#### Scenario: Two independent cases
- **WHEN** two independent root sessions confirm the same mechanism and coverage is adequate
- **THEN** the candidate becomes eligible for RCA and hypothesis synthesis

### Requirement: Mandatory RCA before hypothesis publication
Before publishing a hypothesis, the run SHALL produce a joint lead-and-Codex RCA with mechanism, evidence, alternatives, counterexamples, key cause, earliest controllable stage, causal confidence and falsifier. Only a confirmed RCA MAY produce a hypothesis; an inconclusive or unresolved RCA MUST leave the pattern without a hypothesis. The rationale lives in the versioned HTML document and Hindsight references, not a separate ledger.

#### Scenario: RCA is inconclusive
- **WHEN** the evidence does not support a key cause or an alternative remains equally plausible
- **THEN** no hypothesis issue is published and the pattern remains available for later investigation

#### Scenario: RCA is confirmed
- **WHEN** the lead and Codex both confirm a supportable key controllable cause and alternatives/counterexamples are documented
- **THEN** a hypothesis with that mechanism and an earlier intervention may be published for review

#### Scenario: Codex does not confirm RCA
- **WHEN** Codex reports an unresolved alternative, missing falsifier or unsupported mechanism
- **THEN** the pattern remains without a hypothesis until the evidence or RCA is revised and re-reviewed

### Requirement: Self-contained hypothesis issue
Each hypothesis SHALL be published as one issue in the target tracker. Its body MUST state the problem, evidence summary, scope, intervention, primary metric, success criterion, guardrails, review date, risks, current state and the decision required from the owner. The issue MUST remain the public status and owner-decision record until rejection or final outcome, with one responsible writer.

#### Scenario: Owner can decide without the attachment
- **WHEN** the owner opens the issue without downloading the HTML rationale
- **THEN** the issue body alone identifies the problem, intervention, metric, guardrails, review date, current state and decision required

#### Scenario: Two PCs update one hypothesis
- **WHEN** a hypothesis is active on more than one PC
- **THEN** only the designated responsible writer updates the issue state, while other PCs retain local measurements

#### Scenario: One run yields several hypotheses
- **WHEN** the day's work supports several distinct hypotheses after deduplication
- **THEN** the run publishes one self-contained issue per hypothesis in the repository that owns the change, and the public output is those issues rather than a chat report

#### Scenario: No hypothesis survives review
- **WHEN** the day's evidence supports no hypothesis after Codex review and deduplication
- **THEN** the run publishes no issue and records the no-hypothesis decision in the run report/state

#### Scenario: Hypotheses belong to different repositories
- **WHEN** one hypothesis is a project-local improvement and another is a DSH/setup finding
- **THEN** the project issue goes to the project tracker and the setup issue to `dsh-studio` GitHub, each with its own canonical rationale and no duplicate copy

### Requirement: Codex hypothesis formation and RCA drafts
New hypotheses and improvement candidates SHALL be formed from two independent drafts. The lead MUST form its own evidence-backed candidate/RCA draft before seeing any Codex answer. Codex SHALL then receive the same sanitized task and evidence without the lead's candidates, ranking, conclusions or preferred options and return its own candidate proposals, observed patterns and RCA findings read-only.

#### Scenario: Lead works before Codex
- **WHEN** a run forms new hypotheses
- **THEN** the lead records its own candidate and RCA draft before any Codex answer is present

#### Scenario: Codex forms independently
- **WHEN** the lead calls fresh read-only `subagent_codex` for formation
- **THEN** the request contains the sanitized evidence and task but not the lead's candidate list, ranking, conclusions or preferred options, and Codex returns its own proposals/patterns/RCA text

#### Scenario: Drafts are merged
- **WHEN** both independent drafts exist
- **THEN** the run merges them into one candidate register, keeps material disagreements visible, and checks every candidate through evidence, formula, dedup and owner gates

#### Scenario: Codex finds a candidate the lead missed
- **WHEN** the lead's draft has no candidate but Codex's independent draft proposes an evidence-backed one
- **THEN** the candidate is evaluated through the normal evidence, formula, RCA, dedup and owner gates rather than discarded or privileged

### Requirement: Codex selection review
After merging drafts, a fresh read-only Codex review SHALL assess the unified candidate register and exact revision, challenge evidence, RCA, formulas, estimates and ranking errors, and return structured recommendations. Material challenges MUST be resolved or the revision re-reviewed before selection/publication. Codex MUST NOT override formulas, guardrails or owner authority.

#### Scenario: Selection review returns recommendation
- **WHEN** the merged candidate register is ready for selection
- **THEN** Codex returns a structured assessment of each candidate, its challenges and a recommendation for the exact revision

#### Scenario: Material challenge remains unresolved
- **WHEN** Codex identifies unsupported evidence, a missing falsifier/alternative, a wrong formula/override or a guardrail/safety problem and the lead does not resolve it
- **THEN** the candidate is not selected or published

#### Scenario: Recommendation conflicts with deterministic rules
- **WHEN** Codex recommends a candidate that violates a guardrail, override, formula or negative-axis ordering
- **THEN** the deterministic rule and owner decision prevail and the disagreement is recorded

#### Scenario: Candidate revision changes
- **WHEN** evidence, RCA, selected path, factor values, score/ROI, impact/cost estimate or ranking inputs change after a Codex receipt
- **THEN** the revised candidate is not selected or published until a new Codex review covers it

### Requirement: Verified Codex review receipt
The run SHALL persist a structured receipt for each Codex review with review id, phase, invocation identity, evidence/prompt/candidate/response hashes, verdict and challenges. It MUST verify a successful `subagent_codex` invocation and matching hashes; missing, failed, malformed, contradictory or unverifiable review MUST block selection/publication without fallback or self-approval.

#### Scenario: Verified Codex receipt
- **WHEN** the plugin validates a receipt
- **THEN** it confirms a successful `subagent_codex` invocation, matching evidence/prompt/candidate/revision/response hashes and current verification status before allowing selection/publication

#### Scenario: Self-authored or stale receipt
- **WHEN** a receipt has no verifiable invocation or its hashes do not match the current candidate revision
- **THEN** selection and publication are blocked

#### Scenario: Codex unavailable or malformed
- **WHEN** the configured Codex route is missing, unavailable, times out or returns malformed/missing fields
- **THEN** the run records the gap, does not publish a new hypothesis or Change, and does not fall back to another model

#### Scenario: Invocation facts are not exposed
- **WHEN** the runtime cannot provide verifiable `subagent_codex` invocation facts to the plugin
- **THEN** the prerequisite gap blocks new selection/publication and no self-authored receipt is trusted

### Requirement: Codex scope, privacy and non-use
Codex SHALL receive only minimum sanitized local evidence with secrets redacted and raw transcripts, owner quotes and unrelated paths excluded. It is read-only and text-only with no edits, implementation, tracker writes or side effects. Its calls MUST NOT enter metrics, coverage, dashboard or Hindsight cases. Codex is not required for due evaluation, keep/rollback/safety, receipts, owner gates or approved refactoring execution.

#### Scenario: Secrets are redacted
- **WHEN** the lead prepares a Codex request
- **THEN** credentials, tokens, keys and secrets are replaced by synthetic markers and the visible note names redacted categories without exposing values

#### Scenario: Codex is not measured evidence
- **WHEN** the dashboard or Hindsight counts sessions, cases or coverage
- **THEN** Codex analyst calls and their sessions/restatements are excluded and cannot add independent cases

#### Scenario: Due evaluation and safety continue
- **WHEN** Codex is unavailable during due-hypothesis evaluation, guardrail violation or rollback receipt processing
- **THEN** the deterministic evaluation, local safety action and receipt publication/settlement do not require Codex and proceed under their rules

#### Scenario: Approved refactoring execution does not require Codex
- **WHEN** a refactoring path and Change are approved and gate 2 is satisfied
- **THEN** the green step, verification and ratchet execution do not require another Codex call; development-time spec/lane/integration reviews remain separate gates

#### Scenario: Codex cannot publish or accept
- **WHEN** Codex recommends a candidate or attempts a side effect
- **THEN** the recommendation is recorded only, no Codex side effect is accepted, and the owner gates and publisher remain the only path to acceptance/publication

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
Before hypothesis issue creation, global issue body/state/label update or aggregator-authored global comment, publication SHALL inventory open and closed issues, their comments and active Changes by `Fixes` and `Refs`, and match semantic and hidden keys. Incomplete or unreadable inventory MUST block those global writes. A canonical match MUST reuse the issue. Pending receipts and partial global writes MUST be repaired without duplicates.

#### Scenario: Match found in a closed issue comment
- **WHEN** a closed issue's comment describes the same hypothesis through the hidden canonical key or semantic match
- **THEN** the publisher uses that canonical issue and creates no duplicate

#### Scenario: Active Change references the hypothesis
- **WHEN** an active Change names the issue through `Fixes #N` or `Refs #N`
- **THEN** the publisher treats it as existing work and does not create another issue

#### Scenario: Inventory is incomplete
- **WHEN** issues, comments or the active Change list cannot be read completely
- **THEN** the publisher blocks hypothesis creation and aggregator global comments until the inventory is complete, while participant receipts and local safety follow the receipt boundary

#### Scenario: Two PCs discover the same hypothesis
- **WHEN** two PCs attempt to publish the same canonical hypothesis concurrently
- **THEN** the first verified canonical marker is reused by the other PC and only one issue exists

### Requirement: Participant receipt publication boundary
Participant receipt events SHALL append only to the already bound canonical hypothesis issue after verifying its marker and issue number. They MUST NOT acquire the publication claim, alter global issue state, labels or rationale, or require repository-wide inventory. Incomplete inventory, a closed issue or an unreadable issue MUST NOT block local safety actions; an unavailable bound issue leaves the event queued locally.

#### Scenario: Non-aggregator attempts a global change
- **WHEN** a participating PC that is not the designated aggregator tries to change the issue body, state block, label or rationale
- **THEN** the global change is refused, while its own append-only receipt event on the bound issue is allowed

#### Scenario: Incomplete inventory with a bound issue
- **WHEN** repository inventory is incomplete but a participant has a verified bound issue number and marker
- **THEN** the participant may post only its own receipt event without the claim or inventory, while the aggregator cannot perform a global write

#### Scenario: Bound issue marker does not match
- **WHEN** the locally bound issue number does not show the expected canonical marker
- **THEN** no receipt is posted and the event remains queued or reported for resolution

### Requirement: Exclusive publication claim
Before creating a hypothesis issue, the publisher SHALL acquire an exclusive claim for its canonical key by atomically creating a dedicated ref in the target repository. Only the current holder MAY change the global issue body, state block, labels or rationale; others MUST reuse it and MAY append only their own receipts. Updates MUST compare-and-swap prior ref state. Only the owner MAY reassign an unreachable claim after stopping its holder and resolving pending intents.

#### Scenario: Both PCs complete inventory before any issue exists
- **WHEN** two PCs both find no matching issue and attempt to claim and create the same hypothesis
- **THEN** exactly one atomic ref creation succeeds, only that holder creates the issue, and the other PC does not create

#### Scenario: Create response is lost
- **WHEN** the claim holder created the issue but received no response
- **THEN** its pre-submission create receipt stays in `create_unknown`, it reads back the marker, binds the issue if found and sends no second create request

#### Scenario: Bound issue resumes later
- **WHEN** a hypothesis is `bound` to its issue and any later firing or newly assigned holder runs
- **THEN** the holder may update or repair the global issue only, MUST NOT create a new issue or launch a new create phase, and participant receipt events remain append-only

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
- **WHEN** the owner confirms the former holder process stopped, all pending intents are resolved and the claim is reassigned
- **THEN** the former holder fails ownership verification before any later global write, and the recovery writer binds an existing marked issue or creates exactly one

#### Scenario: Stale holder attempts a write
- **WHEN** a holder's compare-and-swap uses a ref object ID that another claim update already replaced
- **THEN** the update fails and the stale holder cannot create the issue or change global state, while independent participant receipts are unaffected

### Requirement: Global write fencing and handoff
Before every global issue body, state-block, label or rationale mutation, the current aggregator SHALL persist a pending write intent in the claim ref by compare-and-swap. Only one global intent MAY be pending. While a create or global-write intent is unresolved, no further global write or claim reassignment MAY proceed. Resolution requires verified application, proven non-application or a verified tracker conditional or idempotent contract.

#### Scenario: In-flight update loses its response
- **WHEN** the aggregator sends a global update whose response is lost and its write intent remains pending
- **THEN** the owner cannot reassign the claim and no new writer can send a global update until read-back verifies the new generation or authoritative proof resolves the intent

#### Scenario: Late old update cannot overwrite a new writer
- **WHEN** the pending intent is resolved and the claim is reassigned to a new aggregator with a new generation
- **THEN** the old writer fails nonce verification before any new write and no old pending update can land after handoff

#### Scenario: Handoff while global intent is unresolved
- **WHEN** the owner tries to reassign the claim while a global-write intent is pending
- **THEN** reassignment is refused until the intent is resolved, even if the old process has stopped

#### Scenario: Verified conditional update contract
- **WHEN** the tracker offers a verified conditional-write or idempotent contract
- **THEN** the aggregator may use it to resolve the pending intent under the contract, still recording the resolved outcome before handoff or the next global write

### Requirement: Conditional OpenSpec Change after acceptance
An OpenSpec Change SHALL be created only after the owner accepts the hypothesis and only when a tracked change to code, specifications, documentation, instructions or configuration is required. A pure observation without a planned repository change MUST remain in the issue. The Change MUST record the approved protocol, baseline, exposure, observation, evaluation and rollback plan.

#### Scenario: Accepted hypothesis changes repository behavior
- **WHEN** the owner accepts a hypothesis that requires a repository change
- **THEN** a Change is created in the canonical target repository with the approved protocol and lifecycle tasks

#### Scenario: Pure observation hypothesis
- **WHEN** an accepted hypothesis is only a local observation with no planned repository change
- **THEN** no OpenSpec Change is created and the issue remains the lifecycle record

### Requirement: OpenSpec Change lifecycle and delivery boundary
The Change SHALL stay active through observation, MUST NOT be archived at merge, and MUST reference a retro hypothesis only with `Refs` or a plain link for its entire lifetime; closing directives are forbidden in its proposal, PR, commits and release notes. Only its designated writer or owner closes the issue. Final deltas MUST describe the actual remaining behavior; approved design holds protocol and rollback limits, and `skip_specs` applies only where supported with no spec-level change.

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
