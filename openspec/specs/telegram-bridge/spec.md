# telegram-bridge Specification

## Purpose
Delivers DSH session notifications and remote control through one private Telegram forum group
with a topic per session.

## Requirements

### Requirement: Owner, group binding, and audience

The bridge SHALL serve only the configured owner in the configured group of the configured instance.
The persisted binding SHALL carry the instance id, the bot id, the owner id, and the group id, and the
bridge MUST compare it with the configuration before polling, replaying, or sending; a mismatch in
the instance id, owner id, or chat id SHALL suspend delivery until the owner sends `/start` in the
configured group. The binding SHALL be persisted before any session content, and the owner's `/start`
in the configured group and instance SHALL be the only accepted pre-binding update and the only
rebind. A different chat or instance MUST NOT rebind. Without an instance id, token, owner id, or chat
id the bridge SHALL be inert and make no Telegram request.

#### Scenario: First start binds the group

- **WHEN** the owner sends `/start` in the configured group before any binding exists
- **THEN** the group and instance are persisted and the bridge starts routing

#### Scenario: Ineligible chat cannot bind

- **WHEN** the owner sends `/start` in another chat
- **THEN** the binding is refused and nothing is served

#### Scenario: Changed chat id suspends delivery

- **WHEN** the configured chat id differs from the persisted binding
- **THEN** neither group receives session content until the owner rebinds in the configured group

#### Scenario: Rebind attempt is refused

- **WHEN** an authorized `/start` arrives in another group after the binding exists
- **THEN** the existing binding is kept

#### Scenario: Instance mismatch suspends delivery

- **WHEN** the persisted binding names an instance other than the configured one
- **THEN** delivery is suspended and neither group receives session content until `/start` in the
  configured group binds the configured instance

#### Scenario: Another instance's start is refused

- **WHEN** a staged `/start` carries another instance id
- **THEN** the existing binding is kept and delivery stays suspended

#### Scenario: Unconfigured bridge is inert

- **WHEN** the plugin starts without an instance id, token, owner id, or chat id
- **THEN** no polling starts and one informational line is logged

### Requirement: Owner-only audience

The served group SHALL contain only the owner and the bot. Before delivery is enabled after
startup, a rebind, or a suspension lift, the bridge SHALL verify the member count is two, that the
configured owner is a member, and that the bot is an administrator; any failed check keeps delivery
suspended. The verification SHALL expire when membership monitoring is interrupted beyond Telegram's
update-retention window, and delivery SHALL stay gated until fresh checks pass.

#### Scenario: Removal resumes delivery

- **WHEN** the extra member leaves and the count returns to two
- **THEN** delivery resumes after the audience checks pass

#### Scenario: Restart with a missed join stays suspended

- **WHEN** a join happened while the host was offline and the checks fail at startup
- **THEN** delivery stays suspended

#### Scenario: A missed join during an outage is caught

- **WHEN** polling was interrupted past the retention window without a restart
- **THEN** the outbox stays gated until fresh checks pass

### Requirement: Membership monitoring

The bridge SHALL subscribe to membership changes and to `my_chat_member`, and an additional member
MUST suspend delivery with a notice until removed. Losing administrator status MUST suspend the
outbox, because Telegram stops delivering membership updates after a demotion, and resuming SHALL
require fresh audience checks.

#### Scenario: A second member suspends delivery

- **WHEN** a human member other than the owner joins the bound group
- **THEN** delivery stops and the group is told to remove the member

#### Scenario: Demotion suspends delivery

- **WHEN** the bot loses administrator status while polling and posting still succeed
- **THEN** the outbox is suspended and stays so until fresh audience checks pass

### Requirement: Binding scope

Routing records, pending questions, queued sends, and journal entries SHALL be scoped to the
binding's instance id, group id, and owner id. An authorized rebind SHALL retire the old binding's
records and settle its journal entries from their durable receipts — admitted-and-flushed as
delivered, never-admitted as skipped — before the new outbox starts. A command that admits a prompt
SHALL be reconciled as a prompt: a `/new` idea whose returned session id and request identity are
recorded SHALL be reported delivered when its durable admission is confirmed and MUST NOT be
re-admitted. A binding mismatch SHALL enter a binding-only polling state that accepts only `/start`
in the configured group and instance and passes old-group updates without replay. Two groups or two
instances MUST NOT share a routing record.

#### Scenario: Rebind retires the old routes

- **WHEN** the owner binds a new group or instance after a configuration change
- **THEN** the old binding's topics, pending questions, and journal are settled before delivery
  resumes

#### Scenario: Thread ids do not cross groups

- **WHEN** the new group has a topic with the same numeric thread id as the old group
- **THEN** no old routing record sends to it

#### Scenario: Start behind a full old page still rebinds

- **WHEN** the stored offset sits behind a full page of old-group updates and `/start` arrives in the
  new group
- **THEN** the binding-only poll reaches it and the rebind completes

#### Scenario: Rebind reports a delivered prompt as delivered

- **WHEN** an old-binding entry was admitted and flushed before the crash
- **THEN** the rebind reports it as delivered, not skipped

#### Scenario: An instance change retires the old routes

- **WHEN** the configured instance id changes and the owner rebinds with `/start`
- **THEN** the old instance's records are settled and no old routing record survives into the new
  binding

#### Scenario: A `/new` idea counts in the rebind report

- **WHEN** the idea was admitted and flushed before a group or instance change but `/new` had not
  settled
- **THEN** the rebind reports one delivered outcome and does not admit the idea again

### Requirement: Outbound-only polling lifecycle

The bridge SHALL page updates through outbound HTTPS long polling with the stored offset while that
offset's update sequence is still valid, and MUST omit it once the sequence may have expired. It MUST
NOT open an inbound listener or a public URL. A `409 Conflict` MUST back off, a 429 MUST honor
`retry_after`, and unload MUST cancel the in-flight poll.

#### Scenario: Resume from a valid stored offset

- **WHEN** the host restarts with a stored offset whose update sequence is still valid
- **THEN** polling continues from it

#### Scenario: A stale offset is omitted

- **WHEN** the host restarts after a quiet period longer than Telegram's update retention and its next update id is lower than the stored offset
- **THEN** the first poll omits the offset and the lower-id command is delivered exactly once

#### Scenario: Second consumer backs off

- **WHEN** Telegram reports another consumer
- **THEN** the bridge backs off and consumes nothing

#### Scenario: Unload stops polling

- **WHEN** the plugin unloads
- **THEN** the in-flight poll is cancelled

### Requirement: One topic per root session

The bridge SHALL own exactly one authoritative forum topic per root session, persisted as `creating`
before the call and `active` with the thread id after it. A topic SHALL be created lazily, at the
start of the session's first root turn, immediately before its first content send, or when the owner
selects the session in `/sessions`; observing a session start, a title, or `step/start` MUST NOT
create one. Live mappings MUST NOT be evicted, and a subagent session or fork child MUST get no topic.

#### Scenario: A lost creation response leaves the stored thread authoritative

- **WHEN** the first creation created a topic but its response was lost and the recorded retry succeeds
- **THEN** the stored thread stays the only routing destination and the duplicate is never used

#### Scenario: A root session gets one topic on its first message

- **WHEN** a root session without a live topic delivers its first assistant message
- **THEN** exactly one topic is created immediately before that send and its thread id is stored

#### Scenario: A turn start creates the working topic

- **WHEN** a root session starts a turn before any assistant message
- **THEN** exactly one topic is created with the working marker and no empty message is sent

#### Scenario: Session start and step start create no topic

- **WHEN** a root session emits a title or `step/start` before any turn start or assistant message
- **THEN** no topic is created and no empty topic is left in the group

#### Scenario: An existing topic is reused

- **WHEN** a root session with an active topic delivers a message
- **THEN** that topic receives the message and no second topic is created

#### Scenario: Live mapping is never evicted

- **WHEN** the state cap is reached while sessions still route
- **THEN** live mappings are kept

#### Scenario: Subagent stays silent

- **WHEN** a subagent session completes a turn
- **THEN** no topic is created and no message is sent

### Requirement: Topic naming

The topic name SHALL be produced by one formatter that reserves room for the state marker and
truncates the session title to Telegram's 128-character limit.

#### Scenario: Long title is truncated

- **WHEN** the session title does not fit with the state marker
- **THEN** the name is truncated and creation succeeds

### Requirement: Unknown topic creation

The automatic retry SHALL be recorded as consumed before it is issued and SHALL run at the next start
or after connectivity recovers in the same host; a second unknown outcome SHALL mark the session
failed and leave an explicit retry in the panel instead of an automatic loop. A topic created for
`/new` SHALL be exempt: its operation identity SHALL be persisted before the call and its automatic
retry MUST NOT be issued; an unknown outcome SHALL be persisted and SHALL mark the mapping
owner-recovery-only with one recovery notice in the General topic. The ordinary one-retry rule stays
for every other topic.

#### Scenario: Second unknown creation asks the owner

- **WHEN** two creation attempts have unknown outcomes
- **THEN** the session is marked failed and the panel offers an explicit retry

#### Scenario: Recovery without a restart retries once

- **WHEN** the creation response was lost and connectivity recovers while the host keeps running
- **THEN** the recorded retry runs once in the same process

#### Scenario: Crash during the retry does not create a third attempt

- **WHEN** the host exits after the automatic retry was issued and before its response was recorded
- **THEN** the next start offers the panel recovery instead of another automatic attempt

#### Scenario: A `/new` topic is not retried automatically

- **WHEN** `createForumTopic` for a `/new` session has an unknown outcome after Telegram may have
  created it
- **THEN** no automatic second create runs, one recovery notice is sent in the General topic, and the
  session stays listed

#### Scenario: A lost `/new` topic response creates no second topic

- **WHEN** Telegram accepted the topic but the response was lost
- **THEN** the bridge persists the uncertainty, suppresses automatic recreation, and asks the owner
  to resolve a possible unlinked topic

### Requirement: Archive reconciliation

The bridge SHALL subscribe to the workspace archive notification and reconcile stored topics with
the archive registry at startup before replaying the journal or admitting text. An archived topic
SHALL be renamed with a marker and stop routing. A journaled prompt whose target was archived before
admission SHALL be terminal and reported; an entry whose admission and flush already succeeded
SHALL be reported as delivered, not skipped.

#### Scenario: Idle archive stops routing

- **WHEN** an idle session with a topic is archived
- **THEN** its topic is renamed and later text there is not admitted

#### Scenario: Archived before replay is skipped

- **WHEN** a prompt was journaled and never admitted before its session was archived
- **THEN** the delivery is reported as skipped and the offset advances

#### Scenario: Archived after flush is reported delivered

- **WHEN** a prompt was admitted and flushed before the crash and the session was archived before restart
- **THEN** the entry is reported as delivered and never re-sent

### Requirement: Completion and error notifications

Each completed root-session turn with an eligible final assistant message SHALL send one completion
in its topic: its final text (cap-bounded ordered parts if oversized) when quiet (the default),
never repeating streamed text when verbose. A queued, delivered, refused, or uncertain identity
MUST NOT be resent. A turn without text or a legacy silent turn-end without final text uses the
fallback. One error message names the session; paired `agent/error` and turn-end errors produce one.

#### Scenario: Completion notifies once

- **WHEN** a root session completes a turn with an eligible final assistant message that this
  observer has not handled
- **THEN** exactly one completion carries that text in its topic

#### Scenario: Quiet completion carries the final assistant text

- **WHEN** a root session emits intermediate assistant text and then completes in a quiet topic
- **THEN** only one completion is sent and it carries the turn's final assistant text

#### Scenario: Oversized text is split

- **WHEN** the final text exceeds the configured cap
- **THEN** it is sent as ordered cap-bounded parts with no trim marker

#### Scenario: Oversized text is trimmed

- **WHEN** a single-message edit, approval, question, or notice exceeds the configured cap and cannot be split
- **THEN** it is trimmed and marked

#### Scenario: Delivered final text is not repeated

- **WHEN** a root session streams its final assistant text and then completes the turn
- **THEN** no additional completion message repeats that message

#### Scenario: Streamed final text is not repeated after switching to quiet

- **WHEN** a verbose topic streams the final assistant message, the owner sends `/quiet` before the
  turn ends, and then the turn ends
- **THEN** the completion sends no second copy of that assistant identity

#### Scenario: Unstreamed final text is delivered after switching to verbose

- **WHEN** a quiet topic suppresses the turn's assistant text, the owner sends `/verbose` before the
  turn ends, and then the turn ends
- **THEN** the completion sends the never-streamed final assistant text once

#### Scenario: Legacy silent turn-end without final text still completes

- **WHEN** a turn-end reports `notify: false` but carries no final assistant text (an older
  connector)
- **THEN** the topic receives one generic fallback completion and no assistant text is invented

#### Scenario: Refused final text is not replayed

- **WHEN** the final assistant message was refused while delivery was suspended and the turn completes
- **THEN** no completion message sends that text after resume

#### Scenario: Uncertain final text is not resent

- **WHEN** the final assistant message had an unknown transport outcome and the turn completes
- **THEN** no completion message resends that text

#### Scenario: Turn without text still notifies

- **WHEN** a root session completes a turn without assistant text
- **THEN** one fallback completion message marks the turn in its topic

#### Scenario: Paired failure is one message

- **WHEN** `agent/error` and a turn-end error report the same turn
- **THEN** one error message is sent

#### Scenario: Standalone error is one named message

- **WHEN** a turn-end error has no paired `agent/error`
- **THEN** exactly one error message names the session and carries the error

### Requirement: Link previews

Every send and edit that carries session-derived text SHALL disable link previews.

#### Scenario: Completion with a URL disables previews

- **WHEN** a completion message contains a URL
- **THEN** the request disables link previews and Telegram fetches nothing from that URL

#### Scenario: Actionable edit with a URL disables previews

- **WHEN** a question or approval message containing a URL is edited
- **THEN** the edit also disables link previews

### Requirement: Answering questions from Telegram

A call with exactly one single-select question SHALL resolve on the button press. A custom reply
SHALL resolve a single-question call; in a multi-question call a bare reply MUST NOT be taken as an
answer and the numbered form is required. A question whose intent is an approval SHALL show its
required scope detail before any action button and MUST refuse free text. The first substantive
answer from Telegram or the GUI MUST win.

#### Scenario: Option button answers

- **WHEN** the owner presses an option on a single-select question
- **THEN** the question resolves and the message records it

#### Scenario: Custom reply resolves one question

- **WHEN** the owner replies to a single-question message with text
- **THEN** the question resolves with that text

#### Scenario: Approval-intent question refuses text

- **WHEN** the owner replies with text to a question whose intent is an approval
- **THEN** no answer is delivered and the scope detail with its declared actions is offered

#### Scenario: Approval detail precedes grant

- **WHEN** an approval-intent question carries a scope detail
- **THEN** the detail is shown before any grant button is active

#### Scenario: Bare reply is refused in a multi-question call

- **WHEN** the owner replies to a two-question message with bare text
- **THEN** no answer is delivered and the numbered form is requested

### Requirement: Completing multi-question answers

A multi-select question or a call with several questions SHALL record presses and resolve only on a
complete batch naming each question exactly once; an incomplete batch MUST NOT be submitted. A set
that exceeds the inline keyboard budget SHALL use a numbered form, split across bounded messages
with stable numbers and one call identity when it also exceeds the text cap.

#### Scenario: Multi-select needs a submission

- **WHEN** the owner selects options and presses Готово
- **THEN** the call resolves with all selected labels

#### Scenario: Incomplete batch is refused

- **WHEN** the owner submits with one question unanswered
- **THEN** no answer is delivered and the missing question is requested

#### Scenario: Oversized form is split

- **WHEN** the form exceeds both budgets
- **THEN** numbers stay stable and one reply submits the complete batch

### Requirement: Continuing an unanswered question

A question that already returned pending SHALL be answerable later only after a passive log check
that the call is still open; then the live root agent is resolved and the answer delivered as a
continued answer. A closed call MUST leave the session asleep.

#### Scenario: Late answer is delivered after a restart

- **WHEN** the owner answers after a restart and the call is still open
- **THEN** the live root agent is resolved and the answer delivered

#### Scenario: Closed call does not resume the session

- **WHEN** the recorded call is already resolved or gone
- **THEN** no agent is attached and the message says so

### Requirement: Answering approvals from Telegram

An approval SHALL offer Allow and Reject and return allowed-once or rejected; the first substantive
answer wins. A permanent Telegram failure with no live GUI client or after a declined GUI SHALL
settle with the no-answer outcome, and the bounded wait MUST fail closed. A late GUI click MUST have
no effect.

#### Scenario: Allow approves once

- **WHEN** the owner presses Allow
- **THEN** the outcome is allowed-once

#### Scenario: Reject denies

- **WHEN** the owner presses Reject
- **THEN** the outcome is rejected

#### Scenario: Late GUI click is inert

- **WHEN** the GUI clicks after Telegram decided
- **THEN** the outcome is unchanged

### Requirement: Question and approval liveness

When Telegram is permanently unavailable, the request SHALL settle with the GUI's no-answer outcome
when the downstream already declined or no GUI client is live. Losing the last client while the
request waits MUST settle it the same way, and a live answerer MUST be preserved. When no eligible
Telegram destination exists, the downstream outcome SHALL pass through, including `NO_PROVIDER`.

#### Scenario: Declined client does not hold the request

- **WHEN** a connected GUI client already declined and Telegram then fails
- **THEN** the request settles with that outcome

#### Scenario: Last client disconnects during an outage

- **WHEN** the last GUI client disconnects while Telegram is unavailable
- **THEN** the request settles

#### Scenario: Unbound question does not hang

- **WHEN** a request arrives before binding or while delivery is suspended
- **THEN** the downstream no-answer outcome passes through

### Requirement: Actionable-message delivery

Every actionable copy SHALL carry a call marker and its own copy identifier in its text before
sending; only the current copy SHALL answer, and a reply to a superseded copy MUST be consumed with
a notice. An unknown send outcome SHALL be retried on its own bounded timer without waiting for a
session event, and only one decision may settle the call.

#### Scenario: Lost message is retried

- **WHEN** an actionable send outcome is unknown and no session event follows
- **THEN** the bridge retries on its timer and the message reaches the owner

#### Scenario: Reply is recognized from the marker

- **WHEN** the owner replies to a copy whose send response was lost
- **THEN** the router recognizes its marker and treats it as an answer, not a prompt

#### Scenario: Superseded copy is consumed

- **WHEN** the owner replies to an older copy while a newer copy is current
- **THEN** the reply is consumed with a notice and only the current copy can settle the call

### Requirement: Remote input

Before prompt routing, the bridge SHALL classify a reply by its actionable marker: an open question
reply is an answer; a settled or expired reply is consumed with a notice and never becomes a
prompt. `/verbose` and `/quiet` in a session topic change its mode and are never prompts; other
topic text is a queued prompt. The General topic offers the panel, admits no bare text as a prompt,
ignores `/verbose` and `/quiet`, and serves existing commands; a topicless selection creates its
topic.

#### Scenario: Topic text reaches its session

- **WHEN** the owner writes text in a session's topic
- **THEN** the text is admitted to that session

#### Scenario: Verbose command is not a prompt

- **WHEN** the owner sends `/verbose` in a session topic
- **THEN** the topic switches to verbose streaming and no prompt is admitted to the session

#### Scenario: Quiet command is not a prompt

- **WHEN** the owner sends `/quiet` in a session topic
- **THEN** the topic switches to completion-only delivery and no prompt is admitted to the session

#### Scenario: Verbosity command outside a topic is ignored

- **WHEN** the owner sends `/verbose` or `/quiet` in the General topic
- **THEN** no prompt is admitted and no topic mode changes

#### Scenario: General-topic commands still work

- **WHEN** the owner sends `/sessions`, `/new`, or a `/new` idea in the General topic
- **THEN** the existing command is served as before

#### Scenario: Reply to a settled question is consumed

- **WHEN** the owner replies to a question message already answered in the GUI
- **THEN** no prompt is admitted, the session is not resumed, and a notice is sent

#### Scenario: General topic routes nothing

- **WHEN** the owner writes bare text in the General topic
- **THEN** no prompt is admitted and the panel is offered

#### Scenario: Selecting a cold session creates its topic

- **WHEN** the owner picks a session without a topic
- **THEN** its topic is created and linked

### Requirement: Stop command

A stop SHALL record the open turn before cancelling, then synchronously re-read the live agent and
the same turn immediately before `sessionController.cancel`. A replay MUST cancel only while that
recorded turn is current.

#### Scenario: Stop cancels the current turn

- **WHEN** the owner stops a current turn
- **THEN** its cancellation is requested

#### Scenario: Stop does not cancel a later turn

- **WHEN** the recorded turn already ended
- **THEN** the new turn keeps running

### Requirement: Journaled admission

Before the first side effect of a fetched page, every authorized action on that page SHALL be staged
durably. Every authorized prompt SHALL be journaled with exact text, resolved DSH session id, target
thread, and request identity before admission, together with the next offset as uncommitted. A
`/new` command that admits an idea SHALL become prompt-bearing once its returned session id and idea
request identity are recorded; it SHALL be verified through durable admission evidence and settled
only when that evidence confirms delivery or reports a terminal absence. A visible live request id
with a false or rejected flush SHALL NOT settle the command.

#### Scenario: Crash yields one prompt

- **WHEN** the host exits between the journal write and admission or before the offset commit
- **THEN** replay admits exactly one prompt

#### Scenario: Later command survives a long outage

- **WHEN** the second update on a page expired from Telegram after the first settled
- **THEN** the staged action still runs after restart

#### Scenario: A `/new` idea is journaled before admission

- **WHEN** `/new` is about to admit the idea
- **THEN** its returned session id, request identity, and exact text are durable before the prompt is
  admitted

#### Scenario: A false flush does not settle a visible request id

- **WHEN** the idea's request id is in the live log but the flush resolves false
- **THEN** the command stays staged and is settled only after a later successful flush

#### Scenario: An unverified replay does not prompt again

- **WHEN** durable admission cannot be read on a `/new` replay
- **THEN** the command stays staged without a second prompt

### Requirement: Offset settlement

The offset SHALL advance only across a contiguous prefix of settled updates in the current update
stream; an entry staged under an earlier stream SHALL be restored and replayed without moving the
current stream's cursor. An entry SHALL
retire only after the target session's flush resolves true. A permanently invalid request SHALL be
consumed once without blocking the offset.

#### Scenario: Invalid input does not block the offset

- **WHEN** a journaled prompt is permanently invalid
- **THEN** it is consumed once, reported, and the next valid update proceeds

#### Scenario: False flush keeps the entry

- **WHEN** the flush resolves false
- **THEN** the offset does not pass the update and the entry stays retryable

### Requirement: Failed admission

An admission refused because the persisted session is absent SHALL be terminal and reported. A
refusal during a transient agent detach MUST stay retryable, and a permanently invalid request MUST
be consumed once.

#### Scenario: Absent session does not block the page

- **WHEN** a page carries an entry for an absent session and a command for another
- **THEN** the failure is reported and the other command proceeds

#### Scenario: Detached agent stays retryable

- **WHEN** admission fails while the persisted session exists
- **THEN** the entry is retained

### Requirement: Rate-limited delivery

Every new message SHALL share a group-wide budget that respects Telegram's group limit of about
twenty messages per minute and its short-term per-chat spacing, honoring `retry_after`. One
assistant identity over the configured cap SHALL be delivered as one or more ordered messages, one
rate-budget slot per part, and ordinary text MUST NOT carry the trim marker; only a single-message
edit, approval, question, or notice that cannot be split keeps the bounded trim behavior. Typing
actions, topic-name edits, message edits, and topic creation are not messages: they MUST NOT
reserve a message slot, MUST stay in the same per-group FIFO queue, and MUST still wait for an
explicit Telegram `retry_after` deadline. An interactive reply — a command outcome, the session
panel, a `/new` confirmation, a question or approval card, or a question notice — SHALL take
precedence in that queue over streamed assistant text, owner echoes, and imported history, while
still consuming one message slot. Interactive replies SHALL keep their own arrival order among
themselves.

#### Scenario: Sustained burst stays within the group limit

- **WHEN** many completions and split parts arrive across topics in one minute
- **THEN** each message and each part occupies one rate-budget slot, spread within the group limit

#### Scenario: Quiet operations never starve messages

- **WHEN** typing refreshes and topic renames queue between assistant messages
- **THEN** the messages keep their 3 s spacing and the quiet operations add no message slot

#### Scenario: 429 is honored

- **WHEN** Telegram answers with a retry delay
- **THEN** the queue waits before the next send, and quiet operations wait too

#### Scenario: An interactive reply jumps the queue

- **WHEN** a command outcome is queued while streamed assistant text waits
- **THEN** the outcome takes the first free message slot ahead of that text; a job already holding
  its slot keeps it

#### Scenario: Interactive replies keep their arrival order

- **WHEN** a question card and an approval card are queued while streamed text waits
- **THEN** both cards precede the text and arrive in the order they were queued

### Requirement: Durable bridge state

The bridge SHALL persist the instance id, bot id, owner id, bound group id, offset, uncommitted
offset, topics, pending questions, the journal, the per-session owner-echo watermark, the per-topic
history cutoff, the per-session history-import watermark, and the `/new` operation state (returned
session id, creation, admission, topic uncertainty, and confirmation) with an atomic write. Only
archived mappings, pending questions, settled journal entries, and retired watermarks SHALL be
bounded; live topic mappings and live watermarks are exempt. Startup SHALL
capture the stored binding before any identity write and confirm the bot identity and configured
instance id before using stored state. A binding written before the instance id existed SHALL be
adopted once only when its stored bot id, owner id, and bound group id are all present and match the
configuration. A legacy binding with a missing or mismatched identifier MUST NOT be adopted; its
journal SHALL settle from durable receipts and delivery SHALL stay suspended until `/start`. A bot or
owner mismatch MUST reset routing state, and a foreign instance binding MUST NOT be adopted.

#### Scenario: Restart keeps routing

- **WHEN** the host restarts with a matching identity and instance binding
- **THEN** the offset, live topics, pending questions, owner-echo watermark, and journal are
  restored

#### Scenario: Identity change resets routing

- **WHEN** the token now names a different bot or owner
- **THEN** content is served only after a new binding

#### Scenario: A pre-instance binding is adopted once

- **WHEN** the state file has a present, matching bot id, owner id, and bound group id but no instance
  id
- **THEN** the configured instance id is written once and the existing routing is kept

#### Scenario: A legacy binding with a missing identity is not adopted

- **WHEN** the state file has a bound chat but a missing bot or owner id, and the host restarts before
  `/start`
- **THEN** the binding is not adopted, delivery stays suspended, and no old routing is served

#### Scenario: A legacy binding with a mismatched identity is not adopted

- **WHEN** the state file has a bound chat and a bot, owner, or chat id that differs from the
  configuration, and the host restarts before `/start`
- **THEN** the binding is not adopted, its journal settles from durable receipts, and delivery stays
  suspended

#### Scenario: A foreign instance binding is not adopted

- **WHEN** the state file names another instance
- **THEN** the state stays unbound or binding-only, delivery stays suspended, and `/start` is required

#### Scenario: The owner-echo watermark survives a reload

- **WHEN** the host restarts after an echo was delivered or refused
- **THEN** the watermark is restored and the prompt is not echoed again

#### Scenario: A history import survives a reload

- **WHEN** the host restarts after a selection imported part of the session history
- **THEN** the history cutoff and the import watermark are restored and the next selection imports only
  the remaining events

#### Scenario: A `/new` operation survives a reload

- **WHEN** the host restarts between the create response and the command settlement
- **THEN** the returned session id, admission, topic, and confirmation state are restored and the
  replay follows the recovery rules

#### Scenario: Corrupt state falls back

- **WHEN** the state file cannot be parsed
- **THEN** the bridge starts from defaults

### Requirement: Per-machine isolation

Each instance SHALL own exactly one bot token, one private group, and one instance id; one bot per
instance is the deployment model. A bot token MUST NOT be shared between instances, and a second
consumer of the same bot MUST back off. The audience check SHALL detect a second distinct bot in the
group and keep delivery suspended. A shared token is a deployment error the bridge cannot prove:
Telegram presents it as one bot and one owner, so the bridge observes only the second consumer's 409
backoff and MUST NOT claim automatic exclusion.

#### Scenario: Machines run independently

- **WHEN** two machines run the bridge with different bots and instance ids
- **THEN** each serves its own group

#### Scenario: A stopped machine is isolated

- **WHEN** one machine stops
- **THEN** its group receives nothing and the others keep working

#### Scenario: A shared token only backs off

- **WHEN** two hosts poll the same bot token
- **THEN** one consumer receives a 409 conflict and backs off, and the bridge cannot detect or close
  the other host

#### Scenario: A shared token passes the audience check

- **WHEN** two hosts share one bot and one group with only the owner as the other member
- **THEN** the member count can be two and both hosts can pass; the only observable signal is the 409
  backoff

#### Scenario: Two distinct bots in one group are refused

- **WHEN** two distinct bots are present in one group with the owner
- **THEN** the member-count audience check fails and delivery stays suspended until one bot is removed

### Requirement: Secret and content handling

The bot token MUST be read only from machine-local configuration and MUST NOT appear in the
repository, logs, or fixtures. Content from a non-owner sender or another chat MUST NOT be logged.

#### Scenario: Token never logged

- **WHEN** an authorization failure is logged
- **THEN** the token is absent

#### Scenario: Foreign content is not recorded

- **WHEN** a non-owner message is rejected
- **THEN** only the sender id and time are recorded

### Requirement: Assistant text streaming

In a verbose topic, every root-session `assistant/message` with string text blocks SHALL forward
its joined text while the turn runs, split into ordered parts over budget. In a quiet topic (the
default) intermediate assistant messages MUST NOT be sent; only the turn-end completion delivers
the final text. Each message is forwarded at most once by message identity (sequence for ID-less
events). Tool, result, command, and reasoning content MUST NOT be forwarded.

#### Scenario: Each assistant message is forwarded once

- **WHEN** a verbose topic's turn produces two assistant text messages that each fit one part and then ends
- **THEN** the topic receives exactly those two messages in event order and no additional completion text

#### Scenario: Quiet topic streams nothing before the turn ends

- **WHEN** a quiet topic's turn produces two assistant text messages before the turn ends
- **THEN** neither message is sent while the turn runs, and the turn-end completion sends only the final text once

#### Scenario: Duplicate event is ignored

- **WHEN** the same assistant message event is observed twice
- **THEN** its ordered message(s) are sent once for that identity

#### Scenario: Repeated identity before turn end is not re-sent

- **WHEN** a turn observes message A, message B, and message A again before it ends
- **THEN** the topic receives A and B once each and the completion sends no third message

#### Scenario: Tool and reasoning payloads stay private

- **WHEN** an assistant message contains text, a tool call, reasoning, and more text
- **THEN** the two text blocks arrive in order and no tool or reasoning payload is sent

#### Scenario: Identity namespaces do not collide

- **WHEN** an ID-less event at sequence 7 and a message with the explicit id `seq:7` are observed
- **THEN** both are forwarded as distinct messages

#### Scenario: Archived session stops streaming

- **WHEN** a session's topic is archived and the session later emits assistant text
- **THEN** no message is sent for it

#### Scenario: Closed turn stays closed

- **WHEN** a turn's end was handled and a late duplicate message or a repeated end arrives
- **THEN** no message and no completion is sent again for that turn

#### Scenario: Older turn end keeps newer activity

- **WHEN** turn two starts while turn one's send is held and turn one then ends
- **THEN** turn two's open state, typing, and working marker remain until turn two ends

#### Scenario: Overlapping turns stay independent

- **WHEN** turn one and turn two are both open, turn two ends first, and turn one then ends
- **THEN** turn two's activity is cleared on its own end, and turn one's completion is still sent
  exactly once below the watermark

#### Scenario: Older turn end syncs a title

- **WHEN** an older turn ends while a newer turn is still open and the host supplied a new title
- **THEN** the title edit uses the newer turn's working marker

### Requirement: Streaming delivery limits

A streamed message SHALL use the audience gate and SHALL consume one rate-budget slot per ordered
part. Forwarding SHALL start when the assistant event arrives, not when the turn ends, and SHALL be
delivered as group slots allow. A parse-entities plain-text fallback SHALL reserve its own group slot.
A send and each retry MUST resolve an active, unarchived mapping; an ineligible mapping cancels the
send instead of falling back to the General topic.

#### Scenario: Every streamed message costs one rate-budget slot

- **WHEN** a turn streams several assistant messages, or one message over the cap
- **THEN** each message and each split part occupies one slot of the shared group queue

#### Scenario: A short turn ends while its text waits for a slot

- **WHEN** a turn ends while its streamed text is still queued for a group slot
- **THEN** the text is delivered once and the completion is suppressed behind it

#### Scenario: Plain fallback reserves a slot

- **WHEN** Telegram rejects the formatted message with a parse-entities error
- **THEN** the one plain-text retry waits for its own group slot

#### Scenario: Topic replacement is honored

- **WHEN** the topic's thread was replaced before the queued assistant message is dispatched
- **THEN** the message is sent to the replacement thread

#### Scenario: Recovering topic receives queued text

- **WHEN** no thread exists at arrival but the topic activates before the outbox slot dispatches
- **THEN** the queued text is sent to the newly active thread

#### Scenario: Archived while queued is cancelled

- **WHEN** a queued assistant message's topic is archived before dispatch
- **THEN** the message is not sent to the archived thread

#### Scenario: Archived during a retry is cancelled

- **WHEN** a retry waits and the topic mapping stops being active
- **THEN** the retry is cancelled and no message is sent

#### Scenario: Registry-archived dispatch is rejected

- **WHEN** the workspace registry says the session is archived as a send dispatches
- **THEN** the resolver returns no thread and the send is cancelled

#### Scenario: Known-archived session consumes no slot

- **WHEN** a session is already known archived and emits assistant text
- **THEN** nothing is sent and no group slot is reserved before the resolver cancels

#### Scenario: Failed mapping cancels a queued retry

- **WHEN** a retry waits and the mapping becomes failed while keeping its numeric thread id
- **THEN** `currentThreadId` resolves nothing, the send resolves cancelled, and exactly one attempt
  reached Telegram

### Requirement: Formatted delivery

Assistant-streamed text and turn completions SHALL be sent with Telegram `parse_mode: HTML`. Plain
`&`, `<`, and `>` SHALL be escaped, and only the supported Markdown markers (emphasis, inline code,
fences, strike, HTTP links, and ATX headings) become entities; every other construct SHALL remain
literal. Approval, question, and notice messages MUST NOT be formatted, including an error notice
retained until its topic activates.

#### Scenario: Assistant Markdown becomes entities

- **WHEN** an assistant message contains bold, inline code, a fence, italic, strike, and an HTTP link
- **THEN** the Telegram send carries the corresponding HTML entities and `parse_mode: HTML`

#### Scenario: Literal HTML stays literal

- **WHEN** assistant text contains a literal `<b>` tag or an ampersand
- **THEN** the message displays the escaped characters rather than parsing them as entities

#### Scenario: Actionable messages stay unformatted

- **WHEN** the bridge sends an approval, question, or notice
- **THEN** that send has no `parse_mode`

### Requirement: Markdown headings

ATX headings (`#` through `######`) at the start of a line SHALL render as bold text. The marker run
and an optional closing hash run are removed, inline emphasis and links inside the heading stay
formatted, and the line break is preserved. A `#` that is not followed by a space or tab (such as
`#hashtag`) is not a heading. A heading marker inside a code fence, inline code, an image, or a link
destination SHALL stay literal.

#### Scenario: Heading becomes bold

- **WHEN** assistant text contains `## What to check`
- **THEN** the message carries `<b>What to check</b>` on its own line

#### Scenario: Deep heading becomes bold

- **WHEN** assistant text contains `### Section`
- **THEN** the message carries `<b>Section</b>`

#### Scenario: Hashtag stays literal

- **WHEN** a line starts with `#hashtag`
- **THEN** the line is emitted literally and is not turned into a heading

#### Scenario: Heading inside a fence stays literal

- **WHEN** a line starting with `#` is inside a triple-backtick code fence
- **THEN** the fence body keeps that line literal

#### Scenario: Heading with inline markup

- **WHEN** a heading contains emphasis or an HTTP link
- **THEN** the heading is bold and its emphasis or anchor renders inside it

### Requirement: Formatter boundaries

Emphasis SHALL use complete, equal-width delimiter runs with Unicode word boundaries, so identifiers
such as `MAX_TEXT_CHARS`, `**alpha__`, `**alpha*`, and `слово_раз_два` stay literal. Images SHALL stay
literal as a whole span; a code-labeled link SHALL render one anchor with no nested entity; crossed
emphasis MUST NOT emit a crossed entity.

#### Scenario: Mismatched and intraword markers stay literal

- **WHEN** text contains `**alpha__`, `**alpha*`, `*alpha**`, `snake_case_name`, or `MAX_TEXT_CHARS`
- **THEN** those markers are emitted as plain text

#### Scenario: Unicode identifiers stay whole

- **WHEN** text contains `слово_раз_два`
- **THEN** no italic entity splits the identifier

#### Scenario: Images stay literal

- **WHEN** an image span contains emphasis markers in its alt text or URL
- **THEN** the whole image span is emitted literally

#### Scenario: Code-labeled link

- **WHEN** text contains ``[`code`](https://example.com)``
- **THEN** one anchor carries the visible `code` label and the full URL, with no nested code entity

#### Scenario: Balanced parentheses in a URL

- **WHEN** a link target is `https://en.wikipedia.org/wiki/Foo_(bar)`
- **THEN** the anchor carries the complete URL

#### Scenario: Crossed emphasis stays valid

- **WHEN** text contains `**one _two** three_`
- **THEN** the output has balanced entities and no crossed span

#### Scenario: Nested emphasis works in both orders

- **WHEN** text contains `*outer **bold** tail*` or `**outer *italic* tail**`
- **THEN** each produces correctly nested entities

#### Scenario: Inline code keeps image syntax literal

- **WHEN** inline code contains `![x](https://example.com/i.png)`
- **THEN** the code entity carries that literal text with no placeholder leakage

#### Scenario: Image alt allows balanced brackets

- **WHEN** an image's alt text contains balanced `[` and `]`
- **THEN** the whole image span stays literal

#### Scenario: Malformed links stay literal

- **WHEN** a destination contains whitespace or a non-HTTP scheme
- **THEN** the link syntax stays literal

#### Scenario: Single-line fence keeps its body

- **WHEN** a triple-backtick fence starts and closes on one line
- **THEN** its body is emitted inside the pre entity

### Requirement: Formatted text cap

`maxTextChars` SHALL be the per-part visible-text budget for streamed assistant text and turn
completions, counted in visible Unicode code points. Each part separately SHALL allow up to 4096
visible UTF-16 units. Text over either budget SHALL NOT be trimmed: it SHALL be split into ordered
messages, at a paragraph boundary when one fits, otherwise at a line boundary, otherwise by a hard
split inside a long unbreakable line. A tag, an entity, or a surrogate pair MUST NOT be cut; every
tag open at a split SHALL be closed at the end of that part and reopened at the start of the next.
Every part SHALL use the same group queue, one rate-budget slot per part, and ordinary text MUST NOT
carry the trim marker. A single-message edit, approval, question, or notice that cannot be split keeps
the existing bounded behavior.

#### Scenario: Short label with a long URL survives

- **WHEN** a link's visible label fits the cap but its URL source is longer than the cap
- **THEN** the complete anchor is sent in one part

#### Scenario: Oversized formatted text is split

- **WHEN** the visible formatted text exceeds the cap
- **THEN** it is sent as several ordered messages with no trim marker, each part within the cap

#### Scenario: Split prefers a paragraph boundary

- **WHEN** an oversized text has a paragraph boundary within the cap
- **THEN** the first part ends at that boundary

#### Scenario: Long line is hard-split

- **WHEN** a line alone exceeds the cap
- **THEN** the line is split at a character boundary without cutting a tag, entity, or surrogate pair

#### Scenario: Tags stay balanced across parts

- **WHEN** a split falls inside bold text, a link, or a fence
- **THEN** each part closes the open entity and the next part reopens it

#### Scenario: Each part costs one rate-budget slot

- **WHEN** one assistant message is split into several parts
- **THEN** every part occupies one slot of the shared group queue

### Requirement: Multipart delivery outcomes

A split delivery SHALL report one of three outcomes. **Complete** means every part was accepted and
nothing is retained. **Partial** means a prefix was accepted and a later part failed: the accepted
prefix MUST NOT replay, and a terminal definitive rejection SHALL warn about the accepted count and
MUST NOT retain or replay the undelivered suffix; an unknown outcome MUST report the accepted prefix
only. **Zero** means no part was accepted; the completion MAY be retained once while the topic is not
active, and a suspension refusal MUST NOT retain or replay anything.

#### Scenario: Partial delivery is terminal

- **WHEN** part one is accepted and part two is definitively rejected
- **THEN** the undelivered suffix is not retained or replayed, one warning names the accepted count,
  and a later activation sends nothing more

#### Scenario: Unknown outcome reports the prefix only

- **WHEN** part one is accepted and part two returns a network error
- **THEN** only the accepted prefix is reported and the turn-end completion sends nothing more

#### Scenario: Suspension refuses the whole delivery once

- **WHEN** delivery is suspended before part one and resumes before turn end
- **THEN** the delivery is refused with a warning and the turn-end completion sends nothing

#### Scenario: Complete delivery retains nothing

- **WHEN** every part is accepted
- **THEN** no retained completion exists for that turn and recovery sends nothing

### Requirement: Streaming under suspension

Delivery eligibility SHALL be checked at arrival and again before the handler awaits the first topic
lookup; a delivery-generation change between them counts as suspension. A message observed while
delivery is suspended MUST be refused, recorded for its turn, and warned about even without a topic; it
MUST NOT be queued or replayed after resume. A send refused at dispatch or lookup SHALL be recorded the
same way.

#### Scenario: Suspension at arrival is explicit

- **WHEN** an assistant text message arrives while delivery is suspended and the session has no topic
- **THEN** it is not sent, one warning is recorded, and it is not replayed after resume

#### Scenario: Gate closes before the first lookup and reopens before resume

- **WHEN** the gate closes before the handler's first topic lookup and reopens before the handler runs
- **THEN** the message is recorded as refused with a warning and the turn-end completion sends nothing

#### Scenario: Gate toggles between arrival and the handler

- **WHEN** the gate closes and reopens between arrival and the handler's first lookup
- **THEN** the generation change refuses the message with a warning and the completion sends nothing

#### Scenario: Gate closes after the message entered the outbox

- **WHEN** a queued send was enqueued with delivery open and the gate closes before it dispatches
- **THEN** the send is refused with a warning, and reopening before turn end sends nothing for it

#### Scenario: Turns stay isolated while an earlier send is held

- **WHEN** turn one's send is held, turn two's message is refused, delivery resumes, and both ends queue
- **THEN** Telegram receives only turn one's text and no completion replays either turn

#### Scenario: Suspension at dispatch is recorded

- **WHEN** the gate closes after arrival but before the queued send dispatches
- **THEN** the refused send is recorded and the turn-end completion does not replay it

#### Scenario: Resume immediately before turn end sends nothing

- **WHEN** a message is refused while suspended and the turn ends right after resume
- **THEN** the completion sends no message for that refused identity

### Requirement: Ambiguous send outcomes

A send that fails with a forbidden error, a network failure, or an ambiguous HTTP 5xx SHALL be recorded
for its turn as refused or uncertain respectively, and warned about. Neither a duplicate event nor the
turn-end completion MUST resend such an identity.

#### Scenario: Forbidden send is refused

- **WHEN** a send fails with a 403 and the group rights return before the turn ends
- **THEN** the completion sends no message for that refused identity

#### Scenario: Unknown transport outcome is not resent

- **WHEN** a send fails with a network timeout or a 504 that may have reached Telegram
- **THEN** the identity is recorded as uncertain with a warning, a duplicate event makes no second
  attempt, and the completion resends nothing

### Requirement: Error notice eligibility

An agent-error notice SHALL check delivery eligibility at arrival and again before sending; a
suspended notice MUST be refused with one warning and MUST NOT be retained. A late agent error for a
turn below the session's closed-turn watermark MUST be ignored. A per-turn decision SHALL let an
interleaved agent error and its turn-end error share one notice; a paired turn-end error MUST remain
one message.

#### Scenario: Suspended agent error is not flushed later

- **WHEN** an agent error arrives while delivery is suspended and its paired turn end follows
- **THEN** one warning is recorded, nothing is sent or retained, and a later resume sends nothing

#### Scenario: Late agent error is ignored

- **WHEN** an agent error for turn one arrives after turns one and two have closed
- **THEN** no additional notice is sent

#### Scenario: Interleaved pairs share one decision

- **WHEN** agent errors and turn ends interleave for two turns
- **THEN** each turn's pair produces exactly one notice and no later resume replays either

### Requirement: Title adoption

Every observed root-session event SHALL adopt the current host title on an existing active topic
through the quiet rename path, keeping its working/idle marker; after a reload the running turn SHALL
be recovered from history so an unmatched step never reports idle. A fallback title MUST NOT overwrite
a real one, and an archived session receives no title or marker edit.

#### Scenario: Untitled topic is promoted

- **WHEN** a session's topic was created untitled and the host later supplies a title
- **THEN** the next event renames the topic to the live title with its current marker

#### Scenario: Adoption keeps the idle marker

- **WHEN** a title is adopted and the turn ends before the edit is confirmed
- **THEN** the idle rename carries the adopted title, not the old one

#### Scenario: Reloaded observer keeps the working marker

- **WHEN** a reloaded observer sees a step end for a turn that its session history still shows open
- **THEN** the title edit keeps the working marker

#### Scenario: Workspace archive blocks title edits

- **WHEN** the workspace registry says a session is archived while its stored record is still active
- **THEN** no title or marker edit is sent

#### Scenario: Real Session title is preserved

- **WHEN** the host title is `Session timeout investigation`
- **THEN** it is stored and displayed as given, not as `Untitled`

#### Scenario: Archived topic is never renamed

- **WHEN** a title change arrives after the topic was archived
- **THEN** the last confirmed title remains stored and no rename is sent

### Requirement: Title normalization and retry

Topic creation, the recorded retry, and every rename SHALL render a missing, empty, or legacy stored
`Session ...` title as `Untitled`. A title edit skipped or failed while delivery was closed SHALL be
retried on the next eligible event, and the stored title SHALL update only after Telegram accepts it.

#### Scenario: Legacy stored title is renamed as Untitled

- **WHEN** a stored topic title is a bare `Session abc12345` fragment
- **THEN** its next quiet rename uses `Untitled`

#### Scenario: Suspended title edit is retried

- **WHEN** a title change is observed while delivery is suspended
- **THEN** the next eligible event applies the edit and only then updates the stored title

#### Scenario: Pending retry without a fresh title

- **WHEN** an adopted title is still unconfirmed and the next event carries no fresh host title
- **THEN** the pending edit is retried on that event

### Requirement: Reload scope

Handled-identity suppression SHALL be scoped to one observer lifetime. After a mid-turn reload, a
turn-end completion MAY resend the final assistant text once, including text delivered, refused, or
left uncertain before the reload. Inbound journal entries and topic mappings are durable; the
outbound queue and handled identities are memory only.

#### Scenario: Refused and uncertain text may repeat once after reload

- **WHEN** the observer is replaced mid-turn and the turn then ends
- **THEN** the completion may carry the final text once, including a pre-reload refused or uncertain
  message

### Requirement: Completion delivery eligibility

A completion observed while delivery is suspended at turn-end arrival MUST be refused with a warning
and not retained. Otherwise an unavailable topic or gate SHALL retain it per session and turn, with
formatting, drained in turn order exactly once. A later suspension defers an arrival-eligible
completion; a drain with no active resolver keeps its queue head. The activation marker and typing
follow the currently open turn.

#### Scenario: Suspended turn-end completion is refused

- **WHEN** the gate is closed when the turn-end event arrives and delivery resumes before the handler
- **THEN** no completion is sent or retained

#### Scenario: Later suspension defers an eligible completion

- **WHEN** the turn-end arrival was eligible but delivery closes before the handler
- **THEN** the completion is retained and sent once after delivery resumes

#### Scenario: Inactive mapping keeps the queue head

- **WHEN** a drain resolves no active thread for a recoverable mapping
- **THEN** the attempted completion stays at the queue head for a later activation

#### Scenario: Activation keeps a running turn working

- **WHEN** a retained completion flushes while a newer turn is open
- **THEN** the marker and typing remain working, not idle

#### Scenario: Missing topic completion is retained

- **WHEN** the turn ends while delivery is enabled and the session's topic is not yet active
- **THEN** the completion is retained and flushed once the topic activates

#### Scenario: Two retained turns drain in order

- **WHEN** two turns end while the topic is inactive and the topic then activates
- **THEN** their completions are sent once each in turn order

#### Scenario: Suspension between retention and drain defers

- **WHEN** delivery is suspended after a completion is retained and before the topic drains it
- **THEN** nothing is sent, and a resume flush sends it once

#### Scenario: Double 5xx is uncertain

- **WHEN** a send receives an HTTP 504 after the request may have been accepted
- **THEN** the identity is recorded uncertain with one warning, and a duplicate event and the turn-end
  completion resend nothing

### Requirement: Owner-message echo

In a verbose topic, the bridge SHALL forward each direct root-session owner `user/message` with
string text exactly once as one HTML Telegram message:
`<blockquote>You: <escaped text></blockquote>`. A quiet topic (the default) MUST NOT echo direct GUI
prompts. The bridge skips bridge-origin requests, commands, non-direct sources, suspended delivery,
and archived topics; skipped echoes are never replayed.

#### Scenario: A GUI prompt is quoted once

- **WHEN** the owner sends a prompt from the Web GUI into a root session whose topic is verbose
- **THEN** the session's topic receives one new message whose HTML body is
  `<blockquote>You: <escaped prompt></blockquote>` with `parse_mode: HTML`

#### Scenario: Quiet topic does not echo a GUI prompt

- **WHEN** the owner sends a prompt from the Web GUI into a root session whose topic is quiet
- **THEN** no `You:` message is sent, and the topic receives only the turn's final completion

#### Scenario: An echo costs one group-queue slot

- **WHEN** a direct GUI prompt is forwarded
- **THEN** it occupies one slot of the shared group queue

#### Scenario: Owner text stays literal

- **WHEN** a GUI prompt contains `<b>`, `&`, or `**markers**`
- **THEN** those characters are displayed literally inside the quote and never become entities or
  formatting from the owner text

#### Scenario: A Telegram-admitted prompt is not echoed

- **WHEN** the bridge admits a topic prompt from Telegram and DSH records the user message
- **THEN** no `You:` echo is sent for that prompt, because its request identity is in the bridge's
  reserved namespace

#### Scenario: A bridge command is not echoed

- **WHEN** the owner sends `/start`, `/stop`, `/sessions`, or `/new`, including the idea prompt a
  `/new` handler admits
- **THEN** no echo is sent for the command or for the handler's prompt

#### Scenario: A non-direct user message is not echoed

- **WHEN** a user message is a retry, a question reply, or a tool result
- **THEN** no echo is sent

#### Scenario: Subagent and fork sessions stay silent

- **WHEN** a subagent or fork child records a user message
- **THEN** no topic and no echo are produced

#### Scenario: A suspended echo is refused

- **WHEN** a direct GUI prompt is observed while delivery is suspended
- **THEN** no message is sent, one warning is recorded, the prompt is marked refused, and a later
  resume sends nothing for it

#### Scenario: An archived topic receives no echo

- **WHEN** a direct GUI prompt is observed for a session whose topic is archived
- **THEN** no message is sent and the archive remains unchanged

#### Scenario: A duplicate event produces one echo

- **WHEN** the same direct user message is observed twice
- **THEN** exactly one quoted message is sent

#### Scenario: Echo order is preserved

- **WHEN** one verbose turn produces the owner prompt and an assistant message
- **THEN** the quote is delivered before the assistant text

#### Scenario: An oversized echo is trimmed with a closed quote

- **WHEN** the visible owner text exceeds the configured cap
- **THEN** the message is trimmed and marked, and the `<blockquote>` is closed

#### Scenario: Rejected HTML falls back to plain text

- **WHEN** Telegram rejects the quoted message's entities
- **THEN** one plain `You: <text>` message is retried through the normal group queue without the
  quote tags

### Requirement: Owner-echo reload guarantee

The bridge SHALL persist a per-session owner-echo watermark before sending an echo, covering every
direct owner prompt that was delivered or refused, and SHALL consult it before forwarding a
re-observed prompt after an observer replacement. A delivered or refused echo MUST NOT be sent
again after a reload; an echo claimed before a crash MAY be lost and MUST NOT be repeated. A prompt
above the watermark SHALL still echo.

#### Scenario: A delivered echo is not repeated after reload

- **WHEN** an echo was delivered, the observer is replaced, and the same user message is observed
  again
- **THEN** no second quoted message is sent

#### Scenario: A refused echo is not replayed after reload

- **WHEN** an echo was refused while delivery was suspended, the observer is replaced, and delivery
  then resumes
- **THEN** the refused prompt is never sent

#### Scenario: A claimed echo may be lost

- **WHEN** the echo watermark is claimed and the host exits before the send
- **THEN** the echo is not sent on replay, and no duplicate is produced

#### Scenario: A new prompt after reload still echoes

- **WHEN** the observer is replaced and a new direct owner prompt with a higher sequence arrives
- **THEN** the new prompt is echoed once

#### Scenario: A failed claim refuses the echo

- **WHEN** the durable watermark cannot be written
- **THEN** the echo is not sent, one warning is recorded, and it is never sent later

### Requirement: New session from Telegram

The bridge SHALL accept `/new <idea>` only in the General topic, create an ordinary root session
through `sessionController.create`, create and link its topic, and admit the raw idea to it. It MUST
record the session id the Host returns before admitting the idea; an ambiguous creation SHALL send
one recovery notice and MUST NOT create again or admit the idea. A replay MUST reuse the recorded id
and verify durable admission before settling. The idea prompt MUST NOT be echoed.

#### Scenario: A new session is created and linked

- **WHEN** the owner sends `/new Build the parser` in the General topic
- **THEN** one root session is created, its topic is created and linked, the idea is admitted to it,
  and one confirmation notice is sent in the new topic

#### Scenario: An empty idea is a usage notice

- **WHEN** the owner sends `/new` without an idea
- **THEN** one usage notice is sent and no session or topic is created

#### Scenario: A command outside the General topic is refused

- **WHEN** the owner sends `/new Build the parser` inside a session topic
- **THEN** one notice asks for the General topic and no session is created

#### Scenario: An unsupported host refuses honestly

- **WHEN** the host does not expose `sessionController.create`
- **THEN** the reply names that API, and no session, topic, or retry is created

#### Scenario: A definite create failure sends one notice

- **WHEN** `sessionController.create` rejects the request with a definite failure
- **THEN** one notice is sent, no topic is created, and no second session exists

#### Scenario: An ambiguous create stops without recreating

- **WHEN** the create request may have reached the Host but its response is lost or the host restarts
  before recording it
- **THEN** one recovery notice is sent in the General topic, the command settles, no second session
  or topic is created, and the idea is not admitted

#### Scenario: The returned identity is used verbatim

- **WHEN** the Host returns a session id different from the idea request identity the bridge derived
- **THEN** that returned id is recorded and its topic is created and linked

#### Scenario: A definite topic failure keeps the session

- **WHEN** the session is created but `createForumTopic` fails definitively
- **THEN** one notice is sent, the session stays listed, and no second topic is created

#### Scenario: The idea is not echoed

- **WHEN** `/new` admits the idea to the created session
- **THEN** no `You:` echo is sent for that idea, because its request identity is in the bridge's
  reserved namespace

#### Scenario: The created session uses the host defaults

- **WHEN** a session is created from `/new`
- **THEN** it uses the host's default project directory and agent preset

#### Scenario: A replay reuses the recorded session

- **WHEN** the host restarts after the returned session id was recorded and the idea was admitted
- **THEN** the recorded session is verified, the idea is not admitted again, and no second session is
  created

#### Scenario: A visible request id with a false flush does not settle

- **WHEN** the idea's request id is visible in the live session log but the flush resolves false
- **THEN** the command stays staged, the idea is not admitted again, and a later successful flush
  settles it as delivered

#### Scenario: The created session is an ordinary root session

- **WHEN** the new session is created
- **THEN** it appears in `/sessions` and the GUI, and its topic follows the normal title and archive
  lifecycle

### Requirement: New-session confirmation

The bridge SHALL track the `/new` confirmation separately from the idea's admission. After the idea
is durably admitted, a replay before the confirmation is claimed SHALL send the missing confirmation
once and MUST NOT admit the idea again; an unknown confirmation send outcome MUST NOT be resent
automatically. The command SHALL settle only after a confirmed confirmation or a recorded unknown
outcome.

#### Scenario: A crash after flush before the claim still confirms

- **WHEN** the idea was durably admitted and the host restarts before the confirmation was claimed
- **THEN** the replay sends the confirmation once and settles without admitting the idea again

#### Scenario: A claimed confirmation is not resent

- **WHEN** the host restarts after the confirmation was claimed but before its send completed
- **THEN** the confirmation is not resent and the command settles with the outcome recorded as
  unknown

#### Scenario: An unknown confirmation outcome is not retried

- **WHEN** the confirmation send outcome is unknown
- **THEN** one warning is recorded, the confirmation is not resent, and the command settles

#### Scenario: A confirmed confirmation settles once

- **WHEN** the confirmation reaches Telegram
- **THEN** exactly one confirmation is sent and the command settles

### Requirement: Session-start notice

The bridge SHALL observe the Host `session/created` event and send exactly one notice in the General topic for a new root session, carrying the session title and one inline action that selects the session. The notice MUST NOT create a topic. It MUST skip a session the bridge itself creates for `/new`, a subagent or fork child, an archived session, a session with a live topic, and suspended delivery. The notice is at-most-once in memory and MUST NOT be replayed after a restart.

#### Scenario: A new root session is announced

- **WHEN** a root session is created while delivery is enabled and no live topic exists
- **THEN** exactly one General-topic notice names the session and offers the Open action

#### Scenario: The Open action links the topic

- **WHEN** the owner presses Open on a start notice
- **THEN** the bridge selects that session and creates or links its topic without creating a second topic

#### Scenario: A `/new` session gets only its confirmation

- **WHEN** the bridge creates a session for `/new`
- **THEN** no start notice is sent for that session and the command's confirmation remains the only new-session message

#### Scenario: Subagent and fork sessions are silent

- **WHEN** a subagent or fork child is created
- **THEN** no start notice is sent

#### Scenario: Suspended delivery announces nothing

- **WHEN** a root session is created while delivery is suspended
- **THEN** no notice is sent, nothing is queued, and a later resume does not replay it

#### Scenario: A restart does not replay an announcement

- **WHEN** the host restarts after a start notice was sent
- **THEN** no notice is sent again for that session

#### Scenario: An existing topic suppresses the notice

- **WHEN** the created session already has a live topic
- **THEN** no start notice is sent

#### Scenario: An archived session is not announced

- **WHEN** the created session is already in the archive registry
- **THEN** no start notice is sent

### Requirement: History import on selection

When the owner selects a root session, the bridge SHALL create or link its topic and import the session's prior conversation into it, in event order and up to the topic's recorded history cutoff. Each direct owner prompt with string text SHALL be one quoted `You:` message; each assistant text message SHALL use the established formatted delivery. Imported sends SHALL use the shared group rate budget.

#### Scenario: A selection imports the prior conversation

- **WHEN** the owner selects a root session whose topic does not exist
- **THEN** its topic is created and the prior owner prompts and assistant text messages arrive in event order

#### Scenario: A live-created topic imports only its earlier history

- **WHEN** a topic was created by a live assistant message and the owner later selects that session
- **THEN** only the messages before that live trigger are imported and the trigger is not repeated

#### Scenario: No eligible history sends nothing

- **WHEN** the selected session has no owner prompt or assistant text before its history cutoff
- **THEN** only the selection confirmation is sent

#### Scenario: Oversized assistant text is split

- **WHEN** an imported assistant message exceeds the configured visible-text cap
- **THEN** it is sent as ordered cap-bounded parts under the established split rules

#### Scenario: The import shares the group queue

- **WHEN** a history import runs while other topics have queued sends
- **THEN** every imported message occupies one slot of the same group budget

### Requirement: History import boundaries

The import MUST skip bridge-origin prompts, commands, non-direct sources, tool calls and results, reasoning, and an archived or suspended destination. A durable per-session watermark SHALL advance before each imported send; a repeated selection MUST import only events above it and MUST NOT duplicate a delivered message. Imported owner prompts SHALL claim the owner-echo watermark so a later observation is not echoed again.

#### Scenario: A bridge-origin prompt is skipped

- **WHEN** the session history contains an owner message admitted from Telegram
- **THEN** the import sends no second copy of that prompt

#### Scenario: A repeated selection imports nothing

- **WHEN** the owner selects the same session again after a completed import
- **THEN** no imported message is sent twice

#### Scenario: A failed import resumes above the watermark

- **WHEN** the host restarts during an import after some messages were sent
- **THEN** the next selection imports the remaining events and repeats no delivered message

#### Scenario: An imported prompt is not echoed again

- **WHEN** an imported owner prompt is observed again after the import
- **THEN** the bridge sends no live echo for it

#### Scenario: Tool and reasoning events are skipped

- **WHEN** the session history contains tool calls, tool results, command payloads, or reasoning
- **THEN** none of them appears in the topic

#### Scenario: An archived session imports nothing

- **WHEN** the selected session is archived
- **THEN** no history is imported and the archived notice is sent instead

### Requirement: Command menu publication

After the audience gate verifies the bound group, the bridge SHALL publish its served commands —
`/start`, `/sessions`, `/stop`, `/new` — with one short description each, scoped to the served chat.
The list MUST name only commands the bridge serves, and the bridge MUST NOT publish while unbound,
bound to a foreign chat or instance, or not yet verified.

#### Scenario: Published after verification

- **WHEN** the bridge starts with a matching binding and passes the audience check
- **THEN** it sends one command list carrying the four served commands with a description each,
  scoped to the served chat

#### Scenario: Nothing before verification

- **WHEN** the bridge is unbound, names a foreign chat or instance, or its audience check has not
  succeeded
- **THEN** it sends no command list

#### Scenario: The list matches the served commands

- **WHEN** the command list is published
- **THEN** every command it names is one the router serves and no served command is missing

### Requirement: Best-effort publication

Publishing the command menu MUST NOT change delivery or polling. A failed publication SHALL log one
warning and leave the delivery gate and the poll loop unchanged. The next successful audience
verification SHALL retry it, except after a rate-limited rejection: that retry MUST wait for
Telegram's retry deadline, and an earlier verification MUST NOT publish.

#### Scenario: Failure keeps delivery

- **WHEN** Telegram rejects the command list publication
- **THEN** delivery stays enabled, polling continues, and one warning is logged

#### Scenario: Retry on a later verification

- **WHEN** a later audience verification succeeds after a failed publication
- **THEN** the command list is published then

#### Scenario: A retry deadline defers the next attempt

- **WHEN** Telegram rejects the publication with a retry delay
- **THEN** no publication is attempted before that deadline and the first verification after it
  publishes the list

#### Scenario: One publication per chat

- **WHEN** the same chat verifies again on the same bridge instance
- **THEN** no second command list is sent

### Requirement: Inbound Telegram media

The bridge SHALL accept owner media in a bound session topic: a voice note, animation/GIF, audio
file, document, or photo. A voice note SHALL be decoded from OGG/Opus to canonical 16 kHz mono
PCM16 WAV and transcribed through the installed DSH `speechToText` service; the transcript SHALL be
admitted as the prompt text. Images SHALL be admitted as inline image parts, other files SHALL be
stored through DSH file uploads and cited by receipt, and a caption SHALL be included as prompt
text. Media outside a session topic MUST be refused, non-owner or foreign-chat media MUST be
ignored, and failed or unavailable processing SHALL return a Telegram notice without queueing a
partial prompt. Downloads SHALL be bounded at 20 MiB, voice input at 120 seconds, and retries of the
same update SHALL keep one admission.

#### Scenario: Voice note becomes a prompt

- **WHEN** the owner sends a voice note in a session topic and speech recognition succeeds
- **THEN** its transcript is queued in that session as a normal user prompt and the update is
  consumed once

#### Scenario: Captioned file becomes an attachment prompt

- **WHEN** the owner sends a captioned image or document in a session topic
- **THEN** the session receives the caption plus the image or file receipt in one user message

#### Scenario: Media outside a topic is refused

- **WHEN** the owner sends a voice note or document in the General topic
- **THEN** no connector is called, no prompt is queued, and a notice explains that media belongs
  in a session topic

#### Scenario: Speech service unavailable

- **WHEN** a voice note arrives on a machine without the speech service or a usable recognizer
- **THEN** the bridge returns a notice, queues nothing, and leaves the session unchanged

### Requirement: Agent artifact sharing to Telegram

The bridge SHALL register a `telegram_send_file` tool for live root sessions. The tool SHALL accept a local `file_path` (resolved against the session working directory) and an optional plain-text caption, refuse source-code and obvious credential files by extension, refuse files over 50 MiB, and refuse subagent sessions or a bridge without an active runtime. It SHALL send GIF files and silent H.264 MP4 files as animations and all other files, including MP4 files with audio or another video codec, as documents to the session's Telegram topic, creating that topic when missing. File bytes SHALL travel in bounded chunks to the active Hub and SHALL be sent only while the Hub holds an active leader lease; they MUST NOT be written into Raft state or the text outbox. The tool SHALL return the Telegram message id on success and a clear error when delivery is not confirmed, without automatic retry.

#### Scenario: Agent shares a GIF

- **WHEN** a root session calls `telegram_send_file` with a local GIF path
- **THEN** the active Hub receives the chunks, sends one `sendAnimation` message in the session's topic, and the tool returns its message id

#### Scenario: Agent shares a silent H.264 MP4

- **WHEN** a root session calls `telegram_send_file` with a local MP4 path whose video is H.264 and which has no audio stream
- **THEN** the active Hub receives the chunks, sends one `sendAnimation` message in the session's topic, and the tool returns its message id

#### Scenario: Agent shares an MP4 that is not a silent H.264 animation

- **WHEN** a root session calls `telegram_send_file` with an MP4 path that has an audio stream or a non-H.264 video codec
- **THEN** the Hub sends it as a `sendDocument` message and the tool returns its message id

#### Scenario: HTML artifact is shared

- **WHEN** a root session calls `telegram_send_file` with an HTML file
- **THEN** the file is uploaded as a document and the source-code filter does not block it

#### Scenario: Source code is refused

- **WHEN** the tool is called with a `.ts`, `.js`, `.py`, or similar source-code path
- **THEN** the tool rejects it before any upload RPC and no Telegram message is sent

#### Scenario: Leader changes during a transfer

- **WHEN** the Hub loses its lease after receiving only part of the chunks
- **THEN** the transfer does not complete, no partial file is sent, and the tool reports failure

### Requirement: Voice Input available in the shipped setup

The setup SHALL select `@deepseek-ai/dsh-experimental-voice-input-bundle` among its shipped
optional bundles so the built-in speech service and DeepSeek cloud provider are installed for
Telegram voice notes. A profile without the speech service MUST keep the bridge operational for
text and file prompts.

#### Scenario: Fresh setup installs voice support

- **WHEN** a profile is installed from the setup
- **THEN** the Voice Input bundle is selected and Telegram voice notes can use the built-in speech
  service when a DeepSeek credential exists

### Requirement: Topic verbosity control

The bridge SHALL store a per-topic delivery mode in replicated Hub topic state, quiet by default.
`/verbose` in a session topic SHALL enable verbose streaming for that topic and `/quiet` SHALL
return it to completion-only delivery; the bridge SHALL confirm the new mode in that topic. The
mode SHALL survive leader changes and restarts, persist when the topic title changes, and MUST NOT
affect another topic or another session.

#### Scenario: Verbose enables streaming for its topic

- **WHEN** the owner sends `/verbose` in a root session's topic
- **THEN** the stored topic mode becomes verbose, a confirmation is sent in that topic, and later
  assistant messages stream there as they arrive

#### Scenario: Quiet is the default

- **WHEN** a session topic has no stored mode
- **THEN** it is quiet: intermediate assistant text and GUI prompt echoes are not sent, while turn
  completions, question and approval cards, session errors, command replies, and lifecycle notices
  such as an archive notice remain immediate

#### Scenario: Quiet restores completion-only delivery

- **WHEN** the owner sends `/quiet` in a verbose topic
- **THEN** the stored topic mode becomes quiet, a confirmation is sent, and the next turn delivers
  only its final completion

#### Scenario: Topic modes are independent

- **WHEN** one topic is verbose and another is quiet
- **THEN** only the verbose topic streams intermediate assistant text and the quiet topic stays
  completion-only

#### Scenario: Mode survives leader change or restart

- **WHEN** the Hub leadership changes or the host restarts after `/verbose`
- **THEN** the stored topic mode is restored and the new leader delivers that topic in verbose mode

#### Scenario: Mode survives title refresh

- **WHEN** the topic title is refreshed after `/verbose`
- **THEN** the verbose mode is kept

### Requirement: Agent artifact prompt guidance

While its runtime is active, the bridge SHALL register an always-on prompt section of at most 600 UTF-8 bytes telling agents that root-session replies mirror to Telegram and that finished HTML reports or pages, GIFs, videos, screenshots, images, and PDFs SHALL be sent with `telegram_send_file` before ending the turn because `present` alone does not send them. The tool description SHALL name those artifacts and the same caveat.

#### Scenario: Agent is told to share finished artifacts

- **WHEN** the bridge runtime is active
- **THEN** the assembled system prompt tells the agent that replies mirror to Telegram and to send finished HTML reports or pages, GIFs, videos, screenshots, images, and PDFs with `telegram_send_file` before ending the turn, and the tool description carries the same artifact list and the `present` caveat

#### Scenario: No bridge runtime adds no prompt section

- **WHEN** the plugin is enabled only as a joinable LAN node and no bridge runtime is wired
- **THEN** the plugin registers no Telegram prompt section; only that section is runtime-gated

#### Scenario: Prompt section stays within its budget

- **WHEN** the Telegram prompt section is assembled for an active bridge runtime
- **THEN** its text is at most 600 UTF-8 bytes

### Requirement: Fallback contract artifact rule

The always-on working-principles fallback contract SHALL include one rule telling agents to send finished HTML reports, GIFs, videos, screenshots, and other user files to Telegram before ending the turn when `telegram_send_file` is available.

#### Scenario: Fallback contract carries the artifact rule

- **WHEN** the working-principles fallback contract is assembled
- **THEN** it tells the agent to send finished HTML reports, GIFs, videos, screenshots, and other user files to Telegram before ending the turn when `telegram_send_file` is available
