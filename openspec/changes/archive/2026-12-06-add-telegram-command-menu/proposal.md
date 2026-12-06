# Proposal

## Why

Telegram shows no command list for the bridge, so the owner has to remember the four commands and
their exact spelling, and a member cannot discover them at all. The commands are already served;
only their publication to Telegram is missing.

## What Changes

- Publish the bridge's command list — `start`, `sessions`, `stop`, `new` — with one short
  description per command, scoped to the served group's chat, after the audience gate verifies.
- Add the `setMyCommands` transport call and a bridge-side publication that runs once per chat per
  bridge instance and retries at the next successful verification after a failure.
- Keep publication best-effort: it never blocks, delays, or closes delivery, and it adds no config,
  state field, or command handler.

## Capabilities

### New Capabilities

- None.

### Modified Capabilities

- `telegram-bridge`: the bridge publishes its command list to Telegram for the served group.

## Impact

- `packages/plugin-telegram/src/host/telegram-client.ts`: the `setMyCommands` transport method.
- `packages/plugin-telegram/src/host/bridge.ts`: the static command list and the verified-audience
  publication hook.
- Telegram bridge tests and the shared fake client; `docs/telegram.md` gains the command-menu
  behavior. No new dependency, configuration option, or durable state.
