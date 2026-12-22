# Spec Delta

## Purpose

Keep an accepted goal progressing autonomously while DSH Host is running, until the objective is verified as complete, the owner explicitly stops execution, or all remaining work requires a proven owner-only action.

## ADDED Requirements

### Requirement: Exclusive goal execution

The setup SHALL run one Goal Controller in DSH Host as the sole automatic goal-round starter, with the stock goal-round driver and old goal-continuity supervisor disabled for goal execution. It SHALL retain Goal Service, /goal, session log, Agent Loop, Workflows and review checks. The controller core needs no separate external process or credential; independent assessment and owner-dependency confirmation SHALL be mounted Host services required for activation.

#### Scenario: Effective setup composition

- **WHEN** an installed setup starts an automatic goal round
- **THEN** only the controller initiates it, and neither the stock driver nor the retired supervisor participates in goal execution

#### Scenario: Workflows reports available work

- **WHEN** Workflows, a worker, a review or a checkpoint reports new evidence for a goal
- **THEN** the controller evaluates the evidence and the reporting component starts no competing goal turn

#### Scenario: Loop Guard interrupts a round

- **WHEN** Loop Guard interrupts a repeating goal round
- **THEN** the controller receives the failure evidence and schedules diagnosis or a changed approach without an independent Loop Guard follow-up

#### Scenario: Non-goal execution

- **WHEN** a session has no controlled goal
- **THEN** its existing non-goal execution and continuation behavior remains unchanged

### Requirement: Feasibility before activation

Production activation SHALL require recorded evidence from an isolated real DSH profile proving exclusive driver replacement, attributed and journaled rounds, goal-tool authority, progress past the technical round cap, cold recovery, duplicate prevention, durable Stop, native /goal next-attempt status, independent owner-dependency confirmation and resolution observation, and bounded independent assessment for non-mechanical criteria. Any failed or unproven capability SHALL prevent activation.

#### Scenario: Exclusive replacement

- **WHEN** the feasibility spike disables the stock driver and the old supervisor
- **THEN** the recorded effective composition identifies the disabled rows and demonstrates a working Goal Service, `/goal` interface and controller-initiated goal round

#### Scenario: Goal-round identity and authority

- **WHEN** the controller starts a round without the stock driver
- **THEN** DSH recognizes the correct goal and revision, journals the round and enforces the applicable authority checks against completion and blocker proposals

#### Scenario: Technical round ceiling

- **WHEN** a goal reaches the DSH technical round ceiling without an owner-imposed limit
- **THEN** the spike demonstrates continued goal execution beyond that ceiling without a manual extension or loss of goal identity

#### Scenario: Cold recovery and admission

- **WHEN** Host restarts with an unloaded unfinished session or crashes around round admission
- **THEN** the spike demonstrates recovery without an owner message, duplicate admission or an attempt after a recorded owner Stop

#### Scenario: Missing platform capability

- **WHEN** the plugin boundary cannot provide a required guarantee
- **THEN** production activation remains disabled and the feasibility result documents the smallest required DSH extension and its compatibility impact or returns the design for an owner decision

#### Scenario: Native status prerequisite

- **WHEN** the target composition has an automatic retry due in the future and the owner invokes `/goal` without an argument
- **THEN** the native DSH summary shows the execution state and next automatic attempt time; a separate `goalController.status()` service, a displayed active phase, or a duplicate command registration does not satisfy this requirement

#### Scenario: Independent owner-dependency sources

- **WHEN** production activation is considered for owner-only blockers
- **THEN** the target composition mounts an independent confirmation source and a resolution observer; test-only providers and untrusted notification payloads do not qualify

#### Scenario: Independent assessment source

- **WHEN** an accepted criterion is non-mechanical
- **THEN** the target composition mounts a bounded independent assessment provider that can refuse, retry and later confirm that criterion; the mechanical file and Workflows fallback alone does not qualify

### Requirement: Durable execution state and status

The Goal Service and owning session log SHALL govern identity, revision, accepted objective and criteria, phase and owner decisions. One durable execution record per current goal revision SHALL retain state, attempt identity, lease and admission, next action and due time, last decision, corrections and validated blocker as applicable. UI state, process activation and auxiliary files MUST NOT govern execution.

#### Scenario: Goal creation

- **WHEN** the owner creates a goal through `/goal <objective>` and no unfinished goal exists
- **THEN** the accepted objective and acceptance basis are preserved, the controller records `ready` and schedules the first attempt

#### Scenario: Existing unfinished goal

- **WHEN** the owner attempts to create another goal while an unfinished goal exists
- **THEN** creation is refused and the existing goal and its execution obligation remain intact

#### Scenario: Execution state projection

- **WHEN** the execution state is `ready`, `running` or `retry-wait`
- **THEN** the visible goal phase is `active`, with respectively an attempt due now, one claimed attempt or a scheduled automatic retry

#### Scenario: Inactive execution states

- **WHEN** the execution state is `waiting-user`, `paused` or `completed`
- **THEN** the visible phase is respectively `blocked`, `paused` or `complete`, with the validated owner action exposed for `waiting-user`

#### Scenario: Read-only status

- **WHEN** the owner invokes `/goal` without an argument
- **THEN** the native DSH summary includes execution state and the next automatic attempt time or required owner action when applicable, without mutation or a new turn; the separate controller status service is not a substitute

#### Scenario: Lost auxiliary state

- **WHEN** an auxiliary record is missing or corrupt, or process-local activation is lost
- **THEN** the controller reconstructs execution from authoritative session data and preserves the current owner controls

### Requirement: Owner commands and revision changes

The controller SHALL honor owner controls before admitting work or applying results. Pause and UI Stop SHALL persist `paused` and cancel current and scheduled goal work until explicit owner resume. Clear SHALL cancel work and remove the goal while retaining history. An objective edit SHALL advance the revision, invalidate prior attempts, blockers and verification, and preserve any explicit pause.

#### Scenario: Owner pause or Stop

- **WHEN** the owner invokes `/goal pause` or presses Stop during a goal turn, retry or recovery
- **THEN** the current goal execution is cancelled, the pause is durable and no later automatic attempt starts, including after restart

#### Scenario: Ordinary message after Stop

- **WHEN** the owner sends an ordinary message after an explicit Stop
- **THEN** the goal remains paused and the message grants no continuation authority

#### Scenario: Explicit resume

- **WHEN** the owner invokes `/goal resume` on a paused goal
- **THEN** the controller clears the explicit pause and evaluates the current objective, constraints and dependencies before admitting work

#### Scenario: Owner clears a goal

- **WHEN** the owner invokes `/goal clear`
- **THEN** all execution for that goal is cancelled, its history remains available and stale events cannot recreate or resume it

#### Scenario: Objective edit

- **WHEN** the owner invokes `/goal edit <objective>` while an earlier attempt or verification is outstanding
- **THEN** the controller evaluates the new revision and the earlier result cannot complete, block or replace it

#### Scenario: Stale notification

- **WHEN** a notification refers to an unknown goal, another session, an obsolete revision or a superseded attempt
- **THEN** it cannot mutate the current execution record or start a round for the obsolete reference

### Requirement: Ordered decision and automatic progress

For each current goal the controller SHALL apply one policy on startup, owner changes, round results, errors, worker or check events, timers and periodic reconciliation. Apply owner controls and revision first. Preserve a live attempt. Otherwise choose verified completion, runnable work, timed technical retry, proven owner-only wait or diagnosis, in that order. Every unfinished goal outside `paused` and `waiting-user` SHALL have an attempt running or scheduled.

#### Scenario: Executable work takes priority

- **WHEN** a deployment needs owner login but implementation or testing remains independently executable
- **THEN** the controller reports the outstanding dependency and schedules the executable work

#### Scenario: Technical wait

- **WHEN** no independent work is available and a worker, external check or temporary infrastructure condition is pending
- **THEN** the controller records `retry-wait` with a due time and re-evaluates on completion or when the retry becomes due

#### Scenario: Unknown round outcome

- **WHEN** a round ends with an unknown cause and neither verified completion nor an owner-only dependency is established
- **THEN** the controller schedules diagnosis or recovery and preserves the unfinished goal

#### Scenario: Lost round-end event

- **WHEN** periodic reconciliation finds an unfinished, unpaused goal with no live attempt, scheduled retry or validated blocker
- **THEN** the controller restores an automatic next action without requiring an owner message

#### Scenario: Attempt context

- **WHEN** the controller admits another goal round
- **THEN** its context identifies the objective, acceptance criteria, revision, attempt, verified progress, relevant previous failure and concrete next action

#### Scenario: Reachable objective

- **WHEN** a goal remains achievable within owner constraints and infrastructure is available or recovers
- **THEN** execution proceeds through verified completion with zero manual continuation, resume or technical extension messages

### Requirement: Exclusive attempt and recovery

The controller SHALL persist one exclusive claim with attempt identity, revision, lease and intent before queueing a goal turn, record admission and reconcile against session history before reclaiming work. It MUST NOT repeat an admitted attempt. After an ambiguous crash it SHALL inspect actual results and retry only actions known to be safe or idempotent.

#### Scenario: Concurrent evaluation

- **WHEN** a timer, worker completion and round-end notification concurrently make the same goal eligible
- **THEN** at most one attempt is admitted for the current goal revision at a time

#### Scenario: Crash before admission

- **WHEN** Host crashes after recording intent and session history establishes that the round was never admitted
- **THEN** recovery schedules the outstanding work and produces a single admitted attempt

#### Scenario: Crash after admission

- **WHEN** Host crashes after admission but before the controller records its acknowledgment
- **THEN** recovery recognizes the admission from authoritative history, reconciles its outcome and does not submit that attempt again

#### Scenario: Expired claim

- **WHEN** an attempt lease expires
- **THEN** the controller checks durable history for live or admitted work before releasing the claim and scheduling any necessary recovery

#### Scenario: Queue or pre-step rejection

- **WHEN** queue submission or a pre-step check rejects an attempt before admission
- **THEN** the failed attempt is recorded, its claim is released and a corrective attempt or retry is scheduled

#### Scenario: Ambiguous irreversible action

- **WHEN** recovery cannot establish whether a potentially irreversible action already occurred
- **THEN** the controller inspects available artifacts, prevents blind repetition and continues safe work while seeking a safe resolution within existing authority

#### Scenario: Stop races admission

- **WHEN** the owner stops the goal after intent is recorded but before a queued attempt starts
- **THEN** the recorded Stop prevents execution of that attempt and survives subsequent recovery

### Requirement: Verified completion

The controller SHALL treat checkpoint done and update_goal complete only as verification requests. It SHALL complete only when current evidence covers the whole owner-approved objective and every criterion for this revision, reusing Workflows checks/reviews and bounded independent assessment for non-mechanical criteria. Model and verifier MUST NOT change scope. Non-mechanical activation requires a mounted independent assessment provider; mechanical fallback alone is insufficient.

#### Scenario: Incomplete objective

- **WHEN** the model proposes completion with an unmet acceptance criterion
- **THEN** the controller rejects completion, identifies the missing evidence and schedules a concrete action to close the gap

#### Scenario: Required Workflows evidence

- **WHEN** the objective requires a test, review, integration or publication whose applicable evidence is missing, stale or unsuccessful
- **THEN** the controller keeps the goal unfinished and directs execution toward satisfying that requirement

#### Scenario: Non-mechanical outcome

- **WHEN** an acceptance criterion cannot be verified mechanically
- **THEN** an independent assessment evaluates the available result against the owner's accepted wording and identifies any specific unmet requirement

#### Scenario: Missing independent assessment provider

- **WHEN** the target composition has no mounted provider for a non-mechanical criterion
- **THEN** activation remains disabled and the controller does not accept that criterion through mechanical file or Workflows evidence alone

#### Scenario: Verification unavailable

- **WHEN** a required verifier times out, is unavailable, exhausts its quota or returns malformed output
- **THEN** the controller schedules verification retry or available corrective work without accepting completion or an owner-only blocker

#### Scenario: Verified objective

- **WHEN** current evidence establishes every accepted criterion for the current revision
- **THEN** the controller records `completed`, cancels outstanding automatic retries and starts no further rounds for that goal

#### Scenario: Unrequested improvement

- **WHEN** all accepted criteria are satisfied and the verifier identifies an optional improvement outside the objective
- **THEN** the improvement does not prevent completion or introduce additional automatic work

### Requirement: Owner-only blockers

The controller SHALL enter waiting-user only when every remaining path requires one proven owner action: payment/top-up, login/MFA, physical access, owner-held data or consent beyond a grant. A proposal SHALL name category, action, why owner-only, alternatives checked, dependent work and evidence. Model claims or reviewer verdicts alone MUST NOT qualify. Activation requires mounted independent confirmation/observer; test providers, unbound notices and payload claims MUST NOT qualify.

#### Scenario: Valid owner-only dependency

- **WHEN** current evidence establishes a required owner login, MFA confirmation, physical action, private input, payment or missing authority and no independent work remains
- **THEN** the controller records `waiting-user` with the exact action, supporting evidence and work that action unblocks

#### Scenario: Available alternative

- **WHEN** an authorized code change, tool, existing permission or standing grant provides a viable alternative
- **THEN** the controller rejects the blocker proposal and schedules the authorized route

#### Scenario: Unsupported blocker

- **WHEN** a proposal relies on uncertainty, technical difficulty, a failed test or review, context loss, a worker failure or an internal limit
- **THEN** the controller rejects it and returns a concrete corrective or diagnostic action

#### Scenario: Incomplete proposal

- **WHEN** a proposed blocker lacks evidence, a specific owner action, checked alternatives or an explanation of the remaining dependency
- **THEN** the controller keeps the goal active and schedules investigation of the missing facts

#### Scenario: Reviewer unavailable

- **WHEN** an optional independent blocker check fails or cannot run
- **THEN** its failure supplies no blocker evidence and any necessary verification is retried automatically

#### Scenario: Missing independent dependency sources

- **WHEN** the target composition lacks independent blocker confirmation or dependency resolution observation
- **THEN** activation remains disabled and the previous verified goal execution stack stays shipped

#### Scenario: Automatic quota reset

- **WHEN** a provider quota has a known automatic reset and no other work is available
- **THEN** the controller schedules an automatic retry at the reset without requesting owner intervention

#### Scenario: Owner payment required

- **WHEN** a paid balance cannot recover automatically, the owner must replenish it and no authorized alternative remains
- **THEN** the controller records `waiting-user` naming the required payment and performs no payment itself

### Requirement: Questions and automatic resumption

A pending question SHALL leave independent work runnable. The agent SHALL use a reversible technical default within existing authority when available. Silence MUST NOT grant consent. While `waiting-user`, the controller SHALL make no goal model calls. It SHALL re-evaluate on owner input or changed evidence and resume eligible work automatically as soon as the dependency clears or independent work becomes available.

#### Scenario: Pending technical question

- **WHEN** a question about a reversible implementation choice remains unanswered and an authorized default exists
- **THEN** work proceeds using that default without recording an assumed owner answer

#### Scenario: Pending owner decision

- **WHEN** a required owner decision is outstanding and independent work remains
- **THEN** the dependent action remains unauthorized and the other work continues

#### Scenario: Owner resolves a dependency

- **WHEN** the owner supplies the required data or authority, or current evidence establishes that payment, login, MFA or physical access is resolved
- **THEN** the controller automatically schedules the eligible work without a separate `/goal resume` or continuation message

#### Scenario: Insufficient reply

- **WHEN** the owner replies or invokes `/goal resume` while the validated dependency remains unresolved
- **THEN** the controller re-evaluates the evidence, identifies the remaining action and grants no missing authority

#### Scenario: Late correction

- **WHEN** a later owner answer changes an earlier reversible technical choice
- **THEN** the controller preserves the correction and directs subsequent work to honor it within the current objective

### Requirement: Recovery without terminal internal limits

Internal round, extension, resume, recovery, review and no-progress counts MUST NOT end or suspend a goal. The controller SHALL automatically manage technical round limits, retry temporary failures with increasing delay up to a bounded interval and keep retrying at that interval. Repeated ineffective attempts SHALL trigger diagnosis or a changed approach. Explicit owner spending, round, scope and permission limits SHALL remain binding.

#### Scenario: Repeated intermediate rounds

- **WHEN** an achievable goal produces 100 successive intermediate round results and still has necessary work
- **THEN** the controller continues scheduling useful work without an internal count terminating execution

#### Scenario: Repeated provider failures

- **WHEN** a provider fails temporarily for 50 consecutive attempts and subsequently recovers
- **THEN** retries continue with bounded backoff and work resumes automatically after recovery

#### Scenario: Former budgets exceeded

- **WHEN** work exceeds every former automatic resume, extension, recovery or review budget
- **THEN** the goal remains executable or scheduled and no internal budget requires owner intervention

#### Scenario: Context exhaustion

- **WHEN** a round reaches its output limit, loses working context or fails during compaction
- **THEN** the controller schedules context restoration, compaction or an alternative recovery approach and preserves verified progress

#### Scenario: Execution failure

- **WHEN** a worker fails, a prompt is rejected, a hook cancels execution or persistence temporarily fails
- **THEN** the controller recovers authoritative state and schedules a retry, corrective action or changed strategy

#### Scenario: No file writes

- **WHEN** consecutive rounds contain investigation or other useful progress without successful file writes
- **THEN** the controller evaluates actual results without treating the absence of writes as a stop condition

#### Scenario: Repeated ineffective approach

- **WHEN** successive attempts reproduce the same failure without advancing the objective
- **THEN** the next attempt receives failure evidence and a concrete diagnostic, decomposition or alternative approach

#### Scenario: Explicit owner limit

- **WHEN** an explicit owner spending or execution limit prevents one route
- **THEN** the controller respects the limit, continues authorized alternatives and requests additional authority only when the owner-only blocker conditions hold

### Requirement: Upgrade and rollback

Upgrade SHALL preserve goal identity, history, objective, revision, owner constraints and confirmed owner controls, initialize execution from authoritative session data and re-evaluate unfinished goals. Legacy `.dsh/goal-continuity` files MUST NOT authorize or suppress execution. A version downgrade SHALL restore the prior driver and supervisor without deleting goals, session history or owner data.

#### Scenario: Upgrade with active work

- **WHEN** an existing installation upgrades with an unfinished goal
- **THEN** the controller reconstructs its execution obligation and evaluates the current revision without requiring the owner to recreate the goal

#### Scenario: Upgrade with owner restrictions

- **WHEN** the session contains a confirmed owner Stop, pause, objective edit or spending constraint
- **THEN** the upgraded controller honors that decision before admitting any work

#### Scenario: Legacy technical hold

- **WHEN** an unfinished goal has a legacy technical block, exhausted counter, pending assumption, withholding record or missing local control file
- **THEN** the controller evaluates current evidence and owner intent without inheriting the legacy hold as execution authority

#### Scenario: Version downgrade

- **WHEN** the owner restores the previous setup version
- **THEN** the previous driver and supervisor resume their installed roles, the replacement controller is inactive and goal history and owner data remain intact
