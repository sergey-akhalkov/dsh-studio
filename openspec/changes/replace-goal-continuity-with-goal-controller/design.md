# Goal Controller design

## Context

DSH separates a durable goal phase from process-local activation. The stock goal-round driver
can disarm an unfinished goal, while `goal-continuity` can independently withhold recovery.
Increasing individual thresholds leaves both decision makers in place.

## Architecture

Adopt option B. Mount `@dsh-studio/plugin-goal-controller` as `dsh-studio-goal-controller`
and exclude the stock goal-round driver and legacy supervisor from goal execution.

The Goal Service and session log retain goal identity, objective, revision, phase, and owner
history. The Agent Loop executes turns. Workflows owns managed work, reviews, and gates.
The controller alone decides and initiates automatic goal rounds.

A replacement supervisor would retain competing stop policies. Replacing the entire Goal
Service would duplicate identity, commands, storage, and migration without a demonstrated need.

## Feasibility gate

Before enabling the replacement, demonstrate the following in an isolated supported DSH profile.

1. Effective profile composition excludes the stock driver and legacy supervisor while preserving
   the Goal Service, `/goal` commands, and ordinary agent execution.
2. A controller-initiated round preserves native goal identity, revision checks, attribution,
   accounting, and session journaling. An ordinary follow-up is insufficient evidence.
3. Model-originated goal mutations can be mediated without bypassing owner controls or completion
   and blocker verification. Explicit Stop can be distinguished from technical interruption.
4. Supported persistence and admission mechanisms can record intent, correlate accepted rounds,
   serialize competing starts, and recover safely across crashes.
5. The Host can discover and restore unloaded unfinished sessions without an owner message.
6. Technical DSH round ceilings can be managed without overriding explicit owner limits,
   invalidating the objective, or introducing a terminal extension budget.
7. The native `/goal` result exposes the execution state and next automatic attempt time for
   `RETRY_WAIT`, plus the required owner action for `WAITING_USER`, without duplicate command
   registration or a separate status command. The shipped extension decorates the existing
   command result through the public command runtime until DSH provides a native command-status
   hook; a side `goalController.status()` service alone does not satisfy this item.
8. The target composition mounts an independent source that confirms owner-only blockers and an
   independent observer that resolves the specific dependency. Confirmation runs in a fresh
   read-only subagent context on the mounted `goal-evaluator` preset; observation runs
   owner-configured OS probe commands without a shell. Test-only providers are not production
   authority; local fixture markers are only inputs read by the configured probe.
9. The target composition mounts a bounded independent evaluator for non-mechanical acceptance
   criteria, with concrete refusal and automatic retry on unavailability or malformed output.
   The shipped controller provides `goalControllerVerifier` on the same fresh read-only
   `goal-evaluator` preset, bounded by `verificationTimeoutMs`; mechanical file and Workflows
   evidence remains the fast path but cannot satisfy non-mechanical criteria alone.

Record the tested versions, integration points, effective rows, and failure traces. These are
required capabilities, not assumed DSH APIs. The target composition on DSH 0.2.2-rc.2 mounts the
controller-provided verifier, blocker verifier/resolver services, the read-only
`preset-goal-evaluator` row, and owner-configured dependency probes; its `/goal` extension and
installed-setup acceptance are recorded in the change feasibility evidence. Unsupported
shortcuts still keep the previous composition enabled and leave activation open.

## Execution states

| State | Meaning | Goal Service phase |
| --- | --- | --- |
| `READY` | Authorized work is due immediately | `active` |
| `RUNNING` | One current attempt is claimed or executing | `active` |
| `RETRY_WAIT` | An automatic reconsideration has a durable due time | `active` |
| `WAITING_USER` | A validated dependency requires owner action | `blocked` |
| `PAUSED` | The owner explicitly suspended execution | `paused` |
| `COMPLETED` | The current objective is verified | `complete` |

The phase mapping is a projection. Process-local activation cannot determine whether work is owed.
Clearing a goal removes it from execution and retains its history. It introduces no seventh state.

Every authorized unfinished goal outside `WAITING_USER` must have a live attempt or a scheduled
automatic action. A periodic reconciler repairs missing actions through the ordinary decision path.

## Decision order

Owner commands, round outcomes, worker events, guard interruptions, checkpoints, timers, and
startup request the same serialized evaluation. Ignore stale results and reconcile any existing
attempt before admitting another. Apply the following order.

1. Honor owner Stop, pause, or clear immediately. An objective edit invalidates obsolete work,
   blocker decisions, and verification. Re-evaluate the edited goal under its current controls.
2. Enter `COMPLETED` when current evidence satisfies the entire objective and applicable gates.
3. Enter `READY` when independent work, a corrective step, or a safe verification action is due.
4. Enter `RETRY_WAIT` when progress depends on technical recovery, an unfinished worker,
   an unavailable verifier, or an external condition that can change without owner action.
5. Enter `WAITING_USER` only when every remaining executable path depends on proven owner action.
6. Otherwise schedule diagnosis, immediately or with backoff. Uncertainty alone proves no blocker.

A new round receives the objective, criteria, revision, attempt identity, verified progress,
last unsuccessful approach, and concrete next action.

## Owner control and coordination

Persist Stop and pause before admitting further work. Cancel the current goal execution where
supported and invalidate pending starts. Only explicit owner resume lifts a pause. Ordinary
messages, edits, worker results, and restarts cannot silently lift it.

Workflows, Loop Guard, workers, and checkpoints may report events or interrupt current execution.
They request controller evaluation for goal continuation. Their non-goal behavior stays unchanged.
The model cannot grant authority, clear owner controls, or commit a terminal goal transition.

Loop Guard may cancel or interrupt a managed repeating round and preserves settled tool results and
pending user input, but it MUST NOT start its own follow-up turn; it reports the interruption or
reset to the controller as failure evidence for diagnosis or a changed approach. Non-goal turns
keep the existing Loop Guard follow-up behavior.

Workflows keeps its checkpoint, evidence, and review gates. In controller mode no supervisor is
mounted for goal execution: a last pending timed ask without an outcome checkpoint or trusted
assumption MUST NOT invoke supervisor withholding or fabricate consent; the turn closes normally
only when no checkpoint records an unresolved `user_decision`. Such a checkpoint remains binding
and takes precedence, refusing the close until the answer, authenticated assumption, or amended
checkpoint is recorded, while the controller evaluates continuation and owner dependencies
independently and preserves independent work. Explicit owner or checkpoint evidence and Workflows
close checks remain binding; standalone legacy mode keeps the existing supervisor behavior where
applicable.

## Blocker validation

A proposal must identify the required action, why only the owner can perform it, alternatives
checked, supporting evidence, and all remaining work that depends on it.

Eligible actions are payment or balance top-up, login, MFA, physical access, provision of
exclusively user-held data, and explicit authority beyond a standing grant. Preserve owner-defined
cost and permission boundaries. A quota with an automatic reset is a technical wait.

Continue independent work and use reversible in-scope defaults for ordinary technical questions.
A proposal's own assertion, an unavailable verifier, or an unbound notification cannot
independently establish or clear a blocker. Rejected proposals return a concrete alternative or
diagnostic step. Independent confirmation and resolution observation come from the deployed
`goalControllerBlockerVerifier` and `goalControllerBlockerResolver` sources. A resolution proof binds
the current goal, revision, and specific dependency; an unbound notification may only trigger an
authoritative re-check and cannot clear another goal or blocker.

An interrupted external shell command remains uncertain until an authoritative result or proven
idempotence resolves it. Reading a source script or other file named in the command is not proof
that the external effect happened and cannot clear that uncertainty by resource-name match.

Expose the required action through the existing goal surface. Re-evaluate on relevant owner input
or observable resolution. Resume automatically once the dependency clears, unless explicitly paused.

## Verified completion

Bind acceptance criteria to the owner-approved objective and revision. Use current artifacts,
test results, and applicable Workflows evidence, including required approvals. For non-mechanical
outcomes, send current `assessment`/`check` criteria to the deployed bounded independent
`goalControllerVerifier` against the original request; mechanical missing evidence is never
overridden. If the evaluator is unavailable or returns malformed output, schedule retry rather
than falling back to self-assessment.

Model `done`, checkpoint `done`, and proposed goal completion request verification. Missing or
failed criteria become concrete follow-up work. An unavailable or malformed verification result
schedules another check. Verification cannot expand or silently reduce the agreed scope.

## Retry and progress

Use increasing retry delays with jitter and a bounded interval. A starting policy is 5 seconds,
15 seconds, 1 minute, 5 minutes, then 15 minutes. Continue at the cap or honor a known reset time.
Prefer event-driven recovery with a timer fallback and avoid model calls during passive waits.

Repeated identical failures require diagnosis, decomposition, or a changed strategy. Restore
exhausted context from verified progress. Assess actual progress beyond file writes. Resume,
extension, recovery, review, and no-effect counters cannot terminate an unfinished goal.
Existing Workflows review rules remain binding.

## Durable execution and recovery

Keep a compact execution record in supported durable session persistence, keyed by session,
goal, and revision. Record state, acceptance basis, attempt identity, claim and admission evidence,
next due time, last decision, and validated blocker. Auxiliary workspace files are disposable.

Persist intent before submission. Allow successive attempts for one revision, with at most one
outstanding attempt at a time. Recheck owner controls and revision at admission and before
committing any result. Deduplicate notifications and correlate admission with the recorded intent.

On startup or a missed event, reconcile the record against authoritative session history.
Recover an admitted attempt or consume its result. Retry an unaccepted intent safely. Lease
expiry alone cannot establish that an attempt was never accepted.

For ambiguous external effects, inspect actual artifacts before replay. Repeat only operations
known to be safe or idempotent. Continue independent work while resolving uncertainty. Missing
records cannot grant authority or justify repeating an uncertain irreversible action.

## Migration and rollback

After the spike and acceptance checks pass, switch execution ownership as one composition change.
Preserve existing completed goals, confirmed pauses and Stops, objectives, revisions, and owner
constraints. Re-evaluate unfinished goals, including legacy technical blocks. Resolve ambiguous
owner-control history before enabling automatic execution for affected goals.

Legacy holds, counters, assumptions, and grants have no independent continuation authority.
Downgrade restores the previous driver and supervisor with the controller disabled. Preserve
session history, owner decisions, and existing user data throughout both transitions.

## Acceptance and limits

Exercise repeated intermediate answers, provider and queue failures, prompt rejection, exhausted
former counters, context loss, worker failures, guard resets, false completion, unsupported
blockers, unavailable verification, and genuine owner-only dependencies. Inject lost events and
crashes before submission, after admission, and after external effects. Race Stop and objective
edits against recovery and verification.

Require an isolated real-DSH run demonstrating one automatic starter, no duplicate admission,
durable owner control, cold-session recovery, and zero manual continuation for a reachable goal.

DSH integration remains unverified until the spike passes. A stopped Host cannot execute work,
and persistent external impossibility or model limitations can prevent successful completion.

## Risk posture

Deployment is a setup-wide plugin composition change on user machines; rollback is a version
downgrade that restores the previous driver and supervisor without rewriting session history or
owner data. Trust boundaries are: the owner controls goals, limits, pauses, Stop, and resume; the
model supplies proposals and work but never grants itself authority; the Goal Controller records
attempts and decisions; Goal Service, session journal, and workspace artifacts are authoritative
recovery evidence; external verifiers and Workflows records are trusted only for the revision and
scope they prove.

Evidence that cannot be mechanically tied to an accepted criterion is not proof of completion.
Uncertain external effects block blind repetition, not independent work, and missing auxiliary
records never grant permission to repeat an irreversible action. Confirmed owner Stops and pauses
outrank worker, timer, verification, and dependency-resolution events. Any transition that could
destroy owner decisions or session history is refused until reconciled from the journal.

Budget: P0 findings block activation, archival, and release. P1 observations are recorded locally
and may be deferred to the archived change's issues without editing reviewed inputs; they do not
waive a reproduced P0.
