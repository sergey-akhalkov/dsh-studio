# automation-placement Specification

## Purpose

Lets plugins mark local Automation tasks as leader-only in a Remote agents cluster and keeps their Schedule reminders from reaching a model on any PC that does not hold the active quorum-backed leader lease.

## Requirements

### Requirement: Shared automation placement service

`plugin-remote-agents` SHALL publish the Host Cordis service `automationPlacement` while its row is active. The service SHALL create or mark local Schedule tasks as leader-only, clear a mark, and list marks in durable local state across Host restarts. A mark SHALL apply only to its local task id and PC; task definitions and marks MUST NOT be replicated.

#### Scenario: Consumer creates a leader-only task

- **WHEN** a plugin calls `createLeaderTask` with a valid Schedule request
- **THEN** the task is created through Schedule with a new-Session target and registered as leader-only before the call resolves

#### Scenario: Start-from-existing creation uses a new Session

- **WHEN** `createLeaderTask` receives a request without a target
- **THEN** it creates the task with a `new_once` target and registers that task as leader-only

#### Scenario: Mark and clear an existing task

- **WHEN** a plugin marks an existing local task and later clears it
- **THEN** the registry reports it as leader-only and then ordinary without changing the task's timing, prompt, target, or status

#### Scenario: Restart preserves marks

- **WHEN** the Host restarts after a task was marked leader-only
- **THEN** the service still reports that task as leader-only and the reminder gate uses that mark

#### Scenario: Existing-session target is refused

- **WHEN** `createLeaderTask` receives a `session` target
- **THEN** the call rejects with a named error and creates and registers no task

#### Scenario: Missing Schedule task is refused

- **WHEN** a caller marks a task id that Schedule does not contain
- **THEN** the call rejects with a named error and the registry is unchanged

### Requirement: Leader-only reminder gate

While its row is active, the plugin SHALL inspect claimed Messages at the `agent/pre-step` waterfall. For Schedule-sourced reminders of tasks marked leader-only, only a Host with the active quorum-backed leader lease MAY pass them to the model. Every other local state MUST remove those reminders before the step enters. Ordinary tasks, non-Schedule Messages, and unrelated pre-step behavior MUST remain intact.

#### Scenario: Leader passes the reminder

- **WHEN** the active quorum-backed leader receives a leader-only reminder
- **THEN** the original Message reaches the model and the Schedule receipt and next occurrence stay unchanged

#### Scenario: Non-leader suppresses the reminder

- **WHEN** a follower receives a leader-only reminder
- **THEN** the reminder is removed before the step enters and the Session records no `user/message`, `step/start`, or model request for it

#### Scenario: Missing leadership suppresses the reminder

- **WHEN** the cluster is unconfigured, stopped, without quorum, or without an active lease, or the leadership lookup fails
- **THEN** the leader-only reminder is suppressed on that PC

#### Scenario: Ordinary task is unaffected

- **WHEN** an ordinary task reminder or a non-Schedule user Message is claimed on a follower
- **THEN** it reaches the model unchanged

#### Scenario: Mixed batch keeps ordinary tasks

- **WHEN** a batch containing both leader-only and ordinary reminders is claimed on a follower
- **THEN** the ordinary reminders remain in the Message and the leader-only entries are removed without changing the Message id or source

#### Scenario: Manual and source triggers follow the same gate

- **WHEN** `Run now` or `submit()` delivers a leader-only reminder
- **THEN** it is suppressed on a non-leader and passes on the active leader

#### Scenario: Fully suppressed step does not start

- **WHEN** filtering removes every claimed Message from a proposed step
- **THEN** the pre-step enters with no messages, the loop records no `step/start` or `user/message`, and the model is not called

#### Scenario: Queued ordinary message continues after suppression

- **WHEN** a follower suppresses a leader-only reminder while an ordinary next-turn Message is queued behind it
- **THEN** the plugin wakes the Agent after the suppressed turn becomes idle and the ordinary Message reaches the model without new external input

#### Scenario: Ordinary message arrives before idle

- **WHEN** an ordinary Message is appended after a leader-only reminder was suppressed but before the Agent becomes idle
- **THEN** the plugin wakes the Agent once idle and the appended Message reaches the model

#### Scenario: Other pre-step listeners keep their work

- **WHEN** a later pre-step listener adds context or transforms other Messages and at least one Message remains
- **THEN** its output is preserved while leader-only reminders stay removed

#### Scenario: Full-lifecycle multi-session load

- **WHEN** two Sessions, one busy turn, queued next-turn input, one-shot, recurring, mixed-batch, and `submit()` reminders run through leader, follower, lease loss, lease regain, and plugin reload
- **THEN** only leader-only reminders are suppressed on non-leaders, queued ordinary input continues without new external input, ordinary Messages and later pre-step listeners survive, suppressed steps make no model request, and Schedule receipts and next occurrences are unchanged

### Requirement: Reminder recognition and rewriting

The gate SHALL recognize Schedule reminders by a `schedule` Message source and the pinned DSH `0.4.0-rc.1` framing: `schedule_id_json` for one-shot reminders and `reminders_json` for batches. A mixed batch SHALL be rewritten with only the eligible reminders while preserving the Message id and source. An unrecognized Schedule-format Message MUST remain unchanged and log a warning.

#### Scenario: One-shot and batch ids are recognized

- **WHEN** a Schedule Message uses either pinned framing
- **THEN** the gate reads the task ids and matches them against registered leader-only marks

#### Scenario: Rewritten batch stays a valid reminder

- **WHEN** a mixed batch is filtered on a non-leader
- **THEN** the Message keeps its id and source and contains valid batch framing with only the ordinary reminders

#### Scenario: Unrecognized Schedule format is left alone

- **WHEN** a Schedule-sourced Message cannot be parsed with the pinned framing
- **THEN** the Message remains available for normal handling and the plugin logs a warning

#### Scenario: Source observation keeps its payload

- **WHEN** an allowed reminder also contains source-observation input
- **THEN** the reminder and its source input reach the model unchanged

### Requirement: Placement failure boundaries

The gate SHALL be best-effort while `plugin-remote-agents` is loaded. Disabling or unloading it SHALL remove the service and the pre-step filter, leaving pending reminders to proceed as ordinary Schedule deliveries. Service and registration failures SHALL be named and MUST leave no active unmarked task created by `createLeaderTask` behind when compensation succeeds.

#### Scenario: Plugin is disabled or unloaded

- **WHEN** the Remote agents row is disabled or unloaded while a leader-only reminder is pending
- **THEN** the service and filter are removed and the reminder proceeds as an ordinary Schedule delivery

#### Scenario: Unload removes a deferred wake

- **WHEN** the plugin is unloaded after suppressing a reminder but before the Agent becomes idle
- **THEN** the status listener and deferred wake are removed and no plugin callback wakes the Agent afterward

#### Scenario: Registration fails after creation

- **WHEN** `createLeaderTask` creates a Schedule task and persisting its leader-only mark fails
- **THEN** the helper removes that newly created task and reports the registration failure

#### Scenario: Schedule is unavailable

- **WHEN** `createLeaderTask` is called while the Schedule service is unavailable
- **THEN** the call rejects with a named error and creates and registers no task

#### Scenario: No exactly-once promise

- **WHEN** leadership changes while a leader is already inside its model step
- **THEN** the started step is not cancelled, and the feature claims no duplicate-free execution across leader changes
