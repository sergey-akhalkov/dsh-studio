# Spec Delta

## Purpose

Continuously monitors active work across all sessions and subagents, periodically reviewing scope, progress, parallelization, bottlenecks, and process health so inefficiency is found and corrected without owner reminders.

## ADDED Requirements

### Requirement: Universal observation coverage
The Host SHALL observe every active root and subagent session regardless of prompt form, goal presence, OpenSpec change, or prior execution registration. Observation MUST NOT depend on successful scope resolution or an explicit `execution_begin` call.

#### Scenario: Ordinary prompt is observed
- **WHEN** the owner sends an ordinary implementation request without a slash command, goal, or `execution_begin`
- **THEN** the Host tracks the session as active work and schedules its Session Execution Review

#### Scenario: Subagent work is observed
- **WHEN** a root session starts a subagent through any supported launch path
- **THEN** the Host observes the subagent's active time and red flags in the same session tree

### Requirement: Observation independent of authorization
Observation and semantic review SHALL NOT grant write authority, expand the owner's scope, or replace managed-execution authorization. An unresolved or partial scope MUST remain reviewable and MUST remain visible as an unresolved obligation.

#### Scenario: Unresolved scope is still reviewed
- **WHEN** a 30-minute review becomes due for a session whose initial prompt was only partially understood
- **THEN** the review examines the original prompt and available evidence and reports unresolved scope without granting new permissions

#### Scenario: Review finds missing work
- **WHEN** the review determines that part of the owner's request has not been planned or implemented
- **THEN** it records that part as a remaining obligation and requests clarification only for decisions that require the owner

### Requirement: Active-work time accounting
The Host SHALL accumulate active work time per session and working context across turns, prompts, checkpoints, worker completions, and Host restarts. Active time includes model work, tool execution, and waiting for workers or resources; it excludes periods waiting solely for an owner answer or decision.

#### Scenario: Intermediate event does not reset time
- **WHEN** a turn closes, a new prompt arrives, or a subagent finishes while work continues in the same session tree
- **THEN** the accumulated active time continues from its previous value

#### Scenario: Owner wait is paused
- **WHEN** the only remaining action is waiting for an authenticated owner decision
- **THEN** active-time accumulation pauses and resumes when the owner answers

#### Scenario: Restart preserves time
- **WHEN** the Host restarts while a session has accumulated active time
- **THEN** the restored active time continues from the persisted value without duplication

### Requirement: Thirty-minute periodic review threshold
The Host SHALL require a Session Execution Review when a session's accumulated active time reaches the configured interval, defaulting to 30 minutes, and again after each additional interval. Other milestones MUST NOT postpone or reset the due time.

#### Scenario: First review at thirty minutes
- **WHEN** a session accumulates 30 minutes of active work with no prior review
- **THEN** the Host records a due Session Execution Review for that session

#### Scenario: Repeated reviews continue
- **WHEN** 90 minutes of active work pass without the work ending
- **THEN** three periodic reviews have become due at 30, 60, and 90 minutes

#### Scenario: Busy work does not defer review
- **WHEN** the threshold arrives while tools or subagents are busy
- **THEN** the review is still initiated or recorded as overdue with a visible cause

### Requirement: Unified review scheduler
The Host SHALL use one review scheduler for periodic Session Execution Reviews and managed-execution milestone reviews. When multiple sessions in one tree become due together, the Host SHALL coalesce them into one review that covers every due session.

#### Scenario: Coalesced subagent reviews
- **WHEN** a root session and three subagents become due in the same scheduling pass
- **THEN** one bounded semantic review covers all four sessions and records coverage for each

#### Scenario: No duplicate timers
- **WHEN** the legacy continuous-execution assessment timer is configured alongside the universal review
- **THEN** the Host schedules only one periodic semantic review per due work context

### Requirement: Real bounded semantic review
For each due review, the Host SHALL resolve the route through existing assessment-route selection and validate the result before recording coverage. It SHALL use configured `reviewers.flash` by default; when the owner forbids child agents, it SHALL run bounded read-only assessment in the authorized lead context without launching a child or gaining review authority. Route failure without that prohibition remains pending or overdue with bounded retry. Placeholders MUST NOT be validated.

#### Scenario: Valid review is recorded
- **WHEN** the semantic reviewer returns a valid structured result covering every captured obligation
- **THEN** the Host records validated coverage, findings, bottlenecks, actions, and the next due time

#### Scenario: Route unavailable
- **WHEN** the configured Flash route is unavailable or times out
- **THEN** the review remains visibly overdue with its cause and retry bound, and already authorized work continues

#### Scenario: Invalid output is rejected
- **WHEN** the reviewer returns output that omits a required obligation or fails schema validation
- **THEN** the Host rejects it without recording validated coverage

#### Scenario: Child delegation is forbidden
- **WHEN** a review becomes due while owner restrictions forbid child agents
- **THEN** the Host runs the bounded read-only assessment in the authorized lead context without launching a child and without review authority

### Requirement: Observation validation without managed authorization
The Host SHALL validate observational review coverage against the captured owner request, observed obligations, input digest, and evidence without requiring an execution authorization record. Managed write actions SHALL still be validated against separate authorization. Missing owner work SHALL be representable as observed obligations without creating write permissions.

#### Scenario: Unregistered session reports missed work
- **WHEN** an ordinary session has three requested outcomes but only one planned outcome and the review finds two missing
- **THEN** the result records two observed obligations and grants no write authority

#### Scenario: Managed action validation remains separate
- **WHEN** a review of a managed execution proposes an action outside its accepted scope
- **THEN** the Host rejects that action while keeping observation coverage validation independent

### Requirement: Review input data boundaries
The Host SHALL minimize and sanitize review input before sending it to the reviewer or persisting a snapshot: include only bounded context needed for the review and strip credentials, secret values, and unrelated session content. Review input SHALL exclude foreign resource-wait observations and include shared capacity only as aggregate occupancy facts. Read-only review projections SHALL redact the same classes.

#### Scenario: Secret value is stripped at the boundary
- **WHEN** an owner request or tool result contains a credential or secret token
- **THEN** the reviewer request, stored review record, and projection omit the value and retain a redaction marker

#### Scenario: Neighbor session resource wait is excluded
- **WHEN** independent root B owns a managed lane waiting on shared capacity while independent root A's review becomes due in the same repository
- **THEN** root A's review request, stored preview, and record omit root B's execution, lane, reservation, and release-condition identifiers, include only root A's resource waits, and retain shared capacity as aggregate occupancy counts

### Requirement: Assessment launch enforcement
The Host SHALL pass read-only mode, no-review-authority, no-delegation, token, output, runtime, and retry bounds to the actual assessment launch boundary and verify effective limits. If the runtime cannot enforce required restrictions or bounds, the Host SHALL refuse to start the assessment and retain a visible gap rather than launching with prompt-only claims.

#### Scenario: Effective limits match assessment bounds
- **WHEN** a Flash assessment is launched
- **THEN** its actual launch options enforce the declared output token bound, read-only mode, no review authority, and no delegation

#### Scenario: Unsupported launch restrictions are refused
- **WHEN** the runtime cannot enforce a required read-only or no-delegation restriction for the assessment
- **THEN** the Host does not launch the assessment and records the visible capability gap

### Requirement: Complete review content
Every semantic review SHALL examine the complete owner request and current plan, verified progress, all unfinished obligations of the root session tree, current parallelization opportunities, obsolete sequential dependencies, bottlenecks, and process health, regardless of which session's threshold triggered it. A review MUST NOT be accepted from a bare assertion that work is proceeding normally or from a truncated obligation inventory.

#### Scenario: Review identifies missed work
- **WHEN** an owner requested three deliverables and only one is represented in the active plan
- **THEN** the other two appear as remaining obligations in the review result

#### Scenario: Review challenges serial dependency
- **WHEN** a previously sequential dependency now has an available contract or completed prerequisite
- **THEN** the review records the newly independent work and a compatible parallelization opportunity

#### Scenario: Subagent threshold reviews full tree
- **WHEN** a subagent crosses its 30-minute threshold while another obligation of the root session remains unfinished outside its assignment
- **THEN** the review covers both obligations and rejects a result that examines only the subagent's slice

### Requirement: Owner requirement retention
The Host SHALL retain every distinct authenticated owner request and clarification as a separate requirement record with the full content needed to verify each open requirement, or expose a visible coverage gap when a bounded store cannot preserve it completely. A later clarification MUST NOT erase an earlier unfinished requirement.

#### Scenario: Clarification preserves the original requirement
- **WHEN** an original 732-character owner request ending in `REPORT_B` is followed by an authenticated clarification before the review is due
- **THEN** the review input retains both requirements including `REPORT_B`, coverage must address both, and omitting either requirement is rejected

#### Scenario: Incomplete requirement exposes a visible gap
- **WHEN** a bounded requirement store cannot retain the full content needed to verify an open owner requirement
- **THEN** the review is not validated against truncated content and remains visibly overdue with the coverage gap recorded

### Requirement: Deterministic process red flags
The Host SHALL compute deterministic process-health checks without invoking a model, covering repeated reviews on unchanged inputs after `FINDINGS`, repeated rounds without intervening work changes, identical failed commands or builds, stalled or idle agents, unused compatible capacity, long waits, blocked gates without a next action, cyclic workflow transitions without result change, and recurrence after a claimed fix. Each red flag SHALL include evidence and severity.

#### Scenario: Review without fix is flagged
- **WHEN** a task-review round returns `FINDINGS` and a later round starts for the same unit with the same digest and no intervening change
- **THEN** the Host records a high-severity red flag naming both rounds and their shared digest

#### Scenario: Repeated build failure is flagged
- **WHEN** the same failing build or test command repeats without an intervening relevant change
- **THEN** the Host records a red flag with the command, failure signature, and repeat count

#### Scenario: Idle capacity is flagged
- **WHEN** a ready independent lane has no active writer while compatible capacity is free
- **THEN** the Host records a red flag naming the lane and available capacity

### Requirement: Red-flag ownership isolation
Each observed signal SHALL retain its observing session ownership, and every deterministic red flag SHALL carry the verified root tree owning its evidence. A review request, capture, and record SHALL include the full red-flag set verified for that tree, excluding flags and evidence owned by another root session in the same repository. A subagent session record carries only flags observed for that session, and executor feedback SHALL stay within its assignment and inherited restrictions under D6.

#### Scenario: Command flags stay inside their root tree
- **WHEN** independent root B repeats a failing command, a subagent in root B's tree works only on an unrelated documentation assignment, and independent root A in the same repository has no matching failures
- **THEN** root A's review input contains no root B flag, command, or attempt evidence, root B's tree review includes the complete root B red-flag set including when a subagent threshold triggers it, and the documentation subagent's observed session record and any feedback to it never include the root command because a subagent receives only assignment-local context and inherited restrictions

#### Scenario: Subagent records stay assignment-local
- **WHEN** root B and one subagent in its tree each repeat a different failing command while a second subagent in the same tree works only on documentation
- **THEN** root B's tree review record includes both command flags, each failing session's record carries its own flag, and the unrelated documentation subagent's record contains neither command

#### Scenario: Unrelated root red flags are excluded
- **WHEN** two independent root sessions share one repository and root B repeats a failing command twice while root A has no such failure
- **THEN** the resulting flag belongs to root B's tree and root A's review request, stored record, and projection omit root B's flag and command evidence

### Requirement: Progress and obligation red flags
The Host SHALL deterministically flag active time or token usage increasing without verified progress, and stale obligations or unresolved owner decisions that block completion. Each flag SHALL record evidence and first-seen time and MUST NOT itself invoke a model.

#### Scenario: Effort without verified progress is flagged
- **WHEN** active time and model usage increase across an interval without a verified change or completed obligation
- **THEN** the Host records a red flag with the elapsed time, usage delta, and last verified progress

#### Scenario: Stale blocking obligation is flagged
- **WHEN** an unresolved owner decision or stale obligation blocks completion with age beyond the configured review interval
- **THEN** the Host records a red flag naming the obligation, age, owner, and required next action

#### Scenario: Healthy progress is not flagged
- **WHEN** verified progress or a completed obligation occurs within the interval with no stale blocker
- **THEN** no effort-without-progress or stale-obligation red flag is recorded

### Requirement: Hierarchical subagent coverage
Each subagent SHALL accumulate its own active time, obligations, and red flags, while every semantic review SHALL include the complete owner request and all unfinished obligations of the whole descendant tree, including when a subagent threshold triggers it. Subagent corrective actions MUST stay within assignment and inherited restrictions; requests requiring new workers or broader scope go to the lead or planner, and assessors are never spawned by subagents.

#### Scenario: Subagent bottleneck rolls up
- **WHEN** a subagent repeats a failing attempt for 11 minutes
- **THEN** its red flag appears in the root tree review with the affected assignment and suggested owner action

#### Scenario: Subagent cannot spawn assessors
- **WHEN** a subagent needs another worker to resolve a bottleneck
- **THEN** it reports the need to its lead or planner instead of starting an assessment or worker itself

#### Scenario: Offset subagent threshold keeps full context
- **WHEN** a root session has unfinished work B while a subagent working on A reaches its threshold
- **THEN** the resulting review includes B, records it in the same tree inventory, and no result limited to A is accepted as complete coverage

### Requirement: Authenticated delegation restriction observation
The Host SHALL capture and persist the effective authenticated delegation restriction with observed session work independently of authorization resolution, including unresolved ordinary prompts and across Host restart. Assessment route selection SHALL use this persisted observation record and MUST NOT infer a restriction from model output or unauthenticated text.

#### Scenario: Unregistered ordinary session forbids children
- **WHEN** an ordinary prompt is observed without execution authorization and its authenticated owner restriction forbids child agents
- **THEN** the persisted observation carries that restriction and route selection chooses the authorized lead-only assessment without launching a child

#### Scenario: Restart preserves restriction
- **WHEN** the Host restarts before a due review for an observed session with a delegation restriction
- **THEN** the restored observation retains the restriction and the review still avoids forbidden child launches

### Requirement: Corrective actions and outcome verification
A validated review SHALL produce bounded structured actions within existing authority or record a concrete unresolved blocker. The Host SHALL execute authorized remedies, route owner decisions through clarification, and verify on the next review whether each remedy removed its bottleneck; unresolved bottlenecks MUST retain their age and MUST NOT be reset by unrelated events.

#### Scenario: Authorized remedy is executed
- **WHEN** the review finds a ready independent subset and compatible capacity while the managed execution is authorized
- **THEN** the Host dispatches or queues that subset according to existing scheduling rules

#### Scenario: Remedy effectiveness is checked
- **WHEN** the next review runs after a remedy was attempted
- **THEN** the record states whether the bottleneck was released, persisted, or changed and keeps persistent items open with their original age

### Requirement: Review feedback delivery
The Host SHALL deliver actionable validated findings to the owning active agent as one bounded visible Host steer with a non-owner source, queued for the next safe step without interrupting the current tool. Authorized mechanical actions SHALL run directly. Findings requiring no action SHALL update records and projections without injecting a message. Subagent findings roll up to the lead; owner decisions use clarification.

#### Scenario: Actionable finding reaches the active agent
- **WHEN** a validated review finds a plan-level parallelization action within existing authority
- **THEN** the Host sends one bounded steer message to the owning session at the next safe step and records the expected effect and verification criterion

#### Scenario: No action means no injected message
- **WHEN** a validated review finds no action or owner decision required
- **THEN** the Host updates the review record and projection without sending a steer message

#### Scenario: Subagent finding rolls up
- **WHEN** a subagent review finds a process issue affecting the tree
- **THEN** its finding is consolidated into the lead's steer and the subagent does not launch an assessor

### Requirement: Durable review state and visibility
The Host SHALL persist active time, pending and overdue reviews, red flags, validated results, actions, and remedy outcomes with bounded retention. Read-only Workflows surfaces SHALL show the current review state, active time, next due time, coverage, red flags, findings, and actions, including ordinary sessions without an execution id, with secret and private-context redaction and session isolation.

#### Scenario: Owner inspects review state
- **WHEN** the owner opens the Workflows execution or session review surface
- **THEN** it shows when the last review ran, what it examined, red flags found, actions taken, and when the next review is due

#### Scenario: Visibility read is side-effect free
- **WHEN** a read-only status or timeline request is made
- **THEN** no review is started, no timer is armed, and no state is modified

#### Scenario: Unregistered session review appears in history
- **WHEN** an ordinary session without an execution id receives a review
- **THEN** session history and timeline include its review row, isolated from neighboring sessions

### Requirement: Stop, completion, and suspended waits
A user stop, session completion, withdrawn authority, or disabled review configuration SHALL prevent new reviews and corrective actions. Pending records MUST be retained without execution, and late timer or worker callbacks MUST NOT rearm automation after stop.

#### Scenario: User stop prevents review
- **WHEN** the owner stops a session before its next 30-minute threshold
- **THEN** no later review or corrective action starts for that session, while retained records stay readable

#### Scenario: Completion disarms timer
- **WHEN** the session's work completes and no active work remains
- **THEN** the Host disarms the review timer for that session

### Requirement: Bounded cost and no recursive reviews
The review mechanism SHALL bound input size, output size, runtime, and retries, SHALL record timer and actual model usage separately, and MUST NOT let a review worker's own lifecycle generate another semantic review recursively.

#### Scenario: Review completion does not recurse
- **WHEN** the bounded reviewer finishes and releases its child slot
- **THEN** capacity reconciliation runs without creating another semantic review solely from that completion

#### Scenario: Usage is visible
- **WHEN** a review completes with known token usage
- **THEN** the recorded cost distinguishes timer trigger from event trigger and records retries separately

### Requirement: Shipped default and rollback
The shipped setup SHALL enable Session Execution Review by default with a 30-minute active-work interval. Disabling it SHALL stop new periodic reviews and actions while preserving retained records and all unrelated Workflows settings.

#### Scenario: Default setup enables review
- **WHEN** the shipped setup is installed without overrides
- **THEN** the effective configuration enables Session Execution Review with the 30-minute default and the existing write-lane ceiling

#### Scenario: Rollback keeps records
- **WHEN** the owner disables Session Execution Review
- **THEN** no new reviews or corrective actions start and previously recorded reviews, red flags, and pending obligations remain readable
