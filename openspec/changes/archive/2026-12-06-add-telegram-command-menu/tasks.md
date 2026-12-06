# Tasks

Single lane: one package, one shared hot file (`packages/plugin-telegram/src/host/bridge.ts`), and
generated `lib/` output; the work is a serial edit-and-verify chain.

## 1. Transport and publication

- [x] 1.1 Add `setMyCommands(commands, chatId)` and the command entry type to `TelegramClient`; verify a client test against the local fake server asserts the exact request body and chat scope, and that a non-`true` result raises a `bad-request` error
- [x] 1.2 Add `BOT_COMMANDS` and a one-shot-per-chat `publishCommands()` to the bridge, extend `BridgeClient` and the shared fake client, and call it fire-and-forget from the verified audience branch; verify a bridge test publishes the four commands once for the configured chat, publishes nothing when the audience is not verified, and maps every published name to the router's action (`/stop` in a linked topic, `/new <idea>` in General) so the menu and the dispatch stay one set
- [x] 1.3 Clear the one-shot key on a non-rate-limited failure, warn once, and record Telegram's retry deadline on a `429`; verify with a fake client that delivery stays enabled and polling is unchanged, a held `setMyCommands` response does not delay the first `getUpdates`, no publication happens before the retry deadline, and the first verification after it publishes the list

## 2. Docs and proof

- [x] 2.1 Document the command menu in `docs/telegram.md` (setup step and behavior list) and verify the documented commands and descriptions match the tested list
- [x] 2.2 Rebuild the package and regenerate the setup vendor tree (`pnpm build`, `pnpm gen`); verify `pnpm gen:check` passes and the committed `lib/` and vendored plugin diff carry only the source changes
- [x] 2.3 Run the narrow suites — `pnpm exec vitest run packages/plugin-telegram/test/telegram-client.test.ts packages/plugin-telegram/test/topics-observer.test.ts packages/plugin-telegram/test/acceptance.test.ts` — and verify the packaged-host acceptance records one `setMyCommands` with the four commands and the chat scope from a throwaway `DSH_HOME`

## Workflow follow-up

- Start the due task and integration reviews, then archive the change once the owner approves it.
- Optional owner check: type `/` in the served group and confirm the menu; the packaged-host acceptance above is the autonomous acceptance, so this is not a gate.
