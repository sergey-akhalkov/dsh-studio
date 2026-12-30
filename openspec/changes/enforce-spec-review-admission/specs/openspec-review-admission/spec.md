# Spec Delta

## Purpose

Owns the Host-side spec-review admission for an OpenSpec change: exact-revision review state,
controlled publication before visible model output, implementation guards and unavailable-review
handling across sessions.

## ADDED Requirements

### Requirement: Host-owned admission by revision

The Host SHALL compute one spec-review admission per active change from the complete plan inputs
and its review record and expose that state to every consumer. States SHALL be `incomplete`,
`pending`, `reviewing`, `findings`, `stale`, `pass` or `unavailable`; only `pass` with a matching
input digest permits plan handoff or implementation.

#### Scenario: Complete plan without review

- **WHEN** proposal, design, tasks and required delta specs exist and no review record exists
- **THEN** the admission is `pending` and not `pass`

#### Scenario: Findings block admission

- **WHEN** the current review record verdict is FINDINGS
- **THEN** the admission is `findings` and not `pass`

#### Scenario: Stale pass

- **WHEN** a PASS record reviewed a different plan input digest than the current plan
- **THEN** the admission is `stale`

#### Scenario: Current pass

- **WHEN** the record verdict is PASS and the current plan digest equals the reviewed digest
- **THEN** the admission is `pass`

#### Scenario: Incomplete plan

- **WHEN** a required planning artifact is missing
- **THEN** the admission is `incomplete`

#### Scenario: Review in progress

- **WHEN** an independent reviewer call is running for the bound change
- **THEN** the admission is `reviewing` and not `pass`

### Requirement: Plan digest includes only plan inputs

The plan digest SHALL include proposal, design, tasks, required delta specs and tracked approved
references, and SHALL exclude `reviews/**`. Checkbox markers in `tasks.md` SHALL be normalized
before hashing; all other bytes and uncommitted working-tree inputs SHALL count. Adding a review
record or checking a task alone MUST NOT stale PASS; any other plan input change SHALL.

#### Scenario: Checkbox-only progress

- **WHEN** only task checkbox markers change after a PASS
- **THEN** the admission remains `pass`

#### Scenario: Review record added

- **WHEN** only `reviews/spec-review.md` changes or is added after a PASS
- **THEN** the admission remains `pass`

#### Scenario: Uncommitted plan edit stales pass

- **WHEN** a plan input is edited in the working tree after a PASS, whether or not it is committed
- **THEN** the admission becomes `stale`

#### Scenario: Task text edit stales pass

- **WHEN** any non-checkbox text in `tasks.md` changes after a PASS
- **THEN** the admission becomes `stale`

#### Scenario: Approved reference edit stales pass

- **WHEN** a tracked file under `design/approved/` changes after a PASS
- **THEN** the admission becomes `stale`

### Requirement: Portable review record parsing

The Host SHALL accept a current PASS only from a parseable `reviews/spec-review.md` that names the
reviewer/session, reviewed commit and verdict. A missing, malformed, unresolved-commit or non-PASS
record MUST NOT open admission, and the reported reason SHALL distinguish the rejection.

#### Scenario: Missing record

- **WHEN** no `reviews/spec-review.md` exists for a complete plan
- **THEN** admission is `pending` with a missing-record reason

#### Scenario: Malformed record

- **WHEN** the record lacks reviewer/session, reviewed commit or a usable verdict
- **THEN** admission is not `pass` and the reason names the malformed record

#### Scenario: Unknown reviewed commit

- **WHEN** the recorded reviewed commit cannot be resolved in the workspace
- **THEN** admission is not `pass` and the reason names the unresolved commit

#### Scenario: Current pass record

- **WHEN** the record names reviewer/session and commit, verdict PASS and matching digest
- **THEN** admission is `pass` with the reviewed commit and reviewer shown

### Requirement: Reviewer-neutral fallback and unavailable state

Spec-review admission SHALL use the existing spec-review preference and fallback order and accept a
valid verdict from the actual callable reviewer. A reviewer is callable only on the session-effective
tool surface. If no candidate is callable or every candidate fails before a verdict, admission is
`unavailable`; availability failure MUST NOT create PASS.

#### Scenario: Preferred reviewer unavailable

- **WHEN** the preferred reviewer tool is not callable but a later fallback returns valid PASS
- **THEN** admission accepts the fallback reviewer and records the actual reviewer

#### Scenario: All reviewers unavailable

- **WHEN** no candidate reviewer tool is callable for the session
- **THEN** admission is `unavailable` and no PASS is recorded

#### Scenario: Reviewer fails before verdict

- **WHEN** every attempted reviewer fails technically before returning a verdict
- **THEN** admission is `unavailable` and no PASS is recorded

#### Scenario: Findings keep the reviewer

- **WHEN** a reviewer returns a valid FINDINGS verdict
- **THEN** admission is `findings` and the same reviewer is used for the repair round

### Requirement: Controlled publication before visible output

While a bound session has a change whose admission is not current PASS, the Host SHALL buffer its
ordinary model stream before client publication. After the attempt finishes, current PASS releases
the original chunks; otherwise tool-call blocks may run, text and reasoning MUST NOT reach the user,
and a deterministic notice plus turn steer SHALL direct the session to review.

#### Scenario: Text-only attempt before PASS

- **WHEN** a bound session produces a text-only model response while admission is `pending`
- **THEN** the response text does not reach the client, a deterministic review notice is shown, and the turn continues with a steer to run the reviewer

#### Scenario: Tool-call step before PASS

- **WHEN** a bound session calls a reviewer tool while admission is not PASS
- **THEN** the tool call executes and any accompanying text or reasoning is withheld

#### Scenario: Current pass releases output

- **WHEN** the stream finishes while admission is current PASS
- **THEN** the original chunks are released unchanged

#### Scenario: Plan changes during generation

- **WHEN** another session edits a plan input while a response is buffered and stales the PASS before release
- **THEN** the buffered text is withheld and the gate applies the non-PASS response

#### Scenario: Unrelated session and auxiliary call

- **WHEN** a session not bound to an unreviewed change or an auxiliary-purpose model call runs
- **THEN** its stream is not gated by this change

#### Scenario: Cancellation and unload

- **WHEN** a buffered stream is cancelled or the plugin unloads before release
- **THEN** the buffer is discarded and no late chunk reaches the client

### Requirement: Unavailable draft discussion stays honest

When no reviewer route is callable, the Host SHALL keep admission `unavailable` and allow ordinary
draft-discussion text prefixed with a deterministic notice that review is not completed. Plan
handoff and Apply MUST remain closed; no PASS may be synthesized. A later callable reviewer SHALL
return the change to pending review.

#### Scenario: Draft discussion while unavailable

- **WHEN** admission is `unavailable` and the user asks about the draft
- **THEN** the model's discussion text is released with a leading review-not-completed notice

#### Scenario: Apply stays closed while unavailable

- **WHEN** admission is `unavailable`
- **THEN** the change is not ready to apply and the Apply action remains disabled

#### Scenario: Reviewer becomes available later

- **WHEN** a reviewer route becomes callable and the session starts it
- **THEN** admission returns to `reviewing` or `pending` and can become `pass` only with a valid current verdict

### Requirement: Implementation guard before PASS

Before current PASS, the Host SHALL deny managed file-mutation tool calls outside the change's
planning directory and `reviews/` for a bound session while allowing planning writes and reads. The
guard SHALL apply to delegated sessions bound to the same change workspace and MUST name the missing
review in the denial.

#### Scenario: Direct implementation write denied

- **WHEN** a bound session calls a managed file-mutation tool for a path outside the change planning directory before PASS
- **THEN** the Host denies the call with the missing review as the reason

#### Scenario: Planning write allowed

- **WHEN** a bound session writes proposal, design, specs, tasks or review records before PASS
- **THEN** the call is allowed

#### Scenario: Delegated session inherits the guard

- **WHEN** a delegated session works in the same change workspace before PASS
- **THEN** its managed file-mutation calls outside planning paths are denied

#### Scenario: PASS permits implementation

- **WHEN** the change has a current PASS
- **THEN** managed implementation file calls are no longer denied by this guard

### Requirement: Session binding and lifecycle

The Host SHALL bind session authors from durable write evidence and rebuild bindings from the
session log after reload; delegated sessions in the change workspace inherit the active change
binding. It SHALL isolate concurrent sessions, release listeners and buffers on unload or reload,
and never leak one session's admission or output to another.

#### Scenario: Two authoring sessions stay isolated

- **WHEN** two sessions in one workspace author different changes and one is gated
- **THEN** only the affected session's plan output is withheld and the other session's output and admission remain independent

#### Scenario: External edit stales another session

- **WHEN** another session edits a reviewed plan and invalidates its PASS
- **THEN** the authoring session's next release sees the stale admission

#### Scenario: Reviewer child runs while parent is held

- **WHEN** a bound parent starts a fresh independent reviewer child while its own text output is withheld
- **THEN** the reviewer child runs without inheriting the parent's text gate and its verdict returns to the parent

#### Scenario: Full-lifecycle multi-session load

- **WHEN** one workspace runs two authoring sessions, an unrelated session, a reviewer child, an external plan edit, plugin unload and reload, and one completed archive
- **THEN** attribution, staleness, gating, tool execution and buffered output never cross sessions or deadlock, and all listeners and pending buffers are released or rebuilt correctly

#### Scenario: Reconnect rebuilds binding

- **WHEN** a session resumes after host reload with plan writes in its log
- **THEN** its change binding is rebuilt before the next model response is released
