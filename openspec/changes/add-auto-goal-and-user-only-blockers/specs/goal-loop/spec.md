# Spec Delta

## Purpose

Keeps a root session's goal present and recoverable across direct user messages and automatic rounds while limiting a goal stop to a proven dependency on the user.

## ADDED Requirements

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
