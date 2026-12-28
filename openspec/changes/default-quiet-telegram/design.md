# Design

## Context

The mesh bridge separates event capture from Telegram delivery. Each machine runs a `Connector`
that observes root-session events and enqueues durable `ConnectorEvent`s; the elected `Hub` ingests
them into replicated state, consumes them, and appends `HubOutboxItem`s. `HubTopic` is replicated
per `(nodeId, sessionId)` and already carries title and pin metadata. Telegram commands are
classified by `classifyHubMessage` in `hub-router.ts`; unknown text in a session topic becomes a
prompt. `telegram_send_file` is registered by the plugin entry whenever `tools` is available, while
a system-prompt section can be registered through the `systemPrompt` service. The Hub outbox
deduplicates pending and completed item ids (`model.ts` `outbox.enqueue`/`outbox.settle`), and
failed or unknown sends are recorded in `completedOutboxIds`.

## Goals / Non-Goals

**Goals:**

- Default every existing and new topic to completion-only delivery with one final answer message at
  turn end, without losing the final message when the turn ends on another leader.
- Make `/verbose` and `/quiet` per-topic, replicated, idempotent, and invisible to the session.
- Ensure the agent learns that Telegram receives finished files and that `present` does not send
  them; keep the prompt section small and runtime-gated, while the tool description and fallback
  contract carry the same rule conditionally.

**Non-Goals:**

- No connector-side persistence or new watermarks for assistant text; the Connector still records
  every assistant event for replay and failover.
- No config option or settings UI for verbosity; the topic command is the only switch.
- No auto-upload of every file, no conversion of HTML to images, no change to upload limits or
  source-code refusal.
- No change to how questions, approvals, errors, or command replies are delivered, and no change to
  lifecycle notices such as the archive notice.

## Decisions

### D1. Filter at the Hub, carry the final message on turn-end

The Connector keeps enqueueing every `assistant` event. For a turn/end that already has assistant
text (`notify: false`), it adds `final: { seq, text }` copied from the last assistant text message
of that turn (`assistantTextMessageOfTurn`), while keeping `id`, `turn`, `seq`, and `notify`.
`Hub.deliverEvent` then applies the topic mode:

- `assistant` and `prompt` events: send only when `topic.verbose === true`. In a quiet topic return
  without sending a message and without `ensureTopic`, so quiet intermediate steps create no new
  topic; if a topic already exists and the event carries a changed real title, still run the
  existing quiet title update (`updateTopicTitle`) so title adoption keeps working.
- `turn-end` with `notify: false` (turn had assistant text): when `final.text` is non-empty, send it
  as HTML-split parts through the same item ids as streaming (`message:${nodeId}:${sessionId}:seq:
  ${final.seq}:assistant:${index}`) only if that identity is not already pending in `outbox` or in
  `completedOutboxIds`. This identity-based dedup applies in both modes: a final message already
  queued, streamed, failed, refused, or left uncertain is never repeated, even when the owner runs
  `/quiet` mid-turn or a new leader handles the turn end; a quiet turn whose text was suppressed and
  then switched to `/verbose` before turn-end still delivers its never-streamed final text once. In
  a normal verbose turn the final identity was already streamed, so the turn-end only settles the
  prompt reaction. A missing, empty, or whitespace-only `final` falls back to the established
  generic completion notice instead of silence.
- `turn-end` without `notify: false` keeps the existing fallback notice and its anti-flood window.
- `error` events, interaction cards, command replies, `session-archived`, and `session-created`
  topic creation stay immediate and unchanged. Question and approval cards are enqueued by the
  replicated `interaction.report` command independently of topic mode.

Alternatives considered: moving quiet buffering into the Connector would require replicating
per-topic mode to every node and a second delivery path; deciding only at turn-end without the
outbox identity would duplicate a message after a mid-turn mode switch. Storing final text in Hub
memory would not survive leader change.

### D2. Replicated per-topic mode and commands

`HubTopic.verbose?: boolean` added; absent or `false` means quiet. Topic creation still uses
`topic.bind`, while every later mutation goes through one deterministic `topic.patch` command that
merges only its supplied fields (`title`, `verbose`, `pinnedMessageId`) into the current stored
topic. `/verbose` sets `verbose: true` and `/quiet` sets `verbose: false`; `updateTopicTitle` and
`pinTopicMessage` use the same patch command, so concurrent or reordered proposals cannot overwrite
one another's fields. The router gains one action
`{ kind: 'verbosity', nodeId, sessionId, threadId, verbose }` for a session-topic command addressed
to the owner/bot; `/verbose` and `/quiet` outside a known topiced session are ignored (no prompt, no
mode change) while other commands keep their existing routing. The Hub handles the action by
proposing the topic patch and enqueuing one plain notice in the topic:
`🔊 Verbose streaming enabled ...` / `🔇 Quiet mode enabled ...` (priority 0).

`topic.patch` is a new replicated command: every title refresh, pin update, and verbosity change
produces it. A mixed-version cluster is therefore unsafe until all Hub voters run the new state
machine: an old follower has no handler for the unknown command, so its state machine yields no
state for it and its replica becomes invalid/diverges from the new leader, and an old leader (or a
replayed old `topic.bind` snapshot) can later overwrite the title, verbosity, or pin with stale
values. No capability negotiation exists in the mesh protocol, so the supported
upgrade order is to update followers first and the old leader last (or stop all nodes for a
stop-the-world upgrade), and not let any new node lead or emit a patch until every voter is
upgraded. Owners must not use `/verbose` or `/quiet` before that point; an old leader also admits
those unrecognized commands in a topic as prompts.

### D3. Artifact guidance

- New constant section `dsh-studio:telegram-bridge`, order `150` (after answer-page `140`),
  `interpolate: false`, at most 600 UTF-8 bytes. Text: root-session replies mirror to the user's
  Telegram topic; finished user-facing files (HTML report or page, GIF, screenshot, image, PDF)
  must be sent with `telegram_send_file` before ending the turn, and `present` alone does not send
  files to Telegram.
- Registered from `wireMeshRuntime` through the existing `ctx.inject(['systemPrompt'], ...)`
  pattern and a structural service interface in `surfaces.ts`, so an enabled but unconnected
  joinable node adds no prompt section and the package gains no dependency. The tool registration
  path is unchanged: `telegram_send_file` and its strengthened description exist whenever the tools
  service is available, and the tool still rejects execution without an active runtime. The
  working-principles fallback line is always assembled and explicitly conditional on
  `telegram_send_file` availability.
- The `telegram_send_file` tool description is expanded to name the same artifacts and the
  `present` caveat, keeping the existing refusals, limits, and receipt wording.
- The working-principles `contract.md` gains one conditional line: with `telegram_send_file`, send
  finished HTML reports, GIFs, screenshots, and other user files to Telegram before ending the
  turn. The contract stays under its 1200-byte asset cap (1064 bytes at the current main base; 1197
  bytes with this line) and the prompt/budget tests assert the line.

## Risks / Trade-offs

- [A very long verbose session evicts the assistant item id from the bounded 500-entry
  `completedOutboxIds` before turn-end] -> A turn-end follows its assistant messages closely; the
  bounded history is far larger than one turn's output, and item ids are also deduplicated while
  pending in the outbox.
- [Owner switches to `/quiet` mid-turn after some streamed text] -> Already streamed messages stay,
  the final text is still delivered once unless it was already streamed, and no intermediate text
  is replayed. This dedup path needs an explicit test, not only the verbose turn-end case.
- [Legacy connector events from a mixed-version cluster have no `final`] -> A quiet turn-end without
  `final` sends one generic fallback completion, never silence; no duplicate or malformed message
  is produced.
- [Mixed-version Hub leadership and the new `topic.patch` command] -> Old followers have no handler
  for the unknown `topic.patch` command, so their state machine yields no state and their replica
  becomes invalid/diverges; an old leader ignores `verbose`, streams by default, admits `/verbose`
  or `/quiet` as prompts, and can overwrite title/pin/verbosity through a stale
  full `topic.bind`. Mitigation: document the safe upgrade order (followers first, old leader last,
  or stop the world; no new leader or patch before every voter is upgraded) and the command
  restriction until then. A capability gate or fallback to `topic.bind` for mixed versions is not
  added because the existing mesh protocol has no capability negotiation.
- [Concurrent title refresh, pin update, and `/verbose` proposals] -> Each update is an atomic
  `topic.patch` in the replicated state machine applied to the then-current topic, so apply order
  cannot drop a field; deterministic tests cover both proposal interleavings.
- [Replicated state growth] -> `final.text` duplicates the final assistant message in the Connector
  event queue and the currently unbounded Raft log for that turn; the existing docs already note the
  unbounded log, and the duplicated text is bounded by the assistant output size.
- [Prompt cost of the new section] -> The section is two sentences, at most 600 UTF-8 bytes,
  registered only while a bridge runtime exists; the working-principles contract remains under its
  existing 1200-byte asset cap and 1600-byte registered cap.
- [Joinable node sees the tool description and fallback line but no prompt section] -> The wording
  is conditional on `telegram_send_file` availability and the tool still rejects execution without a
  runtime; only the Telegram-specific prompt section is runtime-gated.
- [Users expecting prompt echoes in quiet mode] -> `/verbose` restores the complete previous
  streaming and echo behaviour per topic, and the confirmation notice tells the owner both
  commands.

## Migration Plan

Existing topics have no `verbose` field and become quiet automatically. No state or profile
migration is required; owners opt in per topic with `/verbose`. Rolling upgrade: `topic.patch` is a
new replicated command sent by title refresh, pin updates, and verbosity changes, so upgrade every
Hub voter before any new node becomes leader or emits a patch — update followers first and the old
leader last, or stop all nodes for a stop-the-world upgrade. Until then an old leader retains its
pre-change streaming and command routing and may overwrite fields with a stale `topic.bind`; do not
use `/verbose` or `/quiet` in a mixed cluster. Rolling back to pre-change code is unsafe after any
`topic.patch` has entered the Raft log: the old state machine has no handler for it and yields no
state, invalidating the replica. A safe rollback requires a stop-the-world restore of pre-change
state/log or a compatibility handler; the extra `verbose` field is harmless only before any
`topic.patch` is committed and the previous code simply restores streaming default then.
