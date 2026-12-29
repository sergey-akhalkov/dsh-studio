# Design

## Context

See `proposal.md` for motivation and `specs/automation-placement/spec.md` for the behavior contract.
The target is DSH `0.4.0-rc.1` (pinned by `dsh.json`). Inspection of the installed packages and
`plugin-remote-agents` establishes the mechanisms this design relies on:

- `dsh-agent-loop/src/agent.ts` calls the `agent/pre-step` waterfall after claiming Messages from
  the inbox and before `step/start` and the model request. A listener may return `{ kind: 'reject' }`
  or replace `messages`; at step 1 an empty `messages` array closes the turn without a model call.
- `dsh-agent-loop/src/agent.ts` invokes the default pre-step decision with claimed messages plus a
  runtime-context Message. Therefore suppressing every claimed Message requires returning an empty
  `enter` decision directly instead of calling `next()`.
- An empty `enter` at step 1 returns from the turn before the loop's trailing queue check. A
  queued next-turn Message behind the suppressed reminder would wait for an external wake.
  `Agent.wake()` consumes already-pending inbox input without inserting a Message, and
  `agent/status` emits `idle` after the driver commits its idle phase. Both are public contracts in
  `dsh-agent/src/runtime-types.ts`; this design uses them to resume the queue deterministically.
- `dsh-schedule/src/runtime.ts` sends reminders with `agent.followup(message)`, flushes the Session,
  and commits the delivery receipt and next occurrence before the agent's pre-step runs. Schedule
  Messages carry `source: { kind: 'schedule' }`; `dsh-schedule/src/domain.ts` renders one-shot
  `schedule_id_json` and batch `reminders_json` fields in their text.
- `packages/plugin-remote-agents/src/host/runtime.ts` exposes `leaseStatus()`, backed by the Raft
  leader lease. `active` means this PC holds the active quorum-backed lease and does not require a
  bound lead Session. It throws while the cluster is unconfigured or stopped.
- `packages/plugin-remote-agents/src/host/index.ts` already obtains `ctx.on`, `ctx.inject`, and
  effect cleanup for Host listeners; `plugin-loop-guard` and `plugin-goal-loop` demonstrate the
  `agent/pre-step` listener and `ctx.provide` service patterns.

The change is Host-only. There is no Client or CLI UI surface in scope, so no visual prototype or
journey-variant choice applies; the consumer contract is the Host service below.

## Goals / Non-Goals

**Goals:**

- One shared per-PC service and one `agent/pre-step` listener in `plugin-remote-agents`; consumer
  plugins add no hooks and duplicate no message parsing.
- Leader-only decisions use the active quorum-backed leader lease, not the bound lead Session or an
  owner proof.
- A suppressed reminder leaves no user Message, step, or model request, while Schedule still records
  delivery and advances normally.
- Ordinary tasks, user Messages, mixed batches, other pre-step listeners, manual `Run now`, and
  `submit()` remain correct, including queued ordinary input behind a suppressed reminder.
- A test-only canary fixture allows live verification without a real dependency-update task.

**Non-Goals:**

- No DSH, `dsh-schedule`, `dsh-tool-schedule`, or `dsh-client-ui-schedule` changes.
- No Automation tasks editor field and no settings-page toggle in this change.
- No cluster replication of task definitions or placement marks.
- No Raft occurrence claim, exactly-once execution, cancellation after lease loss, or
  cross-occurrence overlap control.
- No change to Git cleanup; it remains an ordinary all-PC task.
- No new provider plugin package; the service belongs to `plugin-remote-agents`.

## Decisions

### Service and registry in `plugin-remote-agents`

Add a Host module `packages/plugin-remote-agents/src/host/automation-placement.ts` that owns a local
JSON registry under the Remote agents state directory and publishes `automationPlacement` with
`ctx.provide` for the lifetime of the plugin effect. A separate package would duplicate the
Remote agents dependency and add another bundle row; a shared library would still need one owner
to install the hook and register the service.

The service exposes:

- `createLeaderTask(request)` — calls Schedule `create()` with a new-Session target, registers the
  returned id as leader-only, and returns the created entry. An omitted target defaults to
  `new_once`; a `session` target rejects with a named error. If registry persistence fails, the
  helper deletes the newly created task and returns the combined failure.
- `setLeaderOnly(taskId)` — verifies the local Schedule task exists, then persists the mark.
- `clear(taskId)` — removes the mark idempotently.
- `isLeaderOnly(taskId)` and `list()` — read the in-memory registry loaded from durable state.

The registry maps Schedule task ids to leader-only marks only; absence means ordinary. Mutations
write atomically and then update the in-memory map. Loading a corrupt registry fails service
initialization with an explicit error instead of silently treating it as empty. Marks are
PC-local; plugins that provision tasks on several PCs create and mark one local copy on each PC.

The service uses `ctx.get('schedule')` lazily so `plugin-remote-agents` does not gain a hard Schedule
dependency for its existing cluster features. Consumer plugins declare
`inject = ['schedule', 'automationPlacement']`; if Remote agents or the service is absent, they do
not create leader-only tasks and therefore cannot silently fall back to all-PC execution.
`createLeaderTask` allows `new_once` and `new`; a dedicated new Session is recommended because an
existing Session id is local to one PC and because mixed batches are more complicated to filter.

Errors use stable codes in the service contract: `schedule-unavailable`, `task-not-found`,
`session-target-unsupported`, `invalid-request`, and `registry-failed`. Messages name the failed
field or recovery action.

### Leader lease check

The gate calls `runtime.leaseStatus()` and treats only `active === true` as leader. Any exception
from an unconfigured or stopped cluster is caught and treated as not leader. This reuses the Raft
lease semantics that already require quorum contact and a valid term/epoch; comparing a stored
leader id or using the bound lead Session would be weaker or would incorrectly disable ordinary
leader-only tasks when no lead Session is bound.

### Pre-step gate

Register one `agent/pre-step` listener in the same effect as the service. On each invocation:

1. If no task in the current claimed Messages is leader-only, or if this PC is the active leader,
   call `next()` unchanged. Other listeners and the default runtime-context behavior remain intact.
2. On a non-leader, inspect only Messages whose `source.kind === 'schedule'`. Parse the pinned
   one-shot `schedule_id_json` or batch `reminders_json` payloads from text content. Unrecognized
   Schedule Messages are left unchanged and produce a warning; the hook never throws into the
   agent loop.
3. Remove a fully leader-only Message. For a mixed batch, rebuild the batch text with only the
   ordinary reminders while preserving the Message id and `source`. This keeps Schedule receipts
   bound to the same Message identity.
4. If filtering leaves no claimed Messages at all, return `{ kind: 'enter', messages: [] }` without
   calling `next()`. At step 1 this closes the turn without `step/start`, `user/message`, or a model
   request. If other Messages remain, call `next()`, preserve its rejection or added Messages, and
   apply the same drop/rewrite transform to its returned list.

The gate is synchronous apart from the waterfall's own `next()` promise. It reads a snapshot of the
in-memory registry; concurrent service writes affect only later steps.

### Suppression continuation and cleanup

When the gate returns an empty `enter`, it adds the `Agent` object to an effect-local `WeakSet` of
suppressed turns. The same effect registers `ctx.on('agent/status', ({ agent, status }) => ...)`.
On `idle`, the listener deletes the Agent from the set and, when `agent.inbox.nextTurn` or
`agent.inbox.nextStep` is non-empty, calls `agent.wake()` inside a guarded log-and-catch block. It
does not create or rewrite a Message.

The wake check runs when the driver is genuinely idle, so it covers both Messages already queued
behind the suppressed reminder and Messages appended between the pre-step decision and idle. If
the next queued Message is another suppressed leader-only reminder, that new turn suppresses it
and adds the Agent to the set again; the chain ends when ordinary work runs or the inbox drains.
The WeakSet retains no disposed Agents, and effect disposal removes both the pre-step and status
listeners. If the plugin is unloaded before the suppressed turn becomes idle, the deferred wake is
discarded and remaining input waits for the next ordinary wake; this is part of the documented
unload boundary.

### Test-only canary fixture

Export a Host-only fixture as `@dsh-studio/plugin-remote-agents/canary`, built from a separate
`src/host/canary.ts` entry and not referenced by `cordis.fragment.yml` or setup defaults. When
mounted in a test profile it ensures two harmless tasks exist on that PC: `canary-leader` through
`createLeaderTask` and `canary-all` through Schedule `create()`, both with `new_once`, a short
interval, and prompts that only ask the model to reply `LEADER_OK` or `ALL_OK`. It stores its task
ids locally and leaves cleanup to the operator or throwaway test profile; it is test tooling, not
a shipped product row.

Live acceptance mounts this fixture on two clustered PCs and verifies leader-only replies only on
the leader, all-PC replies on both, and no model reply on the follower for the leader-only task,
then repeats after leadership changes. If the fixture is not mounted, no shipped profile changes.

### No UI

The stock Automation tasks editor and Remote agents settings remain unchanged. A host service and
test fixture are sufficient for plugin creators and acceptance. A manual toggle page is deferred;
adding it later would be a separate Client UX change and does not alter this Host contract.

### Platform pin discipline

The reminder parser and all feasibility evidence target DSH `0.4.0-rc.1`. Root `pnpm` hooks run
`scripts/update-dsh.ts`, which otherwise resolves and rewrites the newest compatible DSH. Every
build, test, and gate command in this change therefore runs with `DSH_SKIP_UPDATE=1`; the
implementation verifies that `dsh.json` still pins `0.4.0-rc.1` and that dependency pins did not
change. Updating DSH is a separate change that re-opens feasibility review for the pinned framing.

## Risks / Trade-offs

- **Scheduler has already acted on a suppressed reminder** → Accepted by the proposal: delivery
  receipt, next occurrence, and possibly an empty target Session exist on a non-leader. Tests assert
  no user Message, `step/start`, or model request rather than expecting the task to pause.
- **Plugin disabled, unloaded, or crashed removes the gate** → Leader-only reminders proceed as
  ordinary tasks. Task-creator plugins inject the service and do not create leader-only tasks when
  it is unavailable; the limitation is documented and tested as the unload behavior.
- **Pinned reminder framing changes in a future DSH** → Parsing targets DSH `0.4.0-rc.1` and tests
  cover both framings, mixed batches, and source observations. Unknown Schedule Messages are left
  alone with a warning; a future DSH version needs a parser update.
- **Mixed-batch rewrite and Message identity** → Preserve id and source; test that the Schedule
  receipt's message id still matches the logged Message and that ordinary reminders survive.
- **Empty suppression stops the driver before its trailing queue check** → Mark the suppressed
  Agent and call `agent.wake()` on its next `idle` status when inbox input remains; test queued
  input and input arriving before idle, plus listener removal on unload.
- **Create-then-register crash window** → `createLeaderTask` persists the mark immediately and
  compensates on a registry failure. A process crash between the two external writes can still leave
  an active unmarked task; the proposal does not claim transactional task creation.
- **Leadership changes during a running step** → The gate runs at pre-step only. A started model
  step continues after lease loss, and queued reminders are judged when their step starts. No
  exactly-once or cross-occurrence overlap guarantee is claimed.
- **No mark replication** → Each PC must provision and mark its own copy. A task created only on
  one PC has no copy on another PC after failover; this is a provisioning responsibility outside
  this change.

## Migration Plan

The change is additive and does not migrate Schedule data or settings. Existing tasks remain
ordinary. Enablement is per PC when `plugin-remote-agents` is active; consumer plugins opt in by
using the service. Rollback removes the new Host module, listener, service, and canary export;
Schedule tasks and their histories remain, and leader-only tasks revert to ordinary behavior.

## Open Questions

None.
