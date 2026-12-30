# Spec Delta

## ADDED Requirements

### Requirement: Scheduled target-new goal trigger

For a root agent's published `user/message` with source `schedule`, the plugin SHALL create or arm a goal only when it resolves one single Schedule reminder to an existing task whose target kind is `new` and whose prompt lacks `<!-- dsh-studio:goal-deferred -->`.

#### Scenario: Fresh target-new task creates a goal

- **WHEN** a root agent with no current goal receives a published single reminder for a Schedule task whose target kind is `new` and whose prompt is not goal-deferred
- **THEN** the plugin creates one active, armed goal before the model request is consumed
- **AND** the objective is bounded and covers the complete scheduled task, including instructions returned later by task tools and the task completion contract

#### Scenario: Reminder or reusable-session task gets no hook goal

- **WHEN** the Schedule task target kind is `session` or `new_once`
- **THEN** the hook creates and arms no goal

#### Scenario: Batch delivery gets no hook goal

- **WHEN** the message text contains the Schedule batch framing or does not identify exactly one Schedule task
- **THEN** the hook creates and arms no goal

#### Scenario: Unknown Schedule task is ignored

- **WHEN** the Schedule service is unavailable, the task id is missing or malformed, or the task view returns a miss or error
- **THEN** the hook logs no mutation and creates and arms no goal

#### Scenario: Deferred bootstrap creates no hook goal

- **WHEN** the reminder prompt contains `<!-- dsh-studio:goal-deferred -->`
- **THEN** the hook creates and arms no goal for that delivery
- **AND** the owning task plugin remains responsible for creating the goal after admission

### Requirement: Scheduled goal timing and reentrancy

The plugin SHALL mutate a scheduled goal only after the `user/message` is published and before the model request stream is consumed, outside session publication. Rejected, removed, failed-pre-step, or aborted requests MUST NOT create or arm a goal and MUST clear the pending schedule trigger.

#### Scenario: Accepted message gets a goal before the request

- **WHEN** an eligible Schedule reminder is published and the step proceeds to a model request
- **THEN** the plugin creates or arms the goal before the adapter stream is consumed and the request continues

#### Scenario: Downstream rejection creates no goal

- **WHEN** a pre-step listener rejects the step or removes the scheduled message
- **THEN** no goal is created or armed and no automatic round starts

#### Scenario: Listener error or abort creates no goal

- **WHEN** a pre-step listener throws or the request signal aborts before the adapter stream is consumed
- **THEN** no goal is created or armed and the pending schedule trigger is cleared

### Requirement: Scheduled goal state policy

For an eligible scheduled delivery the plugin SHALL create a goal when none exists, resume an active disarmed goal, leave an active armed goal unchanged, and never reopen a paused goal, `validated-stop`, `round-limit`, or technical blocked goal. Direct-message and scheduled traffic MUST remain isolated per session.

#### Scenario: Existing active goal is preserved

- **WHEN** an eligible scheduled delivery arrives while the session already has an active armed goal
- **THEN** the goal objective, phase, activation, and round state stay unchanged

#### Scenario: Owner controls stay closed

- **WHEN** the current goal is paused, waiting at `validated-stop`, or blocked by a policy or technical stop
- **THEN** the scheduled delivery does not pause, resume, clear, complete, or replace it

#### Scenario: Disarmed active goal is resumed

- **WHEN** the current goal is active and disarmed and the delivery is eligible
- **THEN** the plugin resumes the existing goal without changing its objective

#### Scenario: Sessions stay independent

- **WHEN** two root sessions receive scheduled and direct traffic concurrently
- **THEN** each session creates or preserves only its own goal with no cross-session mutation

### Requirement: Scheduled occurrence non-extension and idempotence

The hook MUST NOT replace, extend, or append to an existing active goal for a new scheduled occurrence. A repeated delivery of the same Schedule task id and occurrence instant in the same session MUST NOT create a second goal or repeat work.

#### Scenario: New occurrence does not extend an active goal

- **WHEN** another scheduled occurrence arrives in a session whose goal is active armed
- **THEN** the existing objective and goal state remain unchanged

#### Scenario: Duplicate occurrence is idempotent

- **WHEN** the same Schedule task id and occurrence instant is delivered again in the same session
- **THEN** no second goal is created and the existing goal or completion state is unchanged

### Requirement: Scheduled trigger evidence isolation

The plugin SHALL keep schedule triggers separate from the direct-human evidence used by the `validated-stop` resume gate. A `source.kind === "schedule"` message MUST NOT count as a direct human message, resolve a user-only stop, or populate the direct-message evidence buffer.

#### Scenario: Schedule message cannot confirm a user-only action

- **WHEN** a goal is blocked with `validated-stop` and a schedule reminder arrives
- **THEN** the reminder does not authorize resume and is absent from direct-human resume evidence

#### Scenario: Direct human evidence stays authoritative

- **WHEN** a direct human message and a schedule reminder occur in the same turn
- **THEN** only the direct human message is available to the validated-stop resume gate

### Requirement: Standard scheduled goal completion authority

The plugin MUST NOT complete, clear, or block a scheduled goal on its own, MUST NOT treat the initial schedule turn as a goal round, and MUST NOT bypass stock `dsh-tool-goal` authority checks. Scheduled goals SHALL continue through the stock goal-round driver, existing re-arm and audit paths, and the plugin-row off switch.

#### Scenario: First schedule turn cannot complete the goal through the hook

- **WHEN** the model attempts `update_goal complete` during the initial schedule turn
- **THEN** the plugin adds no completion authority and the stock tool result remains authoritative
- **AND** the active goal remains for the standard next goal round

#### Scenario: Next standard goal round completes the recorded task

- **WHEN** the task outcome is recorded and the goal-round driver starts the next round for an active armed scheduled goal
- **THEN** the model may complete the goal through the stock goal tool and no extra driver starts

#### Scenario: Technical stop and restart recover a scheduled goal

- **WHEN** an active scheduled goal ends on a technical stop or the Host restarts
- **THEN** goal-loop re-arms or restores it through its existing recovery path and the stock driver starts the next round

#### Scenario: Plugin row disabled

- **WHEN** the `dsh-studio-goal-loop` row is disabled
- **THEN** no schedule hook, re-arm, audit, or validator contribution is active and stock DSH goal behavior remains
