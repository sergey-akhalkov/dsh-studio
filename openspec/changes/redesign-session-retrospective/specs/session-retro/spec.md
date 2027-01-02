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
Each run SHALL generate a `tasks.md` from a versioned template and record its run identifier, window, template version, status and action receipts in local technical state. The plugin MUST verify phase results and MUST mark the run `completed` or `incomplete`. A retry SHALL resume the same unfinished run instead of publishing duplicate results. Scheduler delivery MUST NOT be treated as successful execution.

#### Scenario: Process stops between phases
- **WHEN** a run stops after metric collection and the same window fires again
- **THEN** the plugin resumes the same run, completes the remaining phases and does not duplicate already published output

#### Scenario: Scheduler delivered the task
- **WHEN** the scheduler reports delivery of the automation instruction to a session
- **THEN** the run is not marked complete until its phases and receipts succeed

### Requirement: Fresh local metrics before hypothesis review
Before evaluating active hypotheses, the run SHALL collect fresh local metric aggregates up to a fixed cutoff, persist them in the local aggregate store and regenerate the PC dashboard. Metrics MUST come from the local Observability/Statistics data and `sessionQuery`; service retro sessions, DSH subagents and Codex MUST be excluded. Missing, stale or partial data MUST be reported and MUST NOT be treated as proof of effectiveness or absence.

#### Scenario: Metrics precede due-hypothesis evaluation
- **WHEN** a hypothesis review date is due
- **THEN** the run evaluates it only after fresh aggregates for the same cutoff have been collected and stored

#### Scenario: Incomplete metric coverage
- **WHEN** the metric collector cannot read part of the requested window
- **THEN** the run reports the gap, does not infer improvement and does not automatically keep the hypothesis

### Requirement: Active hypothesis index and state block
Each hypothesis SHALL have one issue in the target tracker with a schema-versioned machine-readable state block. The block MUST include identity, state, protocol revision, primary metric, success criterion, guardrails, scope, baseline or exposure status, `review_after`, deadline and completion decision fields. Automation SHALL discover active hypotheses only from open `retro` issues with a valid block; free text and checked tasks MUST NOT be used as state.

#### Scenario: Active hypothesis is due
- **WHEN** automation reads an open `retro` issue whose valid state block has a due `review_after`
- **THEN** the run includes that hypothesis in the separate due-analysis phase

#### Scenario: Invalid or missing state block
- **WHEN** an open issue lacks a valid state block or contains an unknown schema version
- **THEN** automation reports it as invalid and does not treat it as an active experiment

### Requirement: Theme and confidence labels
Every hypothesis issue SHALL carry `retro`, at least one theme label from the controlled set `performance`, `quality`, `economics`, `reliability`, `sdlc`, `tooling`, `architecture`, `developer-experience`, and exactly one `retro:confidence-*` label. Multiple theme labels MUST be allowed; missing, unknown or legacy `retro:repeat` and `retro:hot` labels MUST block publication. Status, dates, priority and outcomes MUST be state fields, not labels.

#### Scenario: Hypothesis concerns two themes
- **WHEN** a hypothesis is expected to improve both performance and quality
- **THEN** its issue carries `retro`, `performance`, `quality` and exactly one `retro:confidence-*` label

#### Scenario: Legacy or missing labels
- **WHEN** a draft issue omits a theme label or uses a legacy `retro:repeat` or `retro:hot` label
- **THEN** the publisher blocks publication and reports the label defect

### Requirement: Hindsight pattern discovery and evidence threshold
The run SHALL use local Hindsight for candidate patterns and evidence references. A candidate SHALL become eligible for hypothesis synthesis only after at least two independent local cases in at least two distinct root sessions are verified with adequate coverage and counterexamples. Repeated attempts inside one case MUST NOT count as additional cases. Recurring evidence MUST update the canonical issue rather than create a duplicate.

#### Scenario: Repeated failure inside one case
- **WHEN** Hindsight reports the same failure three times inside one root session and one independent case
- **THEN** the candidate remains ineligible for hypothesis synthesis

#### Scenario: Two independent cases
- **WHEN** two independent root sessions confirm the same mechanism and coverage is adequate
- **THEN** the candidate becomes eligible for RCA and hypothesis synthesis

### Requirement: Mandatory RCA before hypothesis publication
Before publishing a hypothesis, the run SHALL document an RCA with the proposed mechanism, evidence, alternatives, counterexamples, key cause, earliest controllable stage, causal confidence and falsifier. Only a confirmed RCA MAY produce a hypothesis; an inconclusive RCA MUST leave the pattern without a hypothesis. The rationale lives in the issue HTML and Hindsight references, not a separate ledger.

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
The hypothesis issue SHALL reference a versioned HTML rationale or attach an immutable snapshot. The rationale MUST contain the evidence summary, RCA with alternatives, proposed intervention, metric and guardrail plan and rollback risks. Each revision MUST carry a revision number and content hash; a new revision replaces the previous one explicitly. HTML MUST NOT be assumed to render inline in the tracker. It MUST NOT contain raw sessions, message quotes, credentials or absolute machine paths.

#### Scenario: Rationale is revised
- **WHEN** new evidence requires an updated rationale
- **THEN** the publisher creates a new version with its revision and hash, identifies the replaced version and leaves the previous attachment history intact

#### Scenario: Tracker serves an attachment as a file
- **WHEN** GitHub or OneDev exposes the HTML only as a downloadable attachment
- **THEN** the issue body remains sufficient for review and the durable rationale link remains available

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

### Requirement: Automatic evaluation and bounded decisions
The run SHALL evaluate each due hypothesis separately against its approved protocol using fresh metrics, confirmed exposure and guardrails. Automation MAY pause exposure or perform a pre-approved reversible rollback on guardrail violation; a metric improvement SHALL produce a keep recommendation unless a pre-approved rule authorizes retention. Missing, confounded or insufficient data MUST produce `Inconclusive`, not retention or `Ineffective`.

#### Scenario: Guardrail regression
- **WHEN** a pre-approved guardrail is violated and the intervention has a tested reversible toggle
- **THEN** automation stops exposure and performs the approved rollback, recording the action and receipts

#### Scenario: Improvement with insufficient evidence
- **WHEN** the metric improves but coverage is incomplete or another change affects the same window
- **THEN** the result is `Inconclusive` and the owner receives a recommendation rather than an automatic keep decision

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
The capability SHALL keep one canonical home per fact: `tasks.md` for run phases and gaps, the issue for public hypothesis status and owner decisions, the Change for approved protocol and implementation or rollback, local plugin state for assignment, exposure, cursors and measurements, the dashboard for a derived view, and Hindsight for memory. Separate Pattern, RCA, Hypothesis, Experiment, Snapshot or Outcome ledger files MUST NOT exist.

#### Scenario: Status is updated
- **WHEN** a hypothesis moves from `proposed` to `accepted` or `measuring`
- **THEN** the issue state block is updated by its responsible writer and linked Change or local state is synchronized without duplicating the status in a separate ledger

#### Scenario: HTML and dashboard disagree with the issue
- **WHEN** an old HTML attachment or dashboard view shows a different state
- **THEN** the issue state block and the Change or local state remain authoritative and the view is not used to overwrite them
