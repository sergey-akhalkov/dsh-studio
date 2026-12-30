# @dsh-studio/plugin-telegram

Telegram mesh for DeepSeek Harness: one private forum group with a topic per root session, quiet
completion-only delivery by default with per-topic `/verbose` streaming and `/quiet`, assistant
messages rendered as Telegram HTML, a quoted echo of each direct GUI prompt in verbose topics,
questions and approvals with inline keyboards, `/machines`, `/sessions`, `/new` with a
machine/workspace/preset picker, `/stop`, `/inbox`, inbound voice transcription and file
attachments, outbound artifact sharing with `telegram_send_file`, and automatic LAN enrollment with
Raft failover.

Host-only. The setup enables the row: a profile patch with a token, owner id and group id starts
automatic LAN mesh; without Telegram credentials an enabled plugin only advertises itself as
joinable on the LAN until the owner adds it from a configured Hub. The former single-Host local
bridge (`mesh: false`) was removed; profiles with that flag are inert until it is removed.

In the Harness **Plugins** page open `dsh-studio` → **Components** → **Telegram bridge** →
**Configure** to edit the bot token (write-only), owner id, chat id and optional instance id in a
native settings page; saving uses the profile configuration editor and restarts the plugin.

The default **automatic LAN mesh** runs every Host as a Connector + Raft voter + standby Hub. One
configured Hub discovers enabled PCs on the LAN and offers them in Telegram; selected PCs receive the
bot token, owner/chat ids and cluster roster encrypted and join as full Hub candidates through Raft
joint consensus. While a Raft quorum exists, one elected leader with a renewable lease is the only
Telegram consumer; at every voter count an emergency Hub takes over after the configured timeout
without an active quorum leader, as described under **Emergency Hub ownership** below.
Topics are quiet by default: a completed turn sends one completion with its final assistant reply
rendered as Telegram HTML, while intermediate assistant text and GUI prompt echoes stay suppressed.
`/verbose` in a topic restores constant streaming and the quoted `You:` echo of direct GUI prompts
(prompts admitted from Telegram are never echoed). The mesh commands, firewall ports, enrollment
security, failover and limits live in `src/host/`. An explicit `mesh` object
keeps the advanced static mutual-TLS mode (`node scripts/telegram-mesh-cluster.ts init` and
`install.ps1 -TelegramMeshBundle`).

## Requirements

- A bot from [@BotFather](https://t.me/BotFather) and its token.
- One **private** forum group whose only human member is the owner, with the bot added as an
  administrator that has the **Manage Topics** right. No privacy-mode change is needed for an
  administrator bot.
- The owner's numeric user id and the group's numeric chat id (negative for a supergroup).
- One configured PC enters those values. Added PCs need only the setup and an enabled plugin; the
  Hub delivers the credentials after the owner selects them in Telegram.
- A machine-local instance id: 1–64 letters, digits, `.`, `_`, or `-`; it defaults to the computer
  name.
- **Voice Input** (`@deepseek-ai/dsh-experimental-voice-input-bundle`): the built-in speech service
  transcribes Telegram voice notes. The automatic provider order uses DeepSeek cloud recognition
  when a DeepSeek account or API key is configured. The installer selects this optional bundle.
- DSH's file-upload service (`fileUploads`, mounted by the shipped Web app) for generic file
  attachments; images use the ordinary inline prompt image path.

The served group must stay invite-only. Session text leaves the machine to Telegram; a member who
joins a forum group can read existing history, and Telegram cannot retroactively hide it in forum
mode. The bridge reports an extra member and suspends delivery, but it cannot revoke history already
read. The token, owner id, and chat id are machine-local secrets and must never be committed or
logged; the instance id is a non-secret name.

## Enable

Use **Plugins → dsh-studio → Components → Telegram bridge → Configure** on one Hub PC, or put the
values in its profile's `cordis.patch.yml`:

```yaml
- id: dsh-studio-telegram
  disabled: false
  config:
    token: "<bot token from @BotFather>"
    ownerId: 123456789
    chatId: -1001234567890
    instanceId: "desk" # optional; defaults to the computer name
```

A configuration patch replaces the whole config object, so restate any option you change. The
automatic mesh binds the configured owner and chat after the audience check. On other PCs install
the setup, enable the Telegram plugin, and leave the token empty; select the discovered PC from the
Hub in Telegram. Old `.dsh-setup-telegram.json` local-bridge state is unused; mesh state lives under
`telegram-mesh/`. An explicit `mesh` object selects static certificate mesh instead.

## Configuration

| Key                 | Default       | Meaning                                                                                                                |
| ------------------- | ------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `enabled`           | omitted       | Optional switch; omit it. The setup enables the row, and an explicit `false` keeps the plugin inert                    |
| `token`             | —             | Bot token from @BotFather; machine-local                                                                               |
| `ownerId`           | —             | Numeric Telegram user id of the only human member                                                                      |
| `chatId`            | —             | Numeric private forum group id (negative)                                                                              |
| `instanceId`        | computer name | Machine-local node name, 1–64 letters, digits, `.`, `_`, or `-`; derived from the computer name when omitted           |
| `pollTimeoutSec`    | `30`          | `getUpdates` long-poll timeout, capped at 60; the mesh hub uses at most 10                                             |
| `approvalWaitMs`    | `120000`      | Bounded approval wait before the fail-closed outcome; clamped to 2147483647 ms                                         |
| `questionTtlMs`     | `900000`      | How long an actionable question message stays answerable; clamped to 2147483647 ms                                     |
| `failoverTimeoutMs` | `300000`      | Quorum-absence timeout before emergency Hub ownership; also accepted as `mesh.failoverTimeoutMs` in static mesh config |
| `mesh`              | automatic     | Omit for automatic LAN mesh; an object selects static certificate mesh                                                 |

Without a token, owner id, or chat id an enabled plugin makes no Telegram request: it advertises
itself as joinable on the LAN. `mesh: false` is rejected as a removed mode.

## Behavior

One topic per root session (subagents and fork children get none), truncated to Telegram's
128-character limit. Delivery is quiet by default: intermediate assistant text and direct GUI
prompt echoes are not sent while a turn runs, and when the turn ends the topic receives one
completion with the turn's final assistant text rendered as Telegram HTML (supported Markdown
subset, ordered splitting, plain-text fallback when Telegram rejects entities) or the existing
no-text fallback. Question and approval cards, session errors, command replies, and lifecycle
notices remain immediate. A completed turn does not repeat an assistant message already delivered,
including one streamed before the topic returned to quiet. Questions and approvals offer inline
keyboards; the first substantive answer from Telegram or the Web GUI wins.

`/verbose` in a session topic restores constant streaming: every assistant message is sent as it
arrives and each direct GUI prompt is echoed once as a quoted `You:` message. `/quiet` returns the
topic to completion-only delivery. The mode is stored per topic in replicated Hub state, survives
leader changes, restarts, and title refreshes, and never affects another topic. Neither command is
admitted as a session prompt; outside a session topic they are ignored. Topic updates, including
title refreshes and pins, use the new replicated `topic.patch` command, so upgrade every Hub voter
before any new node becomes leader or emits a patch: update followers first and the old leader
last, or stop all nodes for a stop-the-world upgrade. Old followers do not recognize `topic.patch`;
their state machine yields no state for the unknown command, corrupting the replica. An old leader
may overwrite fields through a stale `topic.bind`, keeps streaming by default, and may treat an
unrecognized command in a topic as a prompt. Do not use `/verbose` or `/quiet` in a mixed cluster.

Topic text is admitted through `sessionController.prompt` and deduplicated by a stable request id;
`/stop` cancels only the current turn. `/machines` and `/sessions` list cluster nodes and root
sessions, `/new` starts a session through the machine/workspace/preset picker, and `/inbox` lists
unresolved requests and unknown delivery outcomes.

## Files and voice

Send a voice note, photo, GIF, audio/video file, or document in a session topic and the owning machine
admits it as one normal user prompt. A voice note is decoded from OGG/Opus to 16 kHz mono PCM16 WAV
and transcribed by the Host's built-in `speechToText` provider; its transcript is queued like typed
text. Images are attached inline, other files are stored through DSH file uploads, and captions
become prompt text. Downloads are limited by the Bot API to 20 MiB and voice recordings to 120
seconds; a refused or failed attachment returns a notice and queues nothing. Media outside a
session topic is refused, and album items arrive as separate prompts.

The agent shares a finished local file with the `telegram_send_file` tool:

```json
{ "file_path": "out/demo.gif", "caption": "Preview" }
```

Relative paths resolve against the session working directory. GIFs use `sendAnimation`, other
files use `sendDocument`, and the upload limit is 50 MiB. Source-code files (by extension) and
obvious credential files are refused. File bytes are sent in bounded chunks to the active Hub and
then only through its ownership-lease gate, including when an emergency Hub holds the lease. A
transfer whose ownership changes mid-stream does not complete, sends no partial file and reports
failure; file bytes are not written to Raft or retried automatically after an unknown outcome.

While the bridge runtime is active, the plugin registers an always-on `dsh-studio:telegram-bridge`
prompt section telling agents that replies mirror to the session's Telegram topic and to send
finished HTML reports or pages, GIFs, screenshots, images, and PDFs with `telegram_send_file`
before ending the turn, because `present` alone does not deliver files to Telegram. The tool
description carries the same artifact list and caveat, and the always-on working-principles
fallback contract includes one equivalent rule conditioned on `telegram_send_file` availability.
An enabled joinable node without a wired runtime registers no Telegram prompt section.

In a verbose topic, each direct owner prompt typed in the GUI is echoed once into its root session's
topic as one new Telegram HTML message, `<blockquote>You: <escaped text></blockquote>`, with the
`You:` label added by the bridge and owner Markdown or literal HTML kept literal. The echo arrives
before the assistant reply it produced. A quiet topic (the default) sends no GUI prompt echo and
receives only the turn's final completion. Telegram-admitted prompts (including a `/new` idea),
commands, question replies, subagent and fork sessions, and archived topics are not echoed. An
oversized echo is trimmed to the message budget with its blockquote closed.

All cluster nodes run a Connector, a Raft voter, and a standby Hub; only the elected leader with a
valid lease polls Telegram and sends messages. Incoming Telegram pages and outgoing sends are
recorded in Raft. A leader change fenced in-flight calls and leaves old `sending` items marked
unknown in `/inbox` instead of resending them. The security model, profile override, firewall ports,
shared-token limits, failover, and the unbounded Raft log live in `src/host/`.

## Emergency Hub ownership

The Telegram Hub follows the shared capability-failover policy in `@dsh-studio/mesh-core`
(`telegram-hub` capability):

- While a Raft quorum exists, the active Raft leader owns the Hub. One voter runs directly without
  waiting for a peer. Multi-voter voters start a quorum-absence timer at startup or when an active
  quorum leader disappears; only authenticated contact with an active quorum leader cancels it, and
  peer contact never resets the timer.
- After `failoverTimeoutMs` (default five minutes) without an active quorum leader, emergency
  ownership is enabled at every voter count. Reachable permitted voters select one emergency owner
  by fixed roster priority with node-id tie-break; lower-priority reachable voters yield before
  serving, a single available voter selects itself, and a connected minority still activates after
  the timeout. A leader that loses quorum stops control-plane authority immediately and waits the
  full timeout before emergency activation.
- Emergency ownership is capability-scoped: it is the limited `cluster-mesh` exception for the
  Telegram Hub and grants no membership, trust, owner-proof, orchestration or Raft control-plane
  authority. Raft election, majority quorum, lease fencing and control-plane mutations remain
  unchanged and strict. The Hub opens no public inbound Telegram webhook or HTTP listener; polling
  is outbound only. Connector `hub.*` RPCs route to the current capability owner over the existing
  authenticated mesh.
- A node returning after an absence longer than the timeout checks known peers and the current Hub
  owner before calling `getUpdates` or sending anything. If a newer or current owner exists it
  becomes a follower, synchronizes durable state and remains unable to poll or send until normal
  ownership rules select it again. Absence uses persisted wall-clock time, so a reboot does not
  reset it.

### Durable emergency journal

Emergency Hub work is staged in an atomically written local journal under the mesh state directory
(`hub-emergency-<nodeId>.json`). The effective Hub state is the locally applied Raft state plus an
ordered overlay of journal commands reduced deterministically. The journal records received
Telegram updates and the confirmed offset (updates are persisted before the offset advances),
accepted Connector events, outbound items and outcomes, topics and superseded topic records,
interactions, actions, drafts, attention and all Hub commands. A crash restores the same overlay
and pending work.

Notifications whose external outcome is unknown are retried after reload and may be delivered more
than once; staged commands are not re-executed blindly because target-session PCs execute commands
idempotently by stable request id and return the recorded outcome (or keep the command pending when
the target PC is offline). When quorum returns or another owner appears, the emergency owner stops
Telegram I/O and replays its staged journal into Raft in deterministic identity/sequence order
before normal ownership resumes, without overwriting unconfirmed work. A journal record keeps a
durable copy acknowledgement (`forwarded` to another emergency owner) separate from Raft-applied
confirmation; the local branch stays applied until Raft application/base-state sync confirms it.
A receiver stops Telegram I/O behind a reconciliation barrier while replaying a foreign journal,
including after a replay error until a re-transfer completes; overlapping replays are serialized so
the barrier clears only after the whole reconciliation finishes. The journal persists one
reconciliation identity across replay errors, retries and restarts so candidates confirmed in the
same recovery still compete by priority while bindings confirmed in an earlier period stay ahead.
Durable journal write failures are reported explicitly instead of advancing state.

### Topics across partitions

Saved topic bindings are reused. A missing topic is persisted as `creating` before Telegram topic
creation and as `active` with its thread id afterwards; an unknown creation outcome is recorded as
`unknown` and is never retried blindly. There is no General-topic fallback: when no owner exists or
a topic cannot be bound, notifications and commands wait instead of posting to General.

Concurrent emergency Hubs in isolated partitions may create duplicate topics for one root session.
Reconciliation selects one deterministic authoritative binding: an existing committed binding wins;
otherwise journal replay priority (fixed roster priority) with node-id tie-break decides. Superseded
bindings remain visible as non-authoritative recovery records, receive no future messages, and
inbound text in them is rejected with a notice directing the owner to the authoritative topic.

### Event and delivery-receipt recovery

Each Connector also persists a bounded durable copy of its events and delivery receipts in
`event-recovery-<nodeId>.json`. Events, outbound message parts and receipts have stable identifiers
and are copied asynchronously over the authenticated mesh to trusted peers while reachable; copies
merge strictly by identifier rather than by whole-state replacement. An event is retained until
delivery is confirmed or a terminal outcome is recorded. A replacement owner delivers only events
whose durable copy reached an available trusted peer (including its own durable store), and a
receipt prevents a later owner from sending the same notification again. Commands never migrate:
they stay owned by the target-session PC and return pending/unavailable when it is offline.

Queue bounds and write failures are explicit. The local Connector event queue is capped at 2000
entries with a declared `drop-oldest` policy and logs an overflow warning; the recovery store is
bounded (default 2000 events) with a declared `reject-newest` policy, reports overflow and durable
write failures through `emergencyStatus()` / `recoveryStatus()` and logs them instead of claiming
durable storage. Completed event payloads and parts are released once a receipt resolves them;
only compact completed identifiers and receipts remain so capacity is reusable and merges cannot
resurrect a released event.

### Partition limitation and Telegram conflicts

During a network partition each isolated connected component can run its own emergency Hub, so two
Hubs can poll the same bot token. This can cause `getUpdates` `409 Conflict` responses (the Hub
backs off and consumes no updates while exposing the conflict state), duplicate notifications, lost
updates, duplicate topics and divergent interactions. Returning-node yield resolves authority only
after reconnection and cannot undo concurrent external effects. Strict single-consumer safety under
every partition requires an external arbiter or a single external Telegram gateway, which this
capability does not claim.

`telegram_send_file` works under the emergency ownership lease: file bytes still stream in bounded
chunks and are sent only under the active ownership lease, never stored in Raft or the outbox. An
ownership change during transfer fails the tool cleanly with no partial file and no retry.
