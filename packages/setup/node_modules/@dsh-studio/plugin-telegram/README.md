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
joint consensus. With quorum, the active Raft leader with a renewable lease is the Telegram
consumer. A one-voter cluster runs directly. At every voter count, after the configured timeout
(default five minutes) without an active quorum leader, reachable voters select one emergency Hub
owner per connected component by fixed roster priority with node-id tie-break; a single available
voter selects itself and lower-priority reachable voters yield before serving. Without an owner,
work waits. An emergency Hub opens no public inbound listener or webhook.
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

| Key              | Default       | Meaning                                                                                                      |
| ---------------- | ------------- | ------------------------------------------------------------------------------------------------------------ |
| `enabled`        | omitted       | Optional switch; omit it. The setup enables the row, and an explicit `false` keeps the plugin inert          |
| `token`          | —             | Bot token from @BotFather; machine-local                                                                     |
| `ownerId`        | —             | Numeric Telegram user id of the only human member                                                            |
| `chatId`         | —             | Numeric private forum group id (negative)                                                                    |
| `instanceId`     | computer name | Machine-local node name, 1–64 letters, digits, `.`, `_`, or `-`; derived from the computer name when omitted |
| `pollTimeoutSec` | `30`          | `getUpdates` long-poll timeout, capped at 60; the mesh hub uses at most 10                                   |
| `approvalWaitMs` | `120000`      | Bounded approval wait before the fail-closed outcome; clamped to 2147483647 ms                               |
| `questionTtlMs`  | `900000`      | How long an actionable question message stays answerable; clamped to 2147483647 ms                           |
| `mesh`           | automatic     | Omit for automatic LAN mesh; an object selects static certificate mesh                                       |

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
valid lease (or the emergency Hub owner after the quorum-absence timeout) polls Telegram and sends
messages. Emergency ownership keeps full Bridge behavior — commands, questions, approvals, topics,
notifications, history, rate-limited delivery, audience checks and `telegram_send_file` — through a
durable local journal that stores received updates before advancing the offset and restores after
reload/crash. The journal replays into Raft in deterministic identity order before normal ownership
resumes without overwriting unconfirmed work. Notification retries with an unknown outcome may
duplicate; commands execute once at their target-session PC and are never blindly re-executed or
migrated, and questions/approvals resolve once.

Connector events and delivery receipts are copied asynchronously over authenticated mesh to trusted
peers using stable event/part/receipt identifiers and merged by identifier. A replacement owner can
deliver only events whose durable copy reached an available trusted peer; an uncopied last event may
be lost, and already-confirmed delivery receipts suppress duplicate retries. Queue bounds and durable
write failures are reported explicitly instead of claiming durable storage.

During a network partition each isolated connected component can have its own emergency Hub, so two
Hubs may poll one bot token. This can cause Telegram `getUpdates` `409 Conflict` responses (the Hub
backs off without consuming updates), duplicate notifications, unavailable updates, duplicate topics
and divergent interactions. Returning Hubs check for a newer/current owner and yield before polling
or sending; reconciliation selects one authoritative topic binding deterministically (committed
binding first, otherwise journal priority/node-id tie-break), marks others superseded, rejects
inbound text in superseded topics and routes no new sends there. Returning yield cannot undo
concurrent partition actions; strict single-owner safety under partition requires an external arbiter
or gateway, which is not claimed. A leader change fences in-flight calls and leaves old `sending`
items marked unknown in `/inbox` instead of resending them. The security model, profile override,
firewall ports, shared-token limits, failover, and the unbounded Raft log live in `src/host/`.
