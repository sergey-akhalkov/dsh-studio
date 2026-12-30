# Proposal

## Why

Scheduled Automation tasks with a `new` target run in fresh root sessions, but the direct-message goal hook ignores `source.kind === "schedule"`. A long maintenance run therefore has no durable goal, so an early turn end, technical stop, or Host restart does not trigger continuation through the stock goal-round driver. Dependencies also assumes a single-turn occurrence today: `turn/end` marks an admitted occurrence interrupted, so adding a goal without fixing that lifecycle would make `dependencies_finish` fail after the first goal round.

## What Changes

- Extend `@dsh-studio/plugin-goal-loop` to create or arm a root session goal for published Schedule deliveries whose task target is `new` (including manual Run now). Existing-session reminders, `new_once` and `session` targets, batch reminder deliveries, non-schedule notices, subagent traffic, owner pauses, and validated stops do not get a hook-created goal.
- Keep schedule triggers separate from direct-human evidence, keep stock `update_goal` authority unchanged, leave the first schedule turn outside goal-round completion authority, and let the standard goal-round driver complete or continue the goal. Do not add a competing driver or Host completion shortcut.
- Guard target-`new` scheduled deliveries against duplicate execution: when the same Schedule task id and occurrence instant is already present as a published Schedule message in the session's durable history, reject or remove the duplicate before model dispatch so no repeated task effects occur, not merely no second goal.
- Introduce a packaged `goal-deferred` marker for task-owned bootstrap prompts. Dependencies bootstrap carries the marker, so the generic hook creates no temporary "call `dependencies_admit`" goal; Dependencies creates the maintenance goal through the Goal Service only after `dependencies_admit` returns `admitted: true`, with an objective naming the repository task and occurrence and the truthful `dependencies_finish` contract. Admission refusals create no goal; existing foreign or owner-controlled goals are not replaced.
- Make a started Dependencies occurrence survive multiple turns and a Host restart while its matching automation goal is recoverable under a durable continuation classification, including active goals, validated stops waiting for the user, technical pauses, and retryable `queue-failed`/`prompt-rejected` blocks. Normal `turn/end`, technical stops, and recoverable restarts do not mark it interrupted; owner Stop (including during the initial admitted turn before a goal-round attempt), owner pause, terminal goal stop, clear, or completion without a recorded finish leaves the occurrence outcome-unknown and is never auto-resumed after restart. `dependencies_finish` continues to record the outcome for the same occurrence after resumed goal rounds.
- Make finish replay authoritative: a repeated `dependencies_finish` for an already terminal occurrence returns `recorded: false` with reason `already-finished` plus the persisted occurrence outcome, so after a crash between journal persistence and tool-result delivery the resumed agent can verify the recorded outcome and complete the standard goal round without rerunning work. Other unsuccessful writes leave work open.
- Enforce the approved occurrence rules: reminder batches create no goal; each autonomous occurrence uses its own session and goal; a new occurrence in a session with an active goal never replaces or extends it; repeated delivery of the same occurrence creates no second goal or rerun; owner Stop, pause, and `validated-stop` are never reopened by a later delivery.
- Update goal-loop and Dependencies tests, including a bounded two-suite integration matrix: real installed `dsh-schedule` with Dependencies in `schedule-service.integration.test.ts`, and multi-session lifecycle coverage with deterministic `FakeSchedule` in `full-lifecycle.integration.test.ts` using real SessionStore, Goal Service, goal tools, goal-round driver, Dependencies, goal-loop, and a deterministic LLM adapter.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `goal-loop`: scheduled Automation-task eligibility, deferred-bootstrap handling, schedule/direct-human evidence isolation, occurrence idempotence, and unchanged stock completion authority.
- `dependency-maintenance`: goal-backed admitted occurrence, goal ownership/objective rules, multi-turn and restart occurrence lifetime, and truthful finish semantics under the standard goal round.

## Impact

Affected code is limited to `packages/plugin-goal-loop/**`, `packages/plugin-dependencies/**`, their tests and generated `lib/**` output, and optional guidance text if required by verification. No upstream DSH change, new dependency, new UI, or general Automation protocol is introduced. Schedule task prompts owned by Dependencies are reconciled to the packaged bootstrap marker on startup. Same-repository concurrent-run exclusion remains existing Schedule behavior and is not expanded by this change.

## Full-lifecycle load scenario

The change touches plugin Host event handlers (`agent/pre-step`, `session/event`, `llm/stream`, and goal coordination). The implementation verifies a bounded in-process matrix split across two integration suites: `packages/plugin-goal-loop/test/schedule-service.integration.test.ts` mounts the real installed `dsh-schedule` with the real Dependencies plugin entry and verifies actual target-`new` delivery, existing-session reminder exclusion, and Dependencies admission/finish; `packages/plugin-goal-loop/test/full-lifecycle.integration.test.ts` uses two root sessions and one subagent with real `dsh-session-store`, `dsh-goal`, `dsh-tool-goal`, `dsh-goal-round-driver`, `plugin-goal-loop`, and the real Dependencies plugin entry to run admitted occurrence success, owner Stop followed by restart, technical pause and retryable `prompt-rejected` across actual restarts, crash after finish persistence before result delivery, duplicate target-`new` delivery, and concurrent root-session traffic. Schedule delivery in Dependencies lifecycle cases uses the repository's deterministic `FakeSchedule` test double with installed framing. Counters assert one goal per admitted occurrence, no goal for reminders/refusals, one recorded finish after resumed rounds, zero repeated task effects for duplicate delivery, no resumed owner-stopped goal, no cross-session mutation, and no duplicate goal-round driver.
