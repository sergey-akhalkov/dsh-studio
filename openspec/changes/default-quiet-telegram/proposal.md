# Proposal

## Why

Telegram session topics stream every assistant message and every GUI prompt echo, so a working turn
produces a notification for each intermediate step instead of interrupting the owner only when the
turn ends or when their input is required. At the same time, finished HTML reports and GIFs produced
in a session do not reach Telegram: the bridge registers `telegram_send_file`, but no instruction
tells the agent that the session is mirrored to Telegram or that `present` does not deliver a file to
Telegram.

## What Changes

- Make completion-only delivery the default for every session topic. Intermediate assistant text and
  direct GUI prompt echoes are not sent; at turn end the topic receives one formatted completion
  carrying the turn's final assistant text (or the existing fallback completion for a turn without
  text or a legacy silent turn-end). Question and approval cards, session errors, command replies,
  and session lifecycle notices stay immediate.
- Add `/verbose` and `/quiet` inside a session topic. `/verbose` restores the current streaming
  behaviour (every assistant message plus the quoted GUI prompt echo); `/quiet` returns to the
  default. The choice is stored per topic in replicated Hub state, is never admitted as a session
  prompt, and survives a leader change, restart, or title refresh.
- Carry the turn's final assistant message on the connector's turn-end event so the Hub can deliver
  exactly one quiet completion, deliver a never-streamed final text once even if the topic is
  switched to `/verbose` before turn-end, and never repeat an assistant identity that was already
  queued, streamed, failed, refused, or left uncertain.
- Advertise artifact delivery to agents: while the bridge runtime is active, register a short
  Telegram prompt section telling the agent to send finished HTML reports or pages, GIFs,
  screenshots, images, and PDFs with `telegram_send_file` before ending the turn because `present`
  alone does not deliver files to Telegram. Strengthen the `telegram_send_file` tool description
  (present whenever the tool is registered) with the same artifact list and caveat, and add one
  conditionally phrased equivalent rule to the always-on working-principles fallback contract.

## Capabilities

### New Capabilities

- None.

### Modified Capabilities

- `telegram-bridge`: default quiet delivery, per-topic `/verbose` and `/quiet` control persisted in
  Hub state, quiet-safe final completion identity, and agent guidance for sharing finished artifacts
  to Telegram.

## Impact

- Package sources:
  `packages/plugin-telegram/src/host/mesh/{protocol,model,connector,hub-router,hub}.ts`,
  `packages/plugin-telegram/src/host/{index,file-share-tool,surfaces}.ts`, and
  `packages/plugin-working-principles/assets/working-principles/contract.md`.
- Tests: Telegram mesh router, Hub, connector, artifact tool and plugin startup coverage; working
  principles prompt and budget assertions.
- Docs and generated output: plugin README and locale, the root `README.md` Telegram row, rebuilt
  `lib/**` and regenerated setup bundle outputs. The merged main base removed the root `docs/`
  folder under its code-first policy, so this change drops its former edits there and keeps
  behavior documented in source, tests, and the plugin README.
- Rolling-upgrade limitation: the new replicated `topic.patch` command is emitted by title refresh,
  pin updates, and `/verbose` or `/quiet`, so every Hub voter must be upgraded before any new node
  leads or patches (update followers first and the old leader last, or stop the world). Old
  followers do not recognize the command (their state machine yields no state, corrupting the
  replica); an old leader keeps streaming by default, admits an unrecognized `/verbose` or `/quiet`
  in a session topic as a prompt, and may overwrite fields through a stale `topic.bind`. A legacy
  connector's silent turn-end without final text falls back to the generic completion notice.
- Other limitations: quiet mode does not reclassify or drop errors or lifecycle notices; only root
  sessions receive topics. A turn whose final assistant message was already streamed in verbose mode
  is not repeated if the topic is switched to `/quiet` before the turn ends because the completion
  reuses the assistant outbox identity. The final assistant text is duplicated in the durable
  connector event and Raft log for that turn, which accepts the existing unbounded-log limitation.
