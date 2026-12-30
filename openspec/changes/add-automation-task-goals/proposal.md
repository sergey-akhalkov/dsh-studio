# Proposal

## Why

Scheduled Automation tasks with a `new` target run in fresh root sessions, but the direct-message goal hook ignores `source.kind === "schedule"`. A long maintenance run therefore has no durable goal, so an early turn end, technical stop, or Host restart does not trigger continuation through the stock goal-round driver. Dependencies also assumes a single-turn occurrence today: `turn/end` marks an admitted occurrence interrupted, so adding a goal without fixing that lifecycle would make `dependencies_finish` fail after the first goal round.

## What Changes

- Extend `@dsh-studio/plugin-goal-loop` to create or arm a root session goal for published Schedule deliveries whose task target is `new` (including manual Run now). Existing-session reminders, `new_once` and `session` targets, batch reminder deliveries, non-schedule notices, subagent traffic, owner pauses, and validated stops do not get a hook-created goal.
- Keep schedule triggers separate from direct-human evidence, keep stock `update_goal` authority unchanged, leave the first schedule turn outside goal-round completion authority, and let the standard goal-round driver complete or continue the goal. Do not add a competing driver or Host completion shortcut.
- Introduce a packaged `goal-deferred` marker for task-owned bootstrap prompts. Dependencies bootstrap carries the marker, so the generic hook creates no temporary "call `dependencies_admit`" goal; Dependencies creates the maintenance goal through the Goal Service only after `dependencies_admit` returns `admitted: true`, with an objective naming the repository task and occurrence and the truthful `dependencies_finish` contract. Admission refusals create no goal; existing foreign or owner-controlled goals are not replaced.
- Make a started Dependencies occurrence survive multiple turns and a Host restart while its matching automation goal is active or waiting for the user. Normal `turn/end`, technical stop, and recoverable restart do not mark it interrupted; owner Stop, pause, terminal goal stop, clear, or completion without a recorded finish still leave the occurrence outcome-unknown. `dependencies_finish` continues to record the outcome for the same occurrence after resumed goal rounds.
- Enforce the approved occurrence rules: reminder batches create no goal; each autonomous occurrence uses its own session and goal; a new occurrence in a session with an active goal never replaces or extends it; repeated delivery of the same occurrence creates no second goal or rerun; owner Stop, pause, and `validated-stop` are never reopened by a later delivery.
- Update goal-loop and Dependencies tests, including a bounded full-lifecycle multi-session load scenario using real Schedule, SessionStore, Goal Service, goal tools, goal-round driver, Dependencies, goal-loop, and a deterministic LLM adapter.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `goal-loop`: scheduled Automation-task eligibility, deferred-bootstrap handling, schedule/direct-human evidence isolation, occurrence idempotence, and unchanged stock completion authority.
- `dependency-maintenance`: goal-backed admitted occurrence, goal ownership/objective rules, multi-turn and restart occurrence lifetime, and truthful finish semantics under the standard goal round.

## Impact

Affected code is limited to `packages/plugin-goal-loop/**`, `packages/plugin-dependencies/**`, their tests and generated `lib/**` output, and optional guidance text if required by verification. No upstream DSH change, new dependency, new UI, or general Automation protocol is introduced. Schedule task prompts owned by Dependencies are reconciled to the packaged bootstrap marker on startup. Same-repository concurrent-run exclusion remains existing Schedule behavior and is not expanded by this change.

## Full-lifecycle load scenario

The change touches plugin Host event handlers (`session/event`, `llm/stream`, and goal coordination). The implementation SHALL reproduce and verify a bounded in-process Cordis Host scenario with real installed `dsh-session-store`, `dsh-goal`, `dsh-tool-goal`, `dsh-goal-round-driver`, `dsh-schedule`, `plugin-goal-loop`, and `plugin-dependencies`, substituting only a deterministic LLM adapter, deterministic validator responses, and test-owned temporary storage. It creates two root sessions and one subagent, runs an admitted target-`new` Dependencies occurrence through bootstrap refusal and success paths, a normal reminder in an existing human session, owner Stop/pause, a technical stop, a Host restart, duplicate delivery, and concurrent root-session traffic. Counters assert one goal per admitted occurrence, no goal for reminders/batches/refusals, one recorded finish after resumed rounds, no cross-session mutation, and no duplicate goal-round driver.
