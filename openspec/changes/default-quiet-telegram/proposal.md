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
  carrying the turn's final assistant text (or the existing fallback notice for a turn without text).
  Question and approval cards, session errors, command replies, and lifecycle notices stay immediate.
- Add `/verbose` and `/quiet` inside a session topic. `/verbose` restores the current streaming
  behaviour (every assistant message plus the quoted GUI prompt echo); `/quiet` returns to the
  default. The choice is stored per topic in replicated Hub state, is never admitted as a session
  prompt, and survives a leader change or restart.
- Carry the turn's final assistant message on the connector's turn-end event so the Hub can deliver
  exactly one quiet completion and never repeat a message that was already streamed in verbose mode.
- Advertise artifact delivery to agents while the bridge runtime is active: a short Telegram prompt
  section plus a stronger `telegram_send_file` description, and one line in the always-on
  working-principles fallback contract, all instructing the agent to send finished HTML reports,
  GIFs, screenshots and other user-facing files to the session's Telegram topic before ending the
  turn.

## Capabilities

### New Capabilities

- None.

### Modified Capabilities

- `telegram-bridge`: default quiet delivery, per-topic `/verbose` and `/quiet` control persisted in
  Hub state, quiet-safe final completion identity, and agent guidance for sharing finished artifacts
  to Telegram.

## Impact

- Package sources: `packages/plugin-telegram/src/host/mesh/{protocol,connector,hub-router,hub}.ts`,
  `packages/plugin-telegram/src/host/{index,file-share-tool,surfaces}.ts`, and
  `packages/plugin-working-principles/assets/working-principles/contract.md`.
- Tests: Telegram mesh router, Hub, connector, artifact tool and plugin startup coverage; working
  principles prompt and budget assertions.
- Docs and generated output: Telegram guide, plugin README and locale, `docs/principles.md`,
  `docs/plugins.md`, rebuilt `lib/**` and regenerated setup bundle outputs.
- Limitations: flight-mode and error notices are not reclassified; only root sessions receive topics.
  A turn whose final assistant message was already streamed in verbose mode is not repeated if the
  topic is switched to `/quiet` before the turn ends because the completion reuses the assistant
  outbox identity.
