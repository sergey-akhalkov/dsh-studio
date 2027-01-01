# openspec-review-admission Specification

## Purpose

Owns the Host-side spec-review admission for an OpenSpec change: canonical revision state, session
overlays, controlled publication before visible output, implementation guard, unavailable draft
mode and lifecycle binding.

## Requirements

### Requirement: Canonical admission by revision

The Host SHALL compute one canonical spec-review admission per workspace, active change and plan
revision: `incomplete`, `pending`, `findings`, `stale` or `pass`. It SHALL depend only on the plan
inputs and committed review record; only canonical `pass` permits plan handoff, Apply or
implementation.

#### Scenario: Complete plan without review

- **WHEN** proposal, design, tasks and required delta specs exist and no review record exists
- **THEN** canonical admission is `pending` and not `pass`

#### Scenario: Findings block admission

- **WHEN** the current review record verdict is FINDINGS
- **THEN** canonical admission is `findings` and not `pass`

#### Scenario: Stale pass

- **WHEN** a PASS record reviewed a different plan input digest than the current plan
- **THEN** canonical admission is `stale`

#### Scenario: Current pass

- **WHEN** the record verdict is PASS and the current plan digest equals the reviewed digest
- **THEN** canonical admission is `pass`

#### Scenario: Incomplete plan

- **WHEN** a required planning artifact is missing
- **THEN** canonical admission is `incomplete`

#### Scenario: One canonical state across consumers

- **WHEN** two sessions and a panel without a session read the same change revision
- **THEN** all receive the same canonical admission

### Requirement: Session review overlay

The Host SHALL keep a session-scoped overlay per change: `reviewing`, `unavailable`, `draft` or
`cancelled`. An overlay MUST NOT become canonical pass, change canonical admission or alter another
session's overlay. Precedence SHALL be canonical PASS first, then `reviewing`, `unavailable`,
`draft`, `cancelled`, then canonical non-PASS handling. Panel reads without a session expose
canonical admission plus Host-level availability.

#### Scenario: Reviewer running

- **WHEN** an independent reviewer call runs for a session and canonical admission is `pending`
- **THEN** that session overlay is `reviewing` while canonical admission remains `pending`

#### Scenario: One session loses its reviewer

- **WHEN** one session has no callable reviewer while another session can call one and the panel reads without a session
- **THEN** only the first session overlay is `unavailable`; the second session and canonical admission are unchanged

#### Scenario: Pass is shared

- **WHEN** one session records a valid current PASS for the revision
- **THEN** another session sees canonical `pass` on its next read

#### Scenario: Availability is not pass

- **WHEN** no reviewer tool is registered Host-wide
- **THEN** the panel reports canonical admission and separate Host availability, never `pass`

#### Scenario: Draft starts from unavailable

- **WHEN** the session overlay is `unavailable` and the user chooses to discuss the draft
- **THEN** only that session's overlay becomes `draft` and canonical admission is unchanged

#### Scenario: Draft persists until retry

- **WHEN** the session overlay is `draft` and the model answers, then the next response arrives without an explicit retry
- **THEN** the overlay remains `draft`, no reviewer is steered, and plan handoff and Apply stay closed

#### Scenario: Cancelled persists until retry

- **WHEN** the session overlay is `cancelled` and the next response arrives without an explicit retry
- **THEN** the overlay remains `cancelled` and no review is started until the user chooses retry

### Requirement: Plan input allowlist and currentness

The plan digest SHALL cover exactly `proposal.md`, `design.md`, `tasks.md`, required delta specs
and tracked `design/approved/**`. `reviews/**`, delivery evidence and all other paths SHALL be
excluded. Checkbox markers in `tasks.md` SHALL be normalized; every other byte and uncommitted plan
edit SHALL count. Only review-record, delivery-evidence or checkbox changes MUST NOT stale PASS.

#### Scenario: Checkbox-only progress

- **WHEN** only task checkbox markers change after a PASS
- **THEN** canonical admission remains `pass`

#### Scenario: Review record or delivery evidence added

- **WHEN** only `reviews/**` or a delivery-evidence file outside the allowlist changes after a PASS
- **THEN** canonical admission remains `pass`

#### Scenario: Uncommitted plan edit stales pass

- **WHEN** an allowlisted plan input is edited in the working tree after a PASS, whether or not it is committed
- **THEN** canonical admission becomes `stale`

#### Scenario: Task text edit stales pass

- **WHEN** any non-checkbox text in `tasks.md` changes after a PASS
- **THEN** canonical admission becomes `stale`

#### Scenario: Approved reference edit stales pass

- **WHEN** a tracked file under `design/approved/` changes after a PASS
- **THEN** canonical admission becomes `stale`

### Requirement: Portable review record parsing

The Host SHALL accept a current PASS only from a parseable committed `reviews/spec-review.md` that
names the reviewer/session, reviewed commit and verdict. A missing, malformed, unresolved-commit,
uncommitted or non-PASS record MUST NOT open admission, and the reason SHALL distinguish rejection.

#### Scenario: Missing record

- **WHEN** no `reviews/spec-review.md` exists for a complete plan
- **THEN** canonical admission is `pending` with a missing-record reason

#### Scenario: Malformed record

- **WHEN** the record lacks reviewer/session, reviewed commit or a usable verdict
- **THEN** canonical admission is not `pass` and the reason names the malformed record

#### Scenario: Unknown reviewed commit

- **WHEN** the recorded reviewed commit cannot be resolved in the workspace
- **THEN** canonical admission is not `pass` and the reason names the unresolved commit

#### Scenario: Uncommitted record

- **WHEN** only an uncommitted `reviews/spec-review.md` claims PASS
- **THEN** canonical admission is not `pass`

#### Scenario: Current pass record

- **WHEN** the committed record names reviewer/session and commit, verdict PASS and matching digest
- **THEN** canonical admission is `pass` with the reviewed commit and reviewer shown

### Requirement: Reviewer-neutral fallback and unavailable state

The Host SHALL use the existing spec-review preference and fallback order, accepting a valid verdict
from the actual callable reviewer. Callability SHALL use the session's effective tool surface. If no
candidate is callable or all candidates fail before a verdict, the session overlay is `unavailable`;
availability failure MUST NOT create canonical PASS.

#### Scenario: Preferred reviewer unavailable

- **WHEN** the preferred reviewer tool is not callable but a later fallback returns valid PASS
- **THEN** canonical admission accepts the fallback reviewer and records the actual reviewer

#### Scenario: All reviewers unavailable for the session

- **WHEN** no candidate reviewer tool is callable on the session's effective surface
- **THEN** the session overlay is `unavailable` and no PASS is recorded

#### Scenario: Reviewer fails before verdict

- **WHEN** every attempted reviewer fails technically before returning a verdict
- **THEN** the session overlay is `unavailable` and no PASS is recorded

#### Scenario: Findings keep the reviewer

- **WHEN** a reviewer returns a valid FINDINGS verdict
- **THEN** canonical admission is `findings` and the same reviewer is used for the repair round

### Requirement: Controlled publication before visible output

The Host SHALL buffer ordinary model streams for bound author sessions before client publication.
After finish it SHALL apply canonical PASS, then overlay precedence: `reviewing`/`unavailable`/
`cancelled` withhold text and steer nothing; `draft` releases only labelled discussion; without an
overlay, state-specific steers direct incomplete/pending/stale/findings. Tool calls may run while
text and reasoning are withheld; `draft` is the only pre-PASS text exception.

#### Scenario: Incomplete plan steers to complete it

- **WHEN** a bound author session tries to end with text while canonical admission is `incomplete`
- **THEN** its text is withheld, a plan-incomplete notice is shown, and the steer asks for the full plan without starting a reviewer

#### Scenario: Ready plan steers to review

- **WHEN** canonical admission is `pending` or `stale`
- **THEN** text and reasoning are withheld, a review notice is shown, and the steer asks for the configured independent reviewer on the current plan

#### Scenario: Review in progress does not steer again

- **WHEN** the session overlay is `reviewing`
- **THEN** text and reasoning are withheld and no duplicate reviewer steer or review call is started

#### Scenario: Unavailable waits without a steer

- **WHEN** the session overlay is `unavailable`
- **THEN** text and reasoning are withheld, a review-not-completed notice is shown, and no reviewer is started until the user chooses draft discussion or retry

#### Scenario: Draft releases labelled discussion only

- **WHEN** the session overlay is `draft`
- **THEN** only text-only draft discussion with the leading review-not-completed notice is released; no reviewer steer, handoff, Apply or implementation runs

#### Scenario: Cancelled waits for explicit retry

- **WHEN** the session overlay is `cancelled`
- **THEN** text and reasoning are withheld with a review-cancelled notice and no review starts until the explicit retry action

#### Scenario: Findings steer repair

- **WHEN** canonical admission is `findings` and the author produces text at the end of a step
- **THEN** the text is withheld and the steer asks to repair the findings and re-review with the same reviewer

#### Scenario: Tool-call step before PASS

- **WHEN** a bound session calls a planning or reviewer tool while canonical admission is not PASS
- **THEN** the tool call executes and any accompanying text or reasoning is withheld

#### Scenario: Current pass releases output

- **WHEN** the stream finishes while canonical admission is current PASS
- **THEN** the original chunks are released unchanged

#### Scenario: Plan changes during generation

- **WHEN** another session edits a plan input while a response is buffered and stales PASS before release
- **THEN** the buffered text is withheld and non-PASS handling applies

#### Scenario: Unrelated session and auxiliary call

- **WHEN** a session is not bound to the change or an auxiliary-purpose model call runs
- **THEN** its stream is not gated by this admission

#### Scenario: Cancellation and unload

- **WHEN** a buffered stream is cancelled or the plugin unloads before release
- **THEN** the buffer is discarded and no late chunk reaches the client

### Requirement: Draft discussion is not handoff

When the session overlay is `draft`, the Host SHALL release text-only replies only with the
deterministic notice «Ревью не завершено» and classify them as draft discussion, never an approved
plan or handoff. Plan tabs, Apply, handoff controls and managed implementation writes SHALL stay
closed, and any attempt to publish, apply or implement MUST be refused. `draft` and `cancelled`
persist until explicit retry; no PASS is synthesized.

#### Scenario: Discussion question is answered in draft

- **WHEN** the session overlay is `draft` and the user asks about the draft
- **THEN** the reply is released with the leading review-not-completed notice and is marked as draft discussion

#### Scenario: Discussion is not plan handoff

- **WHEN** the model's draft reply says the plan is ready or proposes to implement
- **THEN** the Host still classifies the message as draft discussion, keeps plan handoff and Apply closed, and does not transition to PASS

#### Scenario: Handoff or implementation attempt refused

- **WHEN** a draft-discussion response attempts a plan handoff control, Apply or a managed implementation write
- **THEN** the Host refuses the action and keeps the session overlay `draft`

#### Scenario: Apply stays closed in draft

- **WHEN** canonical admission is not PASS and the session overlay is `draft`
- **THEN** the change is not ready to apply and Apply remains disabled and inert

#### Scenario: Explicit retry starts review

- **WHEN** the user chooses retry from `draft` or `cancelled` or `unavailable`
- **THEN** the session overlay becomes `reviewing` and only a valid current verdict can make canonical admission `pass`

### Requirement: Explore dialogue is not plan admission

Loading or using Explore SHALL show Explore activity for the life line only. Before explicit user
consent and Propose start, Explore MUST NOT create a change binding, gate model text, start a
reviewer or demand a full plan. The Propose handoff after consent is the binding event.

#### Scenario: Explore question is answered normally

- **WHEN** a session is in Explore and the user asks a clarifying question before consent
- **THEN** the reply streams normally, no plan is created and no reviewer is started

#### Scenario: Explore transition after consent

- **WHEN** the user consents to create a change and the session starts Propose
- **THEN** the Propose binding is created before the first plan output and admission gating begins

### Requirement: Implementation guard before PASS

Before canonical PASS, the Host SHALL deny managed file-mutation tool calls (`write`, `edit`,
`apply_patch`) outside the change's planning directory and `reviews/` for bound author and delegated
implementer sessions while allowing planning writes and reads. A reviewer child attempting a
managed write is also denied. The denial MUST name the missing review.

#### Scenario: Direct implementation write denied

- **WHEN** a bound author session calls a managed file-mutation tool for a path outside the change planning directory before PASS
- **THEN** the Host denies the call with the missing review as the reason

#### Scenario: Planning write allowed

- **WHEN** a bound session writes proposal, design, specs, tasks or review records before PASS
- **THEN** the call is allowed

#### Scenario: Delegated implementer inherits the guard

- **WHEN** a delegated implementer session inherits its parent's specific change binding before PASS
- **THEN** its managed file-mutation calls outside planning paths are denied

#### Scenario: Reviewer child cannot write

- **WHEN** a reviewer child bound to a review run calls a managed file-mutation tool
- **THEN** the call is denied

#### Scenario: PASS permits implementation

- **WHEN** the change has a current canonical PASS
- **THEN** managed implementation file calls are no longer denied by this guard

### Requirement: Early session binding and roles

The Host SHALL bind a session before its first model output or managed tool action that can touch a
plan, using durable Propose/Update/Apply intent, an explicit change reference, a single-match
change worktree or read/write intent. Bindings SHALL name a specific change or pending new change
and a role; a child inherits only its parent's specific change, and a reviewer attempt marks its
child as reviewer. A multi-change workspace MUST NOT bind every active change.

#### Scenario: First plan generation is already bound

- **WHEN** a session enters Propose and its first generation contains plan text and a plan-write call for a new change
- **THEN** the session is already bound to pending new change before that output and the write runs only after the publication gate has evaluated it

#### Scenario: Existing change is bound before implementation

- **WHEN** a session reads an existing unreviewed change and then tries to edit source code
- **THEN** the read/intent binds the specific change before the edit guard evaluates that edit

#### Scenario: Two authors stay isolated

- **WHEN** two sessions in one workspace author different changes
- **THEN** each binding names only its own change and neither inherits the other's gate

#### Scenario: Reviewer child is not text-gated

- **WHEN** a bound parent starts a fresh reviewer child for its change
- **THEN** the reviewer child is bound as reviewer for that review run, returns its verdict to the parent without the user text gate, and the parent remains gated until PASS

#### Scenario: Generic child is not a reviewer

- **WHEN** a bound parent starts a non-review subagent for the same change
- **THEN** the child inherits the implementer role and implementation guard but not the reviewer role

#### Scenario: Reload rebuilds binding

- **WHEN** a session resumes after host reload with binding and plan writes in its log
- **THEN** its specific change and role are rebuilt before the next model response is evaluated

#### Scenario: Archive clears binding

- **WHEN** the bound change is archived or disappears
- **THEN** the binding is removed and pending buffered responses are released or discarded without gating a reused session id

### Requirement: Multi-session lifecycle and load

The Host SHALL isolate concurrent sessions, release listeners and buffers on unload or reload,
rebuild bindings from durable logs and parent/reviewer records, and never leak admission, buffers or
output across sessions. The full-lifecycle multi-session load scenario from the proposal SHALL be
reproducible and verified.

#### Scenario: Reviewer child runs while parent is held

- **WHEN** a bound parent starts a reviewer child while its own text output is withheld
- **THEN** the reviewer child runs and its verdict returns to the parent without deadlock or leaked text

#### Scenario: External edit stales another session

- **WHEN** another session edits an allowlisted plan input and invalidates its PASS
- **THEN** the authoring session's next release and the panel see the stale canonical admission

#### Scenario: Full-lifecycle multi-session load

- **WHEN** one workspace runs two authoring sessions, an unrelated session, a reviewer child, an external plan edit, plugin unload and reload, and one completed archive
- **THEN** attribution, staleness, gating, tool execution and buffered output never cross sessions or deadlock, and all listeners and pending buffers are released or rebuilt correctly

#### Scenario: Unload mid-stream

- **WHEN** the plugin unloads while a response is buffered
- **THEN** no late chunk is released and re-enabling starts with clean buffers

### Requirement: Milestone Apply admission requires merged current plan PR

When `reviews/delivery.json` exists, Apply and managed implementation mutations SHALL require a
valid record with `planPr.state: merged` whose `mergeCommit` contains the current plan inputs, plus
current canonical spec-review PASS. The Host SHALL compare the plan-input digest at the recorded
merge commit with the current working-tree plan inputs using the existing plan allowlist and
checkbox normalization. An absent/open plan PR, an edited plan after merge (even with a fresh
PASS), an unresolved merge commit or an invalid record MUST close Apply and be denied with the
unmet reason, while edits inside the change directory and `reviews/` stay allowed. A missing
record SHALL keep PASS-only legacy admission; stale or findings keep Apply closed without
reverting confirmed milestones.

#### Scenario: Plan PR open blocks Apply

- **WHEN** canonical spec review is PASS, a valid record has `planPr` open and a bound author or
  delegated implementer calls a managed file mutation outside the change directory and `reviews/`
- **THEN** the Host denies the call with a reason naming the unmerged plan PR, while planning or
  review-record edits stay allowed

#### Scenario: Plan PR merged opens Apply

- **WHEN** a valid record has `planPr` merged with a merge commit whose plan inputs match the
  current plan, and canonical spec admission is current PASS
- **THEN** the Host permits managed implementation mutations for the bound author and delegated
  implementer

#### Scenario: Plan edited after merge blocks Apply despite fresh PASS

- **WHEN** the plan inputs change after the recorded `planPr.mergeCommit` and spec review returns
  a fresh PASS
- **THEN** the Host denies managed implementation mutations with a reason naming the updated plan
  PR that must be merged and recorded, while Review stays confirmed and Apply stays active with a
  warning

#### Scenario: Updated plan merge reopens Apply

- **WHEN** an updated or new plan PR is merged, `planPr` records its merged URL and merge commit
  matching the current plan inputs, and spec admission is current PASS
- **THEN** the Host permits managed implementation mutations again

#### Scenario: Unresolved merge commit blocks Apply

- **WHEN** the record has `planPr` merged but its `mergeCommit` cannot be resolved or read
- **THEN** the Host denies managed implementation mutations with an unverifiable plan-merge reason
  while planning and review-record edits stay allowed

#### Scenario: Invalid record blocks Apply

- **WHEN** canonical spec review is PASS and the record fails schema or sequence validation
- **THEN** the Host denies managed implementation mutations with the record error as the reason and
  grants no delivery milestone

#### Scenario: Missing record keeps legacy

- **WHEN** a change has no delivery record and canonical spec admission is current PASS
- **THEN** the Host keeps the existing PASS-only implementation admission

#### Scenario: Stale review after plan PR opens

- **WHEN** a valid record has `planPr` open and canonical spec review becomes stale or findings
- **THEN** the Host denies managed implementation mutations with the review reason while the
  confirmed Propose milestone remains done and Apply stays closed until fresh PASS and plan merge

#### Scenario: Stale review after plan merge

- **WHEN** a valid record has `planPr` merged with a current plan-merge match and canonical spec
  review becomes stale or findings
- **THEN** Review stays done and Apply stays active as a milestone with a warning, the Host denies
  managed implementation mutations until fresh PASS, and current PASS opens Apply again

#### Scenario: Overlay cannot substitute for canonical PASS

- **WHEN** canonical admission is not PASS and the session has an unavailable, draft, cancelled or
  reviewing overlay
- **THEN** the Host still denies managed implementation mutations; the overlay changes only that
  session's contextual actions and never another session's admission or a confirmed milestone

#### Scenario: Resumed plan PR merge requirement

- **WHEN** a valid record has a merged plan PR matching current plan inputs but an implementation
  PR is already open
- **THEN** the plan merge still satisfies the Host Apply admission; later stale integration is a
  warning under Verify and never closes Apply again

#### Scenario: Plan review becomes stale after opening PR

- **WHEN** a plan edit after PASS stales spec review while `planPr` is open
- **THEN** the Host's next admission check denies implementation writes until fresh PASS and a
  merged plan matching current inputs, while the confirmed Propose milestone stays recorded
