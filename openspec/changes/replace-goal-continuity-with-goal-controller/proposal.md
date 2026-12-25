# Replace goal-continuity with a Goal Controller

## Why

An achievable goal can remain idle until its owner sends another “continue” message. The stock
DSH goal-round driver stops automatic execution on abnormal turns, and `goal-continuity` adds
independent recovery limits, holds, and review decisions. A durable active goal can lose its
process-local activation without retaining a scheduled next attempt.

The owner expects an accepted goal to remain an execution obligation. While the Host is available,
internal failures must lead to recovery, verification, or a change of approach. Only verified
completion, explicit owner control, or a proven dependency on the owner may suspend automatic work
indefinitely.

## What Changes

- Adopt option B. Replace the stock goal-round driver and the `goal-continuity` supervisor with
  one Goal Controller. Preserve the DSH Goal Service, `/goal` commands and UI, session log,
  Agent Loop, Workflows, and existing review gates.
- Gate production enablement on an isolated feasibility spike covering exclusive driver
  replacement, native goal-round attribution, durable admission, owner control, and recovery
  of unloaded sessions.
- Introduce six execution states and one ordered decision policy for round outcomes, failures,
  owner actions, worker events, timers, and restart recovery.
- Require every authorized unfinished goal to have work in progress, an automatic next action,
  or a validated dependency on the owner.
- Accept owner-only blockers for payment, login, MFA, physical access, exclusively user-held
  data, or authority beyond an existing grant. Continue independent work whenever possible.
- Treat model completion and blocker reports as proposals. Verify the current objective against
  its acceptance criteria and return unmet criteria to execution.
- Replace terminal internal counters with bounded retry intervals, strategy changes, context
  recovery, and repeated verification. Preserve explicit owner spending and permission limits.
- Persist execution intent, attempt identity, retry decisions, and owner controls. Reconcile
  interrupted attempts against authoritative evidence before repeating work.
- Route automatic goal continuation through the controller. Workflows, Loop Guard, workers,
  and checkpoints retain their execution, interruption, and evidence responsibilities; in
  controller mode Loop Guard and Workflows do not start a competing goal follow-up or invoke
  supervisor withholding.
- Preserve existing goals and confirmed owner decisions during migration. Support rollback
  through a version downgrade without deleting goal history or user data.

## Capabilities

### New Capabilities

- `goal-controller` defines exclusive ownership of automatic goal execution, the six-state
  lifecycle, decision order, blocker and completion verification, retry policy, durable
  recovery, and coordination with other execution components.

### Modified Capabilities

- `goal-continuity` is retired. Remove its supervisory continuation policy, terminal recovery
  budgets, question holds, and independent blocker-review machinery. Transfer applicable
  execution and owner-control requirements to `goal-controller`.
- `work-checkpoints` retains progress and outcome evidence. A goal checkpoint reporting `done`
  requests verification. Checkpoints cannot independently terminate or resume a goal.
- `session-guidance` directs agents to continue authorized work, substantiate owner-only
  dependencies, and supply completion evidence. Remove guidance tied to retired thresholds
  and supervisory decisions.
- `loop-guard` keeps repetition detection, interruption, and preservation of settled tool results
  and pending user input. A goal-controller-managed round reports the interruption or reset to
  the Goal Controller as failure evidence instead of starting its own follow-up; non-goal
  behavior is unchanged.
- `workflows` keeps its checkpoint, evidence, and review gates. In controller mode it does not
  rely on the retired supervisor to withhold a last pending timed ask or fabricate consent; the
  turn closes normally while the Goal Controller evaluates continuation, dependencies, and
  independent work. Standalone legacy mode retains the existing supervisor behavior where
  applicable.

## Impact

- Add `@dsh-studio/plugin-goal-controller` and its setup row. Update effective profile
  composition, package metadata, defaults, generated bundles, documentation, and tests.
- **BREAKING** — Retire the old supervisor and its continuation configuration. The effective
  setup must exclude both previous execution owners whenever the controller is enabled.
- Adapt goal-tool handling and cross-plugin wake paths where required by the proven DSH
  integration. Preserve existing non-goal execution behavior.
- Align Loop Guard and Workflows with the controller's exclusive goal continuation in controller
  mode without changing their non-goal or standalone legacy behavior.
- Validate the replacement through fault injection and an isolated real-DSH acceptance run.
  A reachable goal with available infrastructure and sufficient authority must finish with
  zero manual continuation or round-extension messages.

The change introduces no external execution service or additional standing authority. It cannot
execute while the DSH Host is stopped or guarantee success when external conditions make the
objective impossible.
