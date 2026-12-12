# Design

## Context

In `HEAD`, `goalCompletionRefusal` in `packages/plugin-workflows/src/host/engine-gates.ts:1384` lists `openspec/changes`, reads each candidate's `tasks.md`, and calls `taskReviewCoverage` for plans with checked tasks. It collects approval gaps across changes and returns immediately on an unreadable plan. Neither decision uses the identity of the calling session.

The `tools/pre-execute` listener in `packages/plugin-workflows/src/host/index.ts:9086` already has `exec.agent.session.id`, the session workspace, and the current turn. The working tree inspected for this design already contains a lazy involvement parameter, its host binding, and guard-level regression cases. The existing host-wiring test sets up its checked task through a direct fixture write, which does not establish session involvement. These are source observations. The before-and-after test runs are tracked in `tasks.md`.

## Goals / Non-Goals

**Goals:**

- Enforce the session boundary in [the workflows delta](specs/workflows/spec.md) using the existing attribution contract.
- Preserve the approval evidence and actionable refusals described in [the proposal](proposal.md).

**Non-Goals:**

- Redefining involvement, introducing goal-to-change metadata, or changing the `update_goal` arguments.
- Changing archive approval, task-lane close, portable record validation, or review scheduling.

## Decisions

### Resolve involvement in the host

Pass `involved: () => involvedChangesOf(workspace, sessionId, turns.get(sessionId))` at the existing guard call. Take `sessionId` from `String(exec.agent.session.id)`. The tool's `goal_id` and `revision` identify a goal and its version.

`involvedChangesOf` combines tracked involvement, the persisted session record, and writes attributed in the current turn. It filters the result to active changes. The accepted `Session change involvement` contract covers successful creation and writes, including supported shell writes, as well as explicit note or review calls. Reading a change or seeing it in a workspace diff does not establish involvement.

Directory enumeration alone cannot distinguish sessions. Reading only `readInvolvement` would omit live attribution available to the host. Reusing the resolver also lets an archived change drop out of scope even if its name remains in a persisted record.

### Resolve the set only after the guard applies

Give `GoalGuardInput` a callback returning `Promise<ReadonlySet<string> | undefined>`. Call it once, after checking the tool name, the arguments' `action`, and the installed `task-review` definition. An empty set yields no refusal. `undefined` means the resolver could not read the persisted involvement record or the active-change set, so the guard refuses with a retryable message instead of reading the failure as confirmed non-involvement. The resolver returns the known changes together with that completeness flag: the turn-close gates keep the known changes so a failed read never skips an already known change, and only the goal guard requires the complete result.

Eagerly awaiting the set at the call site would read involvement on unrelated tool calls. Moving the applicability checks into the listener as well would give the host and guard two copies of the same rule.

When the active-change directory cannot be enumerated, the resolver keeps a persisted name only while that change's own directory still exists. That preserves the turn-close gates' existing scope for an archived name in a stale record, while the snapshot stays incomplete so the goal guard still refuses.

### Limit plan reads and refusals to the resolved set

Iterate valid active change names from the callback. Read `tasks.md` only for those names. Keep the existing checked-line detection and `taskReviewCoverage` call so malformed checked tasks, missing portable approvals, and their remedies retain the existing treatment.

Skipping an unreadable involved plan would allow completion without establishing whether its checked tasks are approved. Checking every plan for readability would reintroduce the cross-session refusal. The deciding fact in both cases is whether the unreadable plan belongs to the resolved set.

## Risks / Trade-offs

- [A test fixture can create a change without attributing it to a session] -> Exercise the host listener before and after a successful session-attributed write to the same change.
- [A refusal in a workspace with two unapproved changes can hide a scope regression] -> Assert which change the refusal names, then approve only the involved task and repeat the same call while the unrelated task still lacks a PASS.
