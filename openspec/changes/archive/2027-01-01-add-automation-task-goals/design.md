# Design

## Context

See `proposal.md` for motivation. The design was originally checked against fresh `main` at `1ddb3249ca889d594f241f55cbf1eb314ab080c5` (rc123) and the installed DSH packages `0.4.0-rc.1`; the change was then merged with `origin/main` at `1b49ea8e2` (rc125, installed DSH packages `0.4.0-rc.2`) and the merged tree was built and verified on `0.4.0-rc.2`.

Verified contracts that shape the approach:

- `packages/plugin-goal-loop/src/host/index.ts:925-1030` records direct-human triggers only for `source.kind === "user"` and mutates goals at `llm/stream`. `turn/start` clears pending triggers; publication during `session/event` forbids append reentrancy.
- `dsh-schedule/src/runtime.ts:393-402` creates reminder messages with `source: { kind: "schedule" }`; `:85-88, 252, 299` batches only recurring tasks with target kind `session`; `:433` converts `new_once` to `session`; target `new` always gets one fresh session and one single reminder.
- `dsh-schedule/src/index.ts:540-543` exposes async `ScheduleService.view({ id })`, whose entry carries `target.kind` (`new`, `new_once`, or `session`). `dsh-schedule/src/domain.ts:1160-1192` fixes single and batch framing lines, including `schedule_id_json`, `occurrence_at`, `reminder_prompt_json`, and `reminders_json`.
- `dsh-goal/src/index.ts:306-445` exposes `create`, `edit`, `pause`, `resume`, `complete`, `block`, and `clear` with compare-and-set refs; `create` arms a new goal, `edit` preserves phase, activation, and counters but increments revision.
- `dsh-tool-goal/src/authority.ts:65-104` grants `complete` and `blocked` only for a direct-human turn or the exact matching goal round; `edit`, `pause`, and `resume` require a direct-human turn. The first scheduled turn has neither authority.
- `dsh-goal-round-driver/src/index.ts` starts a round only for an `active` and `armed` goal after the agent becomes idle. A cancelled admitted attempt, including a technical abort, is paused durably by the stock driver; goal-loop distinguishes that technical pause from an owner pause and re-arms it. The driver also blocks retryable failures as `queue-failed` and `prompt-rejected`. Owner Stop sets in-memory `ownerStopped` in goal-loop, while the durable goal phase can remain `active` or `paused`; persisted `turn/end` aborted with user reason records the owner action. `dsh-llm/src/index.ts:1071, 1194` implements the adapter stream as an async generator, so wrapping `next()` and awaiting Schedule resolution before the first iteration still mutates the goal before adapter dispatch.
- `packages/plugin-dependencies/src/host/index.ts:235-241` calls `runtime.sessionEnded` on every `session/event` `turn/end`; `runtime.ts:1783-1801` turns every `started` occurrence into `unknown/interrupted`; `runtime.ts:1733-1778` records finish only for `started` and returns `recorded: false, reason: "already-finished"` for a terminal occurrence without echoing its stored outcome. Startup reconciliation also interrupts occurrences left by a dead process.
- `packages/plugin-dependencies/assets/bootstrap.md` already carries the private first-line marker consumed by prompt ownership checks; task prompt reconciliation compares `task.prompt.trim()` and stored `promptHash` (`runtime.ts:749, 986`), so a prompt update reaches existing owned tasks.
- `plugin-dependencies` reaches optional Host services through `ctx.get`/service lookup and owns its tools; the Host tool execution context exposes the invoking live `Agent`, which supplies exact-session identity.

## Goals / Non-Goals

**Goals:**

- Make scheduled target-`new` automation starts goal-backed without changing stock goal authority or adding a second driver.
- Keep reminders, reusable-session tasks, batches, deferred bootstraps, owner controls, and direct-human evidence isolated.
- Make a Dependencies occurrence live across standard goal rounds and recoverable restarts while preserving truthful finish semantics and single-start guarantees.
- Keep the first-stage contract testable through real installed Schedule, Goal Service, goal tools, goal-round driver, Dependencies, and goal-loop in an in-process Host.

**Non-Goals:**

- No upstream DSH changes, no general Automation goal protocol, no new task type or `goalPolicy` field, no UI controls.
- No goal for `session`/`new_once` targets, batch reminders, or reminders in human chats in this first stage.
- No Host-side completion shortcut, no interception of `update_goal`, and no goal-loop completion/clear of scheduled goals.
- No new same-repository concurrency lock for Dependencies runs beyond existing Schedule/admission guarantees.
- No journal schema migration; occurrence-to-goal matching is derived from deterministic occurrence data.

## Decisions

### D1. First-stage eligibility is resolved from the Schedule task target

The hook parses the single reminder framing from the published message, extracts `schedule_id_json`, and awaits `schedule.view({ id })` before mutating the goal. Eligibility requires a successful view with `target.kind === "new"` and exactly one reminder id. `session`, `new_once`, batch framing, missing or malformed ids, absent Schedule service, and view errors are ineligible and fail closed (log only, no goal). This matches the owner-approved first stage and avoids a heuristic based on session text or history.

The schedule view is async. `onLlmStream` keeps a synchronous entry point: it obtains `next()` once (creating an async generator that starts only on iteration) and returns an async generator that awaits eligibility, checks abort, mutates the goal, and then iterates the deferred stream. A rejected/removed message never reaches `llm/stream`; an abort after `llm/stream` start is rechecked after the await and clears the pending schedule trigger without mutation. A view failure or timeout is caught and the model request proceeds without a goal.

Alternatives rejected: reading only `source.kind === "schedule"` (would include reminders/batches); inspecting session history (cannot distinguish a deliberate autonomous task in an existing session); parsing task titles/plugin names (brittle).

### D2. Deferred bootstrap marker separates task-owned goal creation

Dependencies bootstrap prompt gains a second packaged comment marker `<!-- dsh-studio:goal-deferred -->` while keeping its existing first-line ownership marker. The goal-loop hook extracts the reminder prompt from the Schedule framing and skips goal creation when the deferred marker is present. Generic target-`new` tasks without the marker keep automatic hook goal creation.

This lets Dependencies own the occurrence goal after admission without teaching goal-loop about `dependencies_admit`, repository fields, or admission refusal reasons. The generic hook still owns the pre-request timing and scheduling eligibility for all non-deferred tasks. Existing Dependencies-owned Schedule tasks pick up the new bootstrap through the existing prompt-hash reconciliation; no task is recreated and no schedule occurrence is consumed.

Alternative rejected: create a temporary "call `dependencies_admit`" goal in the hook and refine it later. It would require goal-loop to know admission semantics to remove/replace it on refusal, produce a narrow objective in the first turn, and risk a refusal loop.

### D3. Dependencies creates its occurrence goal directly through the Goal Service

Within `dependencies_admit`, after the journal atomically records `started` and before returning `admitted: true`, Dependencies resolves the exact invoking Agent/session and the current goal through the optional Goal Service. It creates a goal only when no current goal exists or the current goal is complete. Any active, paused, blocked, `validated-stop`, or other unfinished goal is foreign/owner-controlled and stays untouched; no second goal is created. Goal lookup or creation failures are logged and never revoke admission or suppress maintenance instructions.

The objective is deterministic from the admitted occurrence (`repository`, `occurrenceKey`, scheduled instant): it names the repository task and occurrence, requires following the returned admission instructions, requires recording a truthful outcome through `dependencies_finish`, and requires completing only after that outcome. Exact objective equality lets later lifecycle checks verify that the session's current goal belongs to this occurrence without adding journal schema fields or a general protocol.

Alternatives rejected: goal-loop parsing Dependencies prompts/results (couples generic hook to one plugin); modifying the journal schema to store goal ids (migration risk); a new Automation protocol (deferred until a second task type needs the same contract). The direct integration is intentionally narrow and local to Dependencies plus Goal Service.

### D4. Occurrence lifetime is goal-aware across turns and restarts

The current single-turn `sessionEnded` assumption is replaced with a durable, goal-aware lifecycle:

- **One continuation classifier.** goal-loop owns a pure/durable classifier over the session's persisted events (and live state while the goal is in memory) that determines whether a goal may continue: recoverable when the matching goal is active without owner-stop provenance, technically paused by a cancelled goal-round attempt, blocked with retryable `queue-failed`/`prompt-rejected`, or blocked at `validated-stop` waiting for the user. Non-recoverable when the session records an owner Stop (`turn/end` aborted with user reason) or owner pause not attributable to a cancelled technical attempt, an owner clear/complete, or a round limit; a later explicit goal create/resume clears the owner-stop classification. The classifier lives with the existing `goalLoop` service and is exposed through one read-only continuation query; this is a narrow query on the existing service, not a general Automation protocol. goal-loop cold discovery attaches persisted `paused` goals only when provenance classifies the pause as technical, and skips owner-stopped or owner-paused goals even when their durable phase is still `active`; re-arm uses the same classifier. Owner Stop in an initial admitted turn therefore cannot be revived by a restart.
- **Turn-end behavior.** Dependencies consults the classifier for the matching goal (deterministic objective from D3 plus session id). Normal or technical `turn/end` keeps a `started` occurrence while the classifier says recoverable or the goal is waiting at `validated-stop`. Owner Stop, owner pause, clear, terminal round limit, or matching-goal completion without a recorded finish moves a still-started occurrence to `unknown/interrupted`. The turn-end path, goal-change path, and periodic reconciliation share one transition helper so they cannot diverge.
- **Restart behavior.** Startup reconciliation checks persisted session events through the Host session query/projection and the same durable classifier before interrupting an occurrence left by a dead Host process. A started occurrence whose session has the matching recoverable goal remains `started`, allowing goal-loop cold discovery to resume the standard round and the same occurrence to finish once. A non-recoverable or absent matching goal keeps the existing interrupted behavior; owner Stop during the initial admitted turn is therefore interrupted even when the durable goal phase still reads `active`. If persisted inspection is unavailable, reconciliation fails closed to interrupted rather than guessing.
- **Finish behavior.** `dependencies_finish` records only for `started`, so a resumed occurrence records exactly one outcome. For an already terminal occurrence, finish returns `recorded: false, reason: "already-finished"` together with the persisted occurrence key, outcome, summary, links, blocker, and finished instant when recorded; the resumed agent can use that authoritative evidence to complete the standard goal round after a crash between persistence and tool-result delivery. Other `recorded: false` results leave work open.
- **Not-finished states are not completion evidence.** An `unknown` or `interrupted` occurrence has no recorded finish outcome and MUST NOT produce `already-finished` or outcome evidence on replay. Its finish response returns `recorded: false, reason: "interrupted"` without a recorded outcome, and the standard goal round MUST NOT complete from that replay.
- **Schedule hook re-arm.** Before resuming an active disarmed goal, the scheduled hook consults the same durable classifier; owner-stopped active/disarmed goals stay unchanged for every later eligible delivery.

The matching check uses the deterministic occurrence objective created by D3 and the occurrence's session id. A foreign goal cannot match, and owner controls are never reopened by a later Schedule delivery. Real-driver tests cover technical pause, `queue-failed`, `prompt-rejected`, `validated-stop`, owner Stop in the initial turn and in a goal round, owner pause, explicit resume, and Host restart before and after occurrence interruption persistence.

Alternatives rejected: mark interrupted on every `turn/end` (breaks every goal round and finish); rely only on in-memory state (loses restart); allow finish to overwrite an interrupted occurrence unconditionally (could fabricate a result for an abandoned run).

### D5. Standard goal round remains the only completion path

The hook never completes, clears, blocks, or bypasses authority; Dependencies never calls Goal Service `complete` or `clear` as a shortcut. In the first schedule turn the stock goal tool still rejects completion because the turn is not direct-human and not a goal round. When the turn ends, the stock goal-round driver sees the active armed goal and starts the next round; the model then completes it through the stock tool after checking the recorded `dependencies_finish` outcome. Recorded `completed`, `failed`, `blocked`, or `skipped` outcomes all satisfy the occurrence objective because the goal means "processed occurrence with truthful outcome", not "all dependency updates succeeded". A repeated finish returning `already-finished` exposes the stored terminal outcome as authoritative evidence and lets the standard round complete; other `recorded: false` results leave the goal open for repair or explicit stop.

The one-standard-round cost is accepted for the first implementation. No `update_goal` interception is added: `tools/pre-execute` cannot synthesize success, and rewriting results via `tools/post-execute` would duplicate authority and hide policy errors. An upstream authority change for trusted automation turns is left as a future option outside this repository.

### D6. Occurrence rules and isolation

- Reminder and batch deliveries never create goals; target-`new` tasks never batch in Schedule.
- Each autonomous occurrence uses its own fresh `new` session and its own goal, so a new occurrence cannot extend an active goal in the same session. If a fresh target-`new` session unexpectedly already has an active goal (foreign/owner), the hook leaves it unchanged.
- Occurrence identity is the Schedule task id plus occurrence instant parsed from framing. For target-`new` schedule reminders, the plugin installs an `agent/pre-step` guard that checks the durable session history (including persisted history after restart) for an already published Schedule `user/message` with the same task id and occurrence instant; the duplicate message is rejected or removed before model dispatch and before goal creation. Thus duplicate delivery produces no repeated task effects for generic tasks as well as no second goal; Dependencies single-start admission remains defense in depth for maintenance starts.
- Schedule messages never enter direct-human evidence; only `source.kind === "user"` does. Subagent and side sessions remain excluded.
- Owner Stop, pause, validated-stop, round-limit, and technical blocks are preserved by both goal creation and lifecycle transitions.

### D7. No interface prototype is required

The change adds no new screen, control, label, or user journey. It changes when an existing goal is created and how an existing Dependencies occurrence survives turns; goal state and notices continue to use the shipped session UI and existing goal presentation. The owner-approved direction is a backend lifecycle change, so three journey variants and an HTML prototype do not apply. Visible verification is limited to existing goal status/notice rendering in the session evidence; a final GIF audit remains conditional in tasks if the implementation changes rendered session-visible text.

## Risks / Trade-offs

- **Bootstrap before admission is not goal-backed:** the deferred marker deliberately creates no goal for the short bootstrap turn. A crash before `dependencies_admit` records `started` has no occurrence goal to resume; existing Schedule/admission behavior applies. This is accepted for the first stage and avoids a narrow permanent goal.
- **First schedule turn cannot complete the goal:** stock authority rejects `update_goal complete` until the standard next round. The model may attempt it once; no work is lost and tests assert the standard round completes. Mirrors the accepted one-round trade-off.
- **Goal Service failure after admission:** maintenance proceeds without a goal; a later turn end interrupts the occurrence unless finished in the same turn. Fail-open protects admission and work instructions; tests cover containment.
- **Restart and owner-stop detection depend on durable session-event classification:** the classifier and goalLoop continuation query are covered by real-driver tests for technical pauses, retryable blocks, owner Stop/pause, explicit resume, and crash timing before/after interruption persistence. If persisted session inspection is unavailable, reconciliation fails closed to interrupted; goal-loop cold recovery also fails closed for owner-stopped goals instead of resuming them.
- **Duplicate-delivery guard is first-stage target-`new` only:** reminder delivery in human chats and reusable-session tasks keep their existing Schedule behavior; their duplicate semantics are unchanged. The guard relies on durable schedule framing identity (`schedule_id_json` + `occurrence_at`) and is tested across restart.
- **Finish replay response is narrowly scoped:** `already-finished` gains persisted outcome fields only for recorded terminal finishes (`completed`, `failed`, `blocked`, or `skipped`); `unknown`/`interrupted` occurrences return no completion evidence and cannot close a goal through replay. Existing consumers that only check `recorded` remain compatible.
- **Foreign goal matching relies on exact deterministic objective:** only Dependencies generates that objective; stock goal tools do not allow model edit in schedule turns, so a foreign goal cannot satisfy the match. Tests cover a foreign active goal remaining untouched and not counted as continuation.
- **Same-repository overlap remains possible for `target.kind = new`:** Schedule does not hold a slot for new-session deliveries, and this change does not add a repository lock. Existing admission single-start per occurrence remains; overlap policy is left for a separate change.
- **No general protocol yet:** a second task plugin needing deferred, goal-backed execution will require repeating the narrow integration. Extract a shared protocol only when that second consumer exists.
- **Disabled rows restore stock behavior:** disabling goal-loop stops schedule hooks/recovery; disabling Dependencies stops task tooling and lifecycle. Existing goals remain ordinary durable goals; no fallback driver is added.

## Migration Plan

No durable data migration or journal schema change is required. On activation, Dependencies prompt reconciliation updates owned Schedule task prompts to the packaged bootstrap containing the deferred marker; bindings and schedule ids remain. Build/gen output ships with the plugin versions. Rollback is disabling the plugin rows or downgrading the packages; existing goals and recorded occurrences remain valid, and stock DSH goals still work without the hooks. Tests and the bounded full-lifecycle load scenario run in isolated temporary storage and never touch the live profile.
