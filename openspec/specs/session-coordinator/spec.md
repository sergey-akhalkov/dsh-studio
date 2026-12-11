# session-coordinator Specification

## Purpose
Allow live root Sessions sharing a workspace to settle coordination questions autonomously and give the user a recognizable, readable record in the ordinary chat interface.

## Requirements

### Requirement: Root-only escalation within one Host

The plugin SHALL accept coordination questions from live root Sessions and SHALL restrict peer discovery and notice delivery to roots in the same workspace and Host. Subagents MUST report coordination questions to their own root.

#### Scenario: An eligible root escalates

- **WHEN** a live root raises a coordination question and another live root shares its workspace and Host
- **THEN** the plugin records a topic for the workspace coordinator and delivers the relevant notices to the participating roots with a distinct coordination message source.

#### Scenario: No peer is available

- **WHEN** the asker is the only live participating root in its workspace, even if subagents or Sessions in another workspace or Host are active
- **THEN** the tool returns `no peers`, creates no coordinator or topic, and the asker continues alone without asking the user.

#### Scenario: A subagent attempts escalation

- **WHEN** a subagent calls the escalation tool
- **THEN** the plugin declines the call without creating a topic or manager, and the subagent reports the question to its root.

### Requirement: On-demand creation and reuse

The plugin SHALL create an ordinary root Session on the first eligible escalation and maintain at most one current coordinator per workspace generation. It SHALL reuse a live or resumable current manager below the configured quiet pressure and turn thresholds when no rotation condition applies. A user-archived manager MUST be excluded from reuse.

#### Scenario: Two roots escalate concurrently

- **WHEN** two roots in a workspace without a coordinator escalate at the same time
- **THEN** both topics belong to the same newly created, pinned root coordinator, titled `Coordinator · <workspace> · #N`.

#### Scenario: An eligible coordinator is resumable

- **WHEN** a later escalation reaches a workspace whose unarchived current coordinator is resumable and within its reuse limits
- **THEN** the plugin resumes the same Session ID and routes the topic to it.

#### Scenario: The user archived the coordinator

- **WHEN** an eligible escalation needs a coordinator after the user archived the current one
- **THEN** the archived Session stays archived and a successor receives the topic.

### Requirement: Quiet and immediate rotation

The plugin SHALL rotate at a quiet point for the configured quiet pressure, turn, or idle threshold, or on workspace generation turnover. A quiet point requires zero open topics. It SHALL rotate immediately at the configured hard pressure or consecutive-failure threshold.

#### Scenario: A quiet threshold is reached

- **WHEN** the manager reaches the quiet pressure, turn, or idle threshold while topics are open and no immediate trigger applies
- **THEN** the plugin defers rotation until all topics close.
- **AND** if the board already has zero open topics when the threshold is reached, the quiet-point condition is satisfied immediately.

#### Scenario: A workspace generation turns over

- **WHEN** none of the roots coordinated in the current generation is live
- **THEN** generation turnover triggers quiet-point rotation even if the manager is still live and below its pressure and turn thresholds.

#### Scenario: A hard threshold is reached with work outstanding

- **WHEN** the manager reaches the hard pressure threshold or the configured number of consecutive manager failures while a topic is open
- **THEN** the plugin retires that manager immediately without waiting for the topic to close.

### Requirement: Board-based handover

A successor SHALL be a fresh, pinned root Session titled `Coordinator · <workspace> · #N` with the next coordinator number. It SHALL receive the durable board without copying the previous manager's transcript. The plugin MUST leave retired managers readable without automatically archiving them.

#### Scenario: A successor takes over with an outstanding claim

- **WHEN** the current manager is replaced while a claim or topic is outstanding
- **THEN** the successor can see the recorded holder, topic state, and decision history in its fresh Session.
- **AND** the predecessor's chat remains readable, and its transcript is absent from the successor's handover.

### Requirement: Autonomous decisions and bounded authority

The coordinator SHALL analyze, prioritize, decide, and publish through the plugin. The plugin SHALL maintain the decision log and claims and leases, and deliver outcomes to affected roots. Coordinator decisions SHALL be advisory outside the lease table and MUST NOT authorize destructive actions.

#### Scenario: A manager decides a disputed claim

- **WHEN** the coordinator publishes a decision about two roots' claims on a resource
- **THEN** the plugin records the outcome, reflects the decided holder in the lease table, and delivers the outcome to the affected roots.

#### Scenario: An outcome involves a destructive action

- **WHEN** an acting root receives a decision involving a destructive action
- **THEN** the action remains subject to that root's own approval path, regardless of the decision or lease holder.

### Requirement: Autonomous fallback

The plugin SHALL close an unanswered topic at its configured deadline or when its coordinator is unavailable or failing. It SHALL record the reason, preserve the current holder and the status quo on ties, and direct the asker to continue without the resource. Fallback MUST NOT expand write scope or require user input.

#### Scenario: The answer deadline expires

- **WHEN** a topic reaches the answer deadline without a manager decision
- **THEN** the plugin closes it, records the timeout reason, leaves the holder and write scope intact, and notifies the asker to continue without the resource.

#### Scenario: The manager cannot answer

- **WHEN** an unavailable or failing manager cannot answer a topic before its deadline
- **THEN** the plugin immediately closes it with the same fallback, records the unavailability or failure reason, and notifies the affected roots.

#### Scenario: A tied claim has no existing holder

- **WHEN** fallback settles tied claims on a resource with no current holder
- **THEN** the resource stays unassigned and neither claimant gains write scope.

### Requirement: Durable workspace board

The plugin SHALL persist manager records, topics, messages and decisions, and claims and leases in a storage domain. A Host restart SHALL preserve the board and unanswered-topic deadlines. Coordination SHALL be local to one Host process.

#### Scenario: The Host restarts during a dispute

- **WHEN** the Host restarts with a current manager, an open topic, prior messages and decisions, and an existing lease
- **THEN** the plugin recovers those records and evaluates the topic against its original opening time, including applying fallback if already due.

#### Scenario: Desktop and a web daemon use the same workspace

- **WHEN** Desktop and a separate web daemon each host Sessions for the same workspace
- **THEN** neither Host counts the other Host's roots as peers or shares its coordinator, notices, or lease table with the other.

### Requirement: User observation without a user-question dependency

The coordinator SHALL be observable through the stock left sidebar and chat. It SHALL accept user-authored messages as external constraints. It MUST NOT initiate a conversation with the user, ask the user a question, or wait for a user reply. Its agent MUST be denied `ask_user_question`.

#### Scenario: The user supplies a constraint

- **WHEN** the user opens the coordinator's sidebar row and types a constraint into its chat
- **THEN** the coordinator takes that constraint into account and continues coordination without requesting a reply.

#### Scenario: The user supplies no input

- **WHEN** a coordination question arrives without user input
- **THEN** the coordinator proceeds autonomously, and any attempt by its agent to call `ask_user_question` is denied.

### Requirement: Accessible sidebar mark

An idle coordinator row SHALL show one 14 px users-outline icon in the existing 16 px leading cell, in `--dsw-alias-label-tertiary`, without a background or badge. Its accessible name and tooltip SHALL both be `Coordinator session`. The title SHALL have no emoji prefix. The stock running spinner SHALL take precedence while the coordinator works.

#### Scenario: The user identifies an idle coordinator

- **WHEN** the user views the idle coordinator row, hovers over its mark, or inspects it with assistive technology
- **THEN** the row shows the users icon beside `Coordinator · <workspace> · #N`, and both the tooltip and accessible name read `Coordinator session`.

#### Scenario: The coordinator starts and finishes work

- **WHEN** an idle coordinator begins working
- **THEN** the stock spinner replaces the users icon in the same cell.
- **AND** the users icon returns when the coordinator becomes idle.

#### Scenario: An ordinary Session has a similar title

- **WHEN** an ordinary root has a title beginning with `Coordinator`
- **THEN** the plugin contributes no coordinator mark to that row and the stock state dot remains available.

### Requirement: Configurable lifecycle and fallback defaults

The plugin SHALL expose defaults of 60% pressure for quiet rotation, 85% pressure for immediate rotation, 40 turns, 120 minutes idle, two consecutive manager failures, and 30 minutes unanswered. The setup SHALL ship these values in the coordinator row. Each threshold SHALL take effect when its configured value is reached.

#### Scenario: The setup uses its shipped configuration

- **WHEN** the coordinator row uses the owner defaults
- **THEN** 60% pressure, 40 turns, or 120 minutes idle triggers quiet-point rotation, 85% pressure or two consecutive failures triggers immediate rotation, and an unanswered topic falls back at 30 minutes.

#### Scenario: A profile overrides a threshold

- **WHEN** a profile supplies a complete coordinator configuration with a different answer deadline
- **THEN** the plugin applies the configured deadline when evaluating unanswered topics.
