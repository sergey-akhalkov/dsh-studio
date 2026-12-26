# session-coordinator Specification

## Purpose
Allow live root Sessions sharing a workspace to settle coordination questions autonomously and give the user a recognizable, readable record in the ordinary chat interface.

## Requirements

### Requirement: Root-only escalation within one Host

The plugin SHALL accept questions from live root Sessions except coordinator managers. Peer discovery and notices MUST stay within one workspace and Host. Peers SHALL be all other roots with agent status `running` at escalation, excluding current and retired managers regardless of pinning. Subagents MUST report questions to their root. The `coordinator` tool SHALL keep its `escalate` and `decide` parameters, return only `text`, and describe peer eligibility and the `no peers` result.

#### Scenario: The tool describes eligible peers

- **WHEN** a root inspects the `coordinator` tool description
- **THEN** it states that only other running roots in the same workspace and Host qualify as peers, explicitly excludes coordinator managers, and says escalation returns `no peers` when none qualify.

#### Scenario: An eligible root escalates

- **WHEN** a live root raises a coordination question, at least one peer is eligible, and the current coordinator is in the topic's workspace and Host at selection and dispatch and accepts the question
- **THEN** the plugin records a topic for the workspace coordinator with exactly the asker and all selected peers as participants, each Session ID appearing once.
- **AND** the plugin sends the question to that coordinator by `inject` if running or `followup` if idle. Only after acceptance may it report `escalated` and send opening notices to eligible peers.
- **AND** the asker receives only the tool result identifying the coordinator and topic, with no opening notice, and continues working while awaiting a separate outcome.

#### Scenario: No peer is available

- **WHEN** a root escalates with no eligible peer, even if other live roots are idle or only subagents, coordinator managers, or roots in another workspace or Host are running
- **THEN** the tool returns exactly `{"text":"no peers"}` and the asker continues alone without asking the user.
- **AND** the plugin neither creates nor resumes a coordinator, opens no topic, records no claim, sends no notice, and wakes nobody.

#### Scenario: Pinning does not determine activity

- **WHEN** a root escalates in a workspace where the only other ordinary roots on that Host are a pinned idle root and an unpinned running root
- **THEN** only the running root joins the asker on the new topic.
- **AND** reversing the pins alone leaves the same peer eligible.

#### Scenario: A subagent attempts escalation

- **WHEN** a subagent calls the escalation tool
- **THEN** the plugin declines the call without creating a topic or manager, and the subagent reports the question to its root.

#### Scenario: A coordinator manager attempts escalation

- **WHEN** a coordinator manager calls the escalation tool
- **THEN** the plugin declines the call without creating a topic or manager.

#### Scenario: A selected peer is still running

- **GIVEN** the coordinator has accepted the question
- **WHEN** a selected peer is still running in the topic's workspace on the same Host at opening-notice dispatch
- **THEN** the plugin injects the opening notice into its current turn without starting a follow-up turn.

#### Scenario: A selected peer becomes idle before delivery

- **WHEN** a selected peer becomes idle before its opening notice can be delivered
- **THEN** the plugin skips that notice without waking the peer, which remains a participant for the outcome.

#### Scenario: A selected peer changes workspace before delivery

- **WHEN** a selected peer is still running but has moved to another workspace by the time the plugin dispatches its opening notice
- **THEN** the plugin skips the opening notice without injecting the question or waking the peer.
- **AND** the topic's participant list remains unchanged, including the peer that moved.

### Requirement: On-demand creation and reuse

The plugin SHALL try to create an ordinary root Session on the first eligible escalation, with at most one current coordinator per workspace generation. It SHALL reuse a live or resumable unarchived current manager within rotation limits only in that workspace. It MUST check the agent's workspace and Host at selection and dispatch. On mismatch it SHALL withhold the question, settle prior topics under Autonomous fallback, retire the moved manager and seek a successor in the original workspace.

#### Scenario: Two roots escalate concurrently

- **WHEN** two running roots in a workspace without a coordinator escalate at the same time and the newly created coordinator remains in that workspace and accepts both questions
- **THEN** both topics belong to the same newly created, pinned root coordinator, titled `Coordinator · <workspace> · #N`.

#### Scenario: An eligible coordinator is resumable

- **WHEN** an eligible escalation reaches a resumable, unarchived current coordinator below the configured quiet pressure and turn thresholds, no rotation condition applies, and its agent is in the topic's workspace on resume and at dispatch and accepts the question
- **THEN** the plugin resumes the same Session ID and routes the topic to it.

#### Scenario: The user archived the coordinator

- **WHEN** an eligible escalation needs a coordinator after the user archived the current one and an eligible successor in that workspace accepts the question
- **THEN** the archived Session stays archived and a successor receives the topic.

#### Scenario: The coordinator is idle between topics

- **WHEN** an idle current coordinator is within its reuse limits and in the topic's workspace at selection and dispatch and accepts the escalation
- **THEN** the coordinator receives the escalation through `followup` and can begin work without user input.

#### Scenario: The coordinator is already running

- **WHEN** a running current coordinator is within its reuse limits and in the topic's workspace at selection and dispatch and accepts the escalation
- **THEN** the coordinator receives the escalation as injected context without a follow-up turn.

#### Scenario: The running coordinator has moved before reuse

- **GIVEN** the current coordinator is running in another workspace and its prior topic has no saved decision and is still before its deadline at settlement
- **WHEN** a root in the original workspace makes an eligible escalation and an eligible successor there accepts the question
- **THEN** the plugin neither reuses the moved coordinator nor exposes the new question to it through `inject`, `followup` or dynamic context.
- **AND** the prior topic closes by fallback with reason `unavailable`, the moved coordinator retires, and the successor receives the new question in the original workspace.
- **AND** the result identifies the successor and the new topic.

#### Scenario: The selected coordinator moves before question delivery

- **GIVEN** the plugin has selected a coordinator in the topic's workspace
- **WHEN** the coordinator moves to another workspace during topic publication and an eligible successor accepts the question in the original workspace
- **THEN** the moved coordinator receives neither `inject` nor `followup` for the question and sees no live board for the original workspace.
- **AND** before retiring that manager, the plugin completes prior topics from saved decisions, closes other prior topics at or past their deadlines as `timeout` and closes the rest as `unavailable`.
- **AND** the successor receives the question for the same topic ID, with the original asker, selected peers and claim unchanged.
- **AND** the result identifies the successor and that topic, which remains open for its decision.

### Requirement: Quiet and immediate rotation

The plugin SHALL apply quiet turnover for the configured quiet pressure, turn, or idle threshold, or on workspace generation turnover, only when a later eligible escalation needs a manager after all open topics have closed. Reaching a quiet threshold without new work SHALL NOT retire the manager or create a successor. While at least one topic is open, the plugin SHALL hand over immediately at the configured hard pressure threshold. The plugin SHALL retire a manager that reaches the consecutive-failure threshold after closing its open topics without creating a successor until the next escalation.

#### Scenario: A quiet threshold is reached

- **WHEN** the manager reaches the quiet pressure, turn, or idle threshold while topics are open and no immediate trigger applies
- **THEN** the plugin marks quiet turnover pending and keeps the manager until all topics close.
- **AND** after the topics close, the next eligible escalation replaces the manager before opening its new topic.

#### Scenario: A workspace generation turns over

- **WHEN** none of the roots coordinated in the current generation is live
- **THEN** generation turnover marks quiet turnover pending while topics are open or makes it eligible on the next escalation.
- **AND** the timer alone does not create a successor or retire a live idle manager.

#### Scenario: An empty workspace reaches a quiet threshold

- **WHEN** the manager has zero open topics and reaches the quiet pressure, turn, idle, or generation-turnover threshold with no new escalation
- **THEN** the manager stays current and the plugin creates no pinned successor or handover.

#### Scenario: A hard threshold is reached with work outstanding

- **WHEN** the manager reaches the hard pressure threshold while a topic is open
- **THEN** the plugin creates and hands over to a successor immediately without waiting for the topic to close.

#### Scenario: Consecutive manager failures reach the configured threshold

- **WHEN** a failed manager turn settles its open topics and reaches the configured consecutive-failure threshold
- **THEN** the plugin retires that manager without creating a successor until the next eligible escalation.

### Requirement: Board-based handover

A successor SHALL be a fresh, pinned root Session titled `Coordinator · <workspace> · #N` with the next coordinator number. While authorized, it SHALL receive the durable board without the predecessor's transcript. Every live board read, including system context, handover, and tool results exposing board or decision data, MUST require the recipient to be the workspace's current manager with a live agent in that workspace on the same Host. The plugin MUST keep retired chats readable without automatically archiving them.

#### Scenario: A successor takes over with an outstanding claim

- **WHEN** the current manager is replaced while a claim or topic is outstanding and the successor is current and live in the workspace on the same Host
- **THEN** the successor can see the recorded holder, topic state, and decision history in its fresh Session.
- **AND** the predecessor's chat remains readable, and its transcript is absent from the successor's handover.

#### Scenario: A manager moves before retirement

- **GIVEN** the manager's agent has left the workspace but the board still lists its Session as current
- **WHEN** the Host assembles that Session's system context or attempts a handover to it
- **THEN** the plugin supplies no live board data from the original workspace, sends no handover and starts no turn.

#### Scenario: A successor receives a new question after a move

- **GIVEN** a coordinator moved to another workspace, was retired and was replaced by a current coordinator in the original workspace on the same Host
- **WHEN** a new question is open there and the Host assembles both Sessions' system contexts
- **THEN** the successor sees the full workspace board within the existing rendering limits, including the new topic and question.
- **AND** the predecessor sees no live board data, including that topic and question, even if its agent returns to the original workspace.
- **AND** its previous transcript remains intact and readable in ordinary chat history, with no new notice or wake-up.

#### Scenario: Rotation replaces a manager in the same workspace

- **WHEN** a retired manager remains live in the workspace and a later question opens under its successor
- **THEN** the former manager's system context excludes the live board, including the later question, even though its agent never moved.

#### Scenario: A board read cannot establish a live recipient

- **WHEN** a scope callback or handover cannot resolve the current manager's live agent in the board's Host or verify its workspace
- **THEN** the plugin withholds the live board and sends no handover or wake-up.

#### Scenario: A moved coordinator asks for a decision result

- **GIVEN** a coordinator has moved to another workspace and a prior topic has a saved decision or timed-out result awaiting completion
- **WHEN** that Session calls the coordinator tool with action `decide` and a topic ID from the original workspace
- **THEN** the plugin returns a refusal containing no topic ID, topic state, holder, outcome, or other decision details, and changes no board state
- **AND** the authorized current coordinator or periodic recovery can still complete the saved close and deliver the outcome under the existing rules
- **AND** the moved Session's transcript remains readable without receiving the saved result.

### Requirement: Autonomous decisions and bounded authority

The coordinator SHALL analyze, prioritize, decide, and publish through the plugin. The plugin SHALL maintain the decision log, claims, and recorded holders, and deliver outcomes to affected roots. Opening a topic SHALL record a claim only for the escalating root; a decided holder MUST already be a claimant or the current holder. A recorded holder SHALL persist until a later decision changes it, and MUST NOT be treated as a lock or as blocking another root from acting. Running participants SHALL receive outcomes by injection only. Only an idle asker may receive an outcome by `followup`. Outcomes for other idle participants MUST remain pending without waking them. Coordinator decisions SHALL be advisory and MUST NOT authorize destructive actions.

#### Scenario: A manager decides a disputed claim

- **WHEN** the coordinator publishes a decision about two roots' claims on a resource
- **THEN** the plugin records the outcome, updates the recorded holder, and injects the outcome into each running participant without starting a follow-up turn.

#### Scenario: An outcome involves a destructive action

- **WHEN** an acting root receives a decision involving a destructive action
- **THEN** the action remains subject to that root's own approval path, regardless of the decision or recorded holder.

#### Scenario: The coordinator names a root without a claim

- **WHEN** the coordinator attempts to name a holder that is neither a claimant nor the current holder
- **THEN** the decision is refused and the topic, claims, and recorded holder remain unchanged.

#### Scenario: A recorded holder outlives the settling turn

- **WHEN** a decision assigns a holder and no later decision changes it
- **THEN** the holder remains recorded through subsequent evaluation and Host restart, and the advisory outcome does not block another root from acting.

#### Scenario: The asker becomes idle

- **WHEN** the asker becomes idle before delivery of its requested outcome
- **THEN** the idle asker receives the outcome through `followup`.

#### Scenario: Another participant becomes idle before settlement

- **WHEN** the coordinator publishes a decision while a participant other than the asker is idle
- **THEN** the decision succeeds and the plugin leaves that participant's outcome durably pending without `deliveredAt` or a follow-up turn.

### Requirement: Autonomous fallback

The plugin SHALL finish saved decisions first. Otherwise it SHALL close a topic once as `timeout` at or past its deadline, or earlier as `unavailable` if its manager is unavailable or `failure` for coordinator failure or rejected question delivery. Fallback SHALL record the reason, preserve the holder and status quo on ties, and direct the asker to continue without the resource. Fallback MUST NOT expand write scope or require user input. Delivery and retries SHALL follow decision rules.

#### Scenario: No coordinator can be created or resumed

- **GIVEN** the new topic is still before its deadline at settlement
- **WHEN** a live root escalates with at least one eligible running peer and the plugin cannot create or resume a coordinator for the topic
- **THEN** the plugin records the question and topic with exactly the asker and all selected peers, each Session ID appearing once, and immediately closes the topic by fallback with reason `unavailable`.
- **AND** the plugin creates no coordinator and sends no opening notices.
- **AND** escalation returns `{ kind: 'unavailable', text, topicId }` without a coordinator ID. The public tool returns only `text`, which reports unavailability and identifies the recorded topic by ID.
- **AND** within the topic's workspace and Host, running participants receive the fallback outcome by injection, an idle asker receives it through `followup`, and an idle non-asker's outcome remains durably pending without waking that participant.

#### Scenario: No successor is eligible after a coordinator moves

- **GIVEN** the new, undispatched topic has no saved decision and is still before its deadline at settlement
- **WHEN** an eligible escalation finds the coordinator outside the topic's workspace at reuse or question dispatch and no eligible successor can be selected in the topic's workspace
- **THEN** the moved coordinator receives no question by notice or dynamic context and is retired after prior topics settle.
- **AND** prior topics with saved decisions finish from those decisions, other prior topics at or past their deadlines close as `timeout` and remaining prior topics close as `unavailable`.
- **AND** the plugin preserves the new question, topic ID, asker, selected peers and claim, closes that new topic once by fallback with reason `unavailable`, and sends no opening notices.
- **AND** the result reports unavailability and the recorded topic ID without a coordinator ID.
- **AND** within the topic's workspace and Host, running participants receive the outcome by injection, an idle asker receives `followup`, and idle peers' outcomes remain pending without waking them.

#### Scenario: A manager moves after a prior deadline but before evaluation

- **GIVEN** one prior open topic has a saved decision awaiting completion, another is overdue without a decision and a third is unanswered and still before its deadline
- **WHEN** the manager moves after the second topic's deadline and a new eligible escalation detects the move before the next periodic evaluation
- **THEN** the plugin completes the first close from the saved decision even if its deadline has passed, records `timeout` for the second and `unavailable` for the third, once each.
- **AND** it excludes the new, undispatched topic from those closes. An accepting successor receives that same topic, or it closes once as `unavailable` if selection fails while the new topic is still before its own deadline.
- **AND** later evaluation preserves each recorded outcome.

#### Scenario: The coordinator rejects the question

- **GIVEN** the current coordinator selected for the question is live in the topic's workspace and Host and the new topic has no saved decision and is before its deadline at settlement
- **WHEN** question delivery is rejected by `followup` for an idle coordinator or `inject` for a running one, with neither method accepting the question
- **THEN** the plugin MUST NOT report `escalated` or send any opening notice. It settles the recorded topic once through fallback with reason `failure`.
- **AND** escalation returns `{ kind: 'unavailable', text, topicId }` without a coordinator ID. The public tool returns only `text` reporting unavailability and the recorded topic ID.
- **AND** within the topic's workspace and Host, running participants receive only the injected fallback outcome, an idle asker receives it through `followup` and idle peers' outcomes remain durably pending without waking them.

#### Scenario: The answer deadline expires

- **WHEN** an open topic reaches or passes its answer deadline without a saved decision, even if the manager has moved
- **THEN** the plugin closes it, records `timeout`, leaves the holder and write scope intact, and notifies the asker to continue without the resource.

#### Scenario: The manager cannot answer

- **WHEN** an unavailable or failing manager cannot answer an assigned topic with no saved decision before its deadline
- **THEN** the plugin immediately closes it with the same fallback, records `unavailable` or `failure` respectively, and delivers the outcome to affected roots subject to the same activity and role restrictions.

#### Scenario: A tied claim has no existing holder

- **WHEN** fallback settles tied claims on a resource with no current holder
- **THEN** the resource stays unassigned and neither claimant gains write scope.

#### Scenario: Fallback settles a topic while participants are idle

- **WHEN** a timeout, unavailability, or failure triggers fallback while the asker and a peer are idle
- **THEN** the plugin notifies the asker through `followup` and leaves the idle peer's outcome durably pending without waking it.
- **AND** running participants receive the fallback outcome by injection.

### Requirement: Durable workspace board

The plugin SHALL persist manager records, topics, messages and decisions, and claims and recorded holders in a storage domain. A Host restart SHALL preserve the board, unanswered-topic deadlines, and pending deliveries. Every outcome delivery attempt SHALL use the participant's recorded role and current agent status, including on existing topics. Each outcome notice MUST retain the ID `coordinator-outcome:<topicId>:<sessionId>` across retries. Each question notice MUST retain the ID `coordinator-question:<topicId>:<managerSessionId>` across retries. Periodic evaluation SHALL send an open, undispatched question to the live authorized manager before its deadline, skip it when that notice ID is already in the manager's Session log or inbox, and retry an unaccepted send until the deadline. A coordinator question accepted with an earlier random notice ID SHALL also be recognized by its coordinator summary naming the topic, so upgrade does not resend it. Decisions in one workspace SHALL receive strictly increasing logical times independent of wall-clock equality or backward movement. Coordination SHALL be local to one Host process.

#### Scenario: The Host restarts during a dispute

- **WHEN** the Host restarts with a current manager, an open topic, prior messages and decisions, and an existing recorded holder
- **THEN** the plugin recovers those records and evaluates the topic against its original opening time, including applying fallback if already due.

#### Scenario: Publication stops before the question reaches the coordinator

- **GIVEN** an escalation saved its topic but a later claim, manager, or question-message write failed before question delivery
- **WHEN** periodic evaluation runs before the deadline with a live authorized manager
- **THEN** it repairs the missing records and sends the question with ID `coordinator-question:<topicId>:<managerSessionId>`
- **AND** repeated evaluation finds that receipt in the inbox or Session log and does not send the question again
- **AND** a rejected follow-up or injection remains eligible for another attempt before the deadline.

#### Scenario: Later decisions share or move backward across wall-clock time

- **WHEN** two decisions are recorded in one workspace without the wall clock advancing, or after the clock moves backward
- **THEN** the later decision receives a strictly greater logical time
- **AND** recovery of an earlier unfinished close cannot replace the holder recorded by the later decision.

#### Scenario: Desktop and a web daemon use the same workspace

- **WHEN** Desktop and a separate web daemon each host Sessions for the same workspace
- **THEN** neither Host counts the other Host's roots as peers or shares its coordinator, notices, or recorded holders with the other.

#### Scenario: A Host recovers a topic created under the previous peer selection rules

- **WHEN** the Host restarts with a persisted topic that includes a root selected while idle under the previous rules
- **THEN** the original asker and participants remain recorded without migration or a change to the board format.
- **AND** a new or recovered outcome for an idle non-asker remains pending without `deliveredAt` and does not wake that root.

#### Scenario: Adoption and periodic retries do not wake an idle peer

- **WHEN** a peer with a pending outcome remains idle through agent adoption and repeated periodic delivery attempts
- **THEN** the plugin sends the peer no notice, starts no turn, and preserves the pending delivery without `deliveredAt`.

#### Scenario: A participant resumes work

- **WHEN** a delivery attempt finds a participant other than the asker running again with an outcome pending
- **THEN** the plugin injects the pending outcome with its stable notice ID and records `deliveredAt` on success.
- **AND** subsequent retries do not duplicate the notice.

#### Scenario: An outcome delivery fails

- **WHEN** an outcome delivery attempt fails without evidence of receipt
- **THEN** the delivery remains pending for retry with the same notice ID.

#### Scenario: Receipt predates the delivery marker

- **WHEN** a retry finds evidence in the Session log or an accessible inbox queue that the recipient already received the outcome but `deliveredAt` is absent
- **THEN** the plugin records completion without sending the notice again or waking the recipient.

### Requirement: User observation without a user-question dependency

The coordinator SHALL be observable through the stock left sidebar and chat. It SHALL accept user-authored messages as external constraints. It MUST NOT initiate a conversation with the user, ask the user a question, or wait for a user reply. Its agent MUST be denied `ask_user_question`. Opening and outcome notices SHALL retain their distinct coordination message source.

#### Scenario: The user supplies a constraint

- **WHEN** the user opens the coordinator's sidebar row and types a constraint into its chat
- **THEN** the coordinator takes that constraint into account and continues coordination without requesting a reply.

#### Scenario: The user supplies no input

- **WHEN** a coordination question arrives without user input
- **THEN** the coordinator proceeds autonomously, and any attempt by its agent to call `ask_user_question` is denied.

#### Scenario: A coordination notice arrives without user input

- **WHEN** a Session receives an opening or outcome notice by injection or a permitted `followup`
- **THEN** the message source identifies it as a coordination notice with kind `coordinator`, form `notice`, and a summary, without requiring a user reply, new configuration, or additional UI controls.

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
- **THEN** 60% pressure, 40 turns, or 120 minutes idle makes quiet turnover eligible at the next escalation, 85% pressure with open topics hands over immediately, two consecutive failures retire the manager for the next escalation, and an unanswered topic falls back at 30 minutes.

#### Scenario: A profile overrides a threshold

- **WHEN** a profile supplies a complete coordinator configuration with a different answer deadline
- **THEN** the plugin applies the configured deadline when evaluating unanswered topics.

### Requirement: Notice receipt includes queued agent input

The plugin SHALL treat an outcome notice as already accepted when its stable notice ID is present in the Session log or in an accessible recipient inbox queue (`inbox.nextStep` or `inbox.nextTurn`). It MUST record delivery completion without sending the notice again. This check MUST cover interrupted marker writes before queued input moves into Session history, including periodic evaluation and adoption.

#### Scenario: Marker write fails after a running participant is queued

- **GIVEN** an outcome notice has been injected into a running participant's `inbox.nextStep` or `inbox.nextTurn` with its stable notice ID, and the delivery marker was not persisted
- **WHEN** periodic evaluation or agent adoption retries delivery before the queue drains
- **THEN** the plugin finds the notice in the queue, records `deliveredAt`, and does not call `inject` or `followup` again
- **AND** the queue contains exactly one entry for that notice and the Session transcript remains unchanged until the agent consumes it.

#### Scenario: Queue drains between retries

- **GIVEN** the queued notice ID was present when the marker write failed
- **WHEN** a later retry checks receipt after the message moved into Session history
- **THEN** the Session-log check finds the same stable ID, completes the marker, and does not resend or wake the participant.
