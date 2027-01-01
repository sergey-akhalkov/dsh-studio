# goal-loop Specification

## Purpose

Keeps a root session's goal present and recoverable across direct user messages and automatic rounds while limiting a goal stop to a proven dependency on the user.

## Requirements

### Requirement: Direct-message goal presence

For a root agent's direct human message (`source.kind === "user"`), the plugin SHALL create an active, armed goal when none exists or the current goal is complete, resume an active disarmed goal, and leave an active armed goal unchanged. The current owner pause and a validated user-only stop MUST NOT be reopened by this hook.

#### Scenario: First work message creates a goal

- **WHEN** a root agent with no current goal receives a direct human message
- **THEN** the plugin creates an active, armed goal with an initial objective from the message before the turn settles

#### Scenario: Completed goal is replaced by a new request

- **WHEN** a root agent with a complete goal receives a direct human message
- **THEN** the plugin creates a new active, armed goal for that request

#### Scenario: Disarmed active goal is rearmed

- **WHEN** a root agent with an active disarmed goal receives a direct human message
- **THEN** the plugin resumes the existing goal without changing its objective

#### Scenario: Owner pause is preserved

- **WHEN** a root agent with a paused goal receives a direct human message
- **THEN** the goal remains paused and the message creates no new goal

#### Scenario: Validated stop is not auto-resumed

- **WHEN** a root agent with a validated user-only stop receives another direct human message
- **THEN** the goal remains waiting until an explicit owner resume or an agent action supported by a direct human confirmation that resolves the dependency

### Requirement: Goal creation timing and reentrancy

The plugin SHALL create or resume a goal only after a direct human `user/message` is published and before the corresponding model request is dispatched. The mutation MUST occur outside session publication. Rejected, removed, failed-pre-step, or aborted requests MUST NOT create or arm a goal.

#### Scenario: Accepted message gets a goal before the request

- **WHEN** a root agent's direct human `user/message` is published and the step proceeds to a model request
- **THEN** the plugin creates or arms the goal before the request is dispatched and the request continues

#### Scenario: Downstream rejection creates no goal

- **WHEN** a pre-step listener rejects the step or removes the direct message
- **THEN** no goal is created or armed and no automatic round starts

#### Scenario: Listener error or abort creates no goal

- **WHEN** a pre-step listener throws
- **THEN** no goal is created or armed

#### Scenario: Abort during publication creates no goal

- **WHEN** a listener cancels the turn while the direct human `user/message` is being published
- **THEN** the pending trigger is skipped without mutation, no goal is created or armed, and no model request or automatic round starts

#### Scenario: No reentrant append

- **WHEN** a session event is being published
- **THEN** the plugin performs no Goal Service append inside that publication

### Requirement: Direct-message eligibility and isolation

The hook MUST consider only root-agent `user/message` events whose source is a direct human message. It MUST NOT create or arm a goal from goal rounds, notices, runtime context, skill invocations, subagent or side-session messages, native command lifecycle events, or another session's traffic.

#### Scenario: Service notice is ignored

- **WHEN** a root agent receives a non-human notice or runtime context message
- **THEN** no goal is created or armed by the hook

#### Scenario: Subagent or side session is ignored

- **WHEN** a subagent or side session receives a direct human message
- **THEN** the hook makes no goal mutation

#### Scenario: Native goal control keeps its own semantics

- **WHEN** the owner runs `/goal pause`, `/goal clear`, or `/goal resume`
- **THEN** the command lifecycle is not treated as a direct-message goal creation trigger

#### Scenario: Two sessions stay independent

- **WHEN** two root sessions receive messages concurrently
- **THEN** each session keeps its own goal, activation, objective, and round history with no cross-session mutation

#### Scenario: Attachment-only message

- **WHEN** a direct human message contains attachments and no text
- **THEN** the initial objective refers to the message and its attachments so the agent can refine it in the same turn

### Requirement: Objective reconciliation and completion

The host hook MUST NOT rewrite or append the objective on every message. The current agent SHALL use the existing goal edit authority only when the direct message refines scope, adds constraints, or replaces the task; status questions and acknowledgements MUST preserve the objective. A direct reply that fully satisfies an auto-created goal SHALL complete that goal in the same turn.

#### Scenario: Status question preserves the task

- **WHEN** a root agent with an active goal receives a status question
- **THEN** the objective and phase remain unchanged and the agent answers the question

#### Scenario: Refinement preserves the original mission

- **WHEN** a direct message adds a constraint to an active goal
- **THEN** the agent edits the objective without discarding the original task or its outstanding requirements

#### Scenario: Fully answered request completes

- **WHEN** a direct reply fully satisfies a goal created from that message
- **THEN** the agent marks the goal complete in that turn

### Requirement: Technical re-arm and independent audit

After a recoverable technical stop (`max-tokens`, agent or provider error, technical abort, or restart), the plugin SHALL re-arm an active unfinished goal with bounded exponential backoff. Every eighth completed goal round and every model-proposed block SHALL be reviewed by a fresh read-only validator; unavailable validation MUST NOT authorize a stop.

#### Scenario: Technical stop retries

- **WHEN** an active unfinished goal ends on a recoverable technical stop
- **THEN** the plugin rearms it with increasing delay capped at one hour

#### Scenario: Owner and terminal states are never resumed

- **WHEN** the goal is paused, complete, at an explicit round limit, or stopped with `validated-stop`
- **THEN** technical re-arm does not resume it

#### Scenario: Validator unavailable

- **WHEN** the independent validator is unavailable during a proposed block
- **THEN** the block is not applied and the agent receives a continuation instruction

#### Scenario: Periodic audit finds a loop

- **WHEN** eight completed goal rounds pass without an independent audit
- **THEN** a fresh read-only validator reviews recent actions and a `continue` verdict injects a concrete continuation plan and rearms the native driver

### Requirement: User-only blocker definition

A model-proposed goal stop SHALL be accepted only when no authorized agent-executable path remains and the next step requires the user's direct physical action or knowledge or authority only the user possesses. Review findings, FAIL verdicts, missing tests, red CI, technical failures, agent or task dependencies, rate limits, uncertainty, explicit owner controls, and round limits MUST NOT be treated as blockers.

#### Scenario: Review finding is work

- **WHEN** the agent proposes a block because independent review returned FAIL or requires another test
- **THEN** the validator rejects the block with a concrete continuation action

#### Scenario: Missing integration coverage

- **WHEN** the agent proposes a block because a lifecycle test or plugin-entry check is missing
- **THEN** the validator rejects the block and the goal remains active

#### Scenario: Technical limit is not a blocker

- **WHEN** the goal reaches its round limit or a queue or prompt failure occurs
- **THEN** the state is handled as a policy limit or technical retry, not as a user blocker

#### Scenario: User login is a valid stop

- **WHEN** the next step requires the user to log in or provide a credential or 2FA that the agent does not have and no independent work remains
- **THEN** the goal becomes `validated-stop` with the exact user action

#### Scenario: Independent work remains

- **WHEN** one route needs the user but another authorized safe step remains
- **THEN** the goal stays active and the agent receives the independent next action

### Requirement: Validated-stop resume confirmation

An agent's `update_goal resume` on a goal blocked with `validated-stop` SHALL be allowed only after a fresh read-only validator confirms that the direct human messages of the current turn resolve the required dependency. A non-resolving message or unavailable validator MUST leave the goal waiting; explicit `/goal resume` remains owner control.

#### Scenario: Non-resolving message stays waiting

- **WHEN** the goal is `validated-stop` and the direct human messages of the current turn do not confirm the dependency is resolved
- **THEN** the resume tool call is denied and the goal remains waiting

#### Scenario: Resolving confirmation resumes

- **WHEN** the direct human messages of the current turn confirm the required user action is complete and the validator confirms it
- **THEN** the agent may resume the goal and it becomes active and armed

#### Scenario: Explicit owner resume

- **WHEN** the owner runs `/goal resume` for a validated stop
- **THEN** the goal resumes without the agent resume gate

#### Scenario: Validator unavailable

- **WHEN** the resume validator is unavailable
- **THEN** the agent resume is denied and the goal remains waiting

### Requirement: Blocker presentation

The plugin SHALL present a validated user-only stop as waiting for the user with the exact required action. It SHALL keep the native durable phase `blocked` for DSH compatibility, present a round limit as a policy limit, and present queue or prompt failures as technical retries rather than user blockers.

#### Scenario: Waiting-for-user label

- **WHEN** a goal has `validated-stop`
- **THEN** notices and status describe it as waiting for the user and name the required action

#### Scenario: Round-limit label

- **WHEN** a goal reaches its configured round limit
- **THEN** status and notices call it a round limit, not a user blocker

#### Scenario: Queue failure retry

- **WHEN** a goal round fails to queue or is rejected before its step
- **THEN** the plugin treats it as a technical retry and does not claim a user dependency

### Requirement: Goal-loop composition and off switch

The capability SHALL remain part of `@dsh-studio/plugin-goal-loop` with the stock Goal Service, goal tools, and goal-round driver. Disabling the plugin row MUST restore stock DSH goal behavior without adding a separate driver or plugin.

#### Scenario: Plugin row disabled

- **WHEN** the `dsh-studio-goal-loop` row is disabled
- **THEN** the stock `/goal`, Goal Service, goal tools, and goal-round driver remain available without the hook, validator, re-arm, or notices

#### Scenario: No duplicate execution driver

- **WHEN** the plugin is active
- **THEN** it uses the stock goal-round driver and creates no competing goal-round starter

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

For an eligible scheduled delivery the plugin SHALL create a goal when none exists, leave an active armed goal unchanged, and resume an active disarmed goal only when durable continuation classification is recoverable. It MUST NOT reopen a paused goal, owner-stopped goal, `validated-stop`, `round-limit`, or technical blocked goal. Direct-message and scheduled traffic MUST remain isolated per session.

#### Scenario: Existing active goal is preserved

- **WHEN** an eligible scheduled delivery arrives while the session already has an active armed goal
- **THEN** the goal objective, phase, activation, and round state stay unchanged

#### Scenario: Owner controls stay closed

- **WHEN** the current goal is paused, owner-stopped, waiting at `validated-stop`, or blocked by a policy or technical stop
- **THEN** the scheduled delivery does not pause, resume, clear, complete, or replace it

#### Scenario: Disarmed active goal is resumed

- **WHEN** the current goal is active and disarmed, classified recoverable, and the delivery is eligible
- **THEN** the plugin resumes the existing goal without changing its objective

#### Scenario: Later delivery does not revive an owner-stopped active goal

- **WHEN** owner Stop left the durable goal active and disarmed, durable classification is non-recoverable, and a later eligible scheduled delivery arrives
- **THEN** the hook does not resume the goal, create a replacement, or change its objective or phase

#### Scenario: Sessions stay independent

- **WHEN** two root sessions receive scheduled and direct traffic concurrently
- **THEN** each session creates or preserves only its own goal with no cross-session mutation

### Requirement: Scheduled occurrence non-extension and idempotence

The hook MUST NOT replace, extend, or append to an existing active goal for a new scheduled occurrence. For a target-`new` Schedule reminder whose task id and occurrence instant already exist as a published Schedule `user/message` in the session's durable history, the plugin MUST reject or remove the duplicate before model dispatch so no repeated task work and no second goal occur, including after restart.

#### Scenario: New occurrence does not extend an active goal

- **WHEN** another scheduled occurrence arrives in a session whose goal is active armed
- **THEN** the existing objective and goal state remain unchanged

#### Scenario: Duplicate occurrence has no repeated work

- **WHEN** a target-`new` Schedule reminder repeats the Schedule task id and occurrence instant already present in the session's durable history, including after a Host restart
- **THEN** the duplicate is rejected or removed before model dispatch, no second goal is created, and no repeated task effects occur
- **AND** the existing goal or completion state remains unchanged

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

### Requirement: Durable owner-control classification

The plugin SHALL classify owner Stop (`turn/end` aborted with user reason), owner pause, clear, complete, and round limit as non-recoverable from durable session events. These states MUST NOT be auto-resumed after restart until an explicit user resume or a new goal. The same classification SHALL govern cold recovery, technical re-arm, and the read-only continuation query used by task plugins.

#### Scenario: Owner Stop survives restart

- **WHEN** the owner aborts an automation turn, including the initial admitted turn before any goal-round attempt, and the Host restarts while the durable goal phase still appears active
- **THEN** the durable classification is non-recoverable and cold recovery does not resume the goal until an explicit user resume or a new goal

#### Scenario: Explicit user resume clears owner-stop classification

- **WHEN** the owner explicitly resumes a stopped or paused goal after restart
- **THEN** the durable classification clears the owner-stop state and normal continuation rules apply

### Requirement: Recoverable continuation classification

The plugin SHALL classify technical pauses from a cancelled goal-round attempt, retryable `queue-failed`/`prompt-rejected` blocks, and `validated-stop` waiting for the user as recoverable from durable session events under the existing recovery rules.

#### Scenario: Technical pause recovers after restart

- **WHEN** a goal-round attempt is cancelled by a technical abort and the stock driver pauses the goal, then the Host restarts
- **THEN** the durable classification is recoverable and goal-loop re-arms the goal with backoff

#### Scenario: Retryable block recovers after restart

- **WHEN** the current goal is blocked with `queue-failed` or `prompt-rejected`, then the Host restarts
- **THEN** the durable classification is recoverable and continuation follows the existing retry policy
