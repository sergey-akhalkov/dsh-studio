# Design

## Context

See `proposal.md` — Why. The bridge already talks to Telegram through `TelegramClient`, whose
private `call()` owns the request shape, timeouts, token redaction, and error mapping
(`unauthorized`, `forbidden`, `conflict`, `rate-limited`, `server`, `bad-request`, `network`). The
bridge's `checkAudience()` is the single verification point: it proves the binding, the configured
instance and chat, the two-member count, the owner's membership, and the bot's administrator status,
then enables delivery. The served commands are fixed in `router.ts`; no other code registers a
Telegram command list today.

## Goals / Non-Goals

**Goals:**

- One small transport method and one publication hook, reusing the existing client and gate.
- Publication is invisible to delivery: never awaited by the gate, never changes state, never
  emits a group message.
- A static list that cannot silently drift from the commands the router serves.

**Non-Goals:**

- No command parser, handler, alias, or description config change.
- No private-chat, bot-profile, or menu-button surface.
- No durable publication state; Telegram stores the accepted list.

## Decisions

- **Transport method on `TelegramClient`.** `setMyCommands(commands, chatId)` posts
  `{commands, scope: {type: 'chat', chat_id}}` through `call()`. Chosen over raw `fetch` so the
  existing error mapping and token redaction apply. The chat scope is chosen over the default or
  `all_group_chats` scope so the menu exists only in the served group.
- **Hook at the verified branch of `checkAudience()`.** That branch is the only place where the
  security gate passes, so publication can never precede the audience proof. Chosen over plugin
  apply (talks to the group before verification) and over a bot-creation/manual step (unverifiable
  and not reproducible).
- **Fire-and-forget.** The hook calls `void this.publishCommands()`; a slow or failing request can
  never delay delivery, archive reconciliation, or the poll loop. The method swallows errors into
  one warning, so no caller needs a new failure path. The test holds the response to prove the
  first `getUpdates` starts while the publication is still pending.
- **Rate-limit deadline for publication.** A `429` rejection carries `retryAfterMs`; the bridge
  records the menu's own next-allowed time and skips publication until it passes, so an early
  audience verification cannot violate Telegram's deadline. Chosen over a generic backoff because
  Telegram's value is authoritative; the existing client error mapping supplies it.
- **One publication per chat per bridge instance.** A `publishedCommandsFor` key is claimed before
  the request, which prevents concurrent verification passes from double-publishing, and cleared on
  failure, which lets the next successful verification retry. Chosen over a durable flag (more
  state for derived data) and over republishing on every verification (needless API traffic).
- **Static list in the bridge module.** `BOT_COMMANDS` is the one source for the menu, and a bridge
  test pins its entries to the router's commands. Chosen over a config option: the bridge serves a
  fixed command set, and a configurable list could contradict the parser.

## Risks / Trade-offs

- **List drift** (a new router command without a menu entry) → a bridge test pins the published
  list; a future command change must update it.
- **Telegram rejects the chat scope** (bot no longer a member, chat deleted) → the audience check
  already fails first and keeps delivery closed; a publication failure only warns.
- **A failed publication is not retried until the next verification** → verifications run at start,
  after rebind, and on suspension lift, so the retry is natural; a permanent failure simply leaves
  the previous Telegram-side list in place. A rate-limited rejection waits for Telegram's
  `retry_after` before the next attempt, so an early verification does not break the deadline.
- **One extra API call outside the group rate budget** → publication is at most one request per
  chat per bridge instance; a 429 is mapped by the existing client and swallowed as a warning.
- **No publication at all for a fresh bridge before `/start`** → the owner still needs `/start` in
  the configured group to bind; the menu appears once that first verification succeeds.

## Risk posture

The publication carries only the four static command names and their fixed descriptions; it never
carries session text, prompts, answers, tokens, or identifiers beyond the configured chat scope. The
menu persists on Telegram's side: after a rebind from chat A to chat B the bridge publishes to B and
the last accepted list remains visible in A. That stale list is limited to command names and
descriptions, the bridge no longer serves A, and the owner can remove the bot from A or clear the
list through BotFather; this is accepted as P1, not blocking. A downgrade leaves the accepted list
in place and is harmless. The supported envelope is one bot, one group, and one instance; a second
poller or a shared token is the existing deployment error and is unrelated to the menu. Within that
envelope the change accepts P1 findings and no P0: publication cannot expose content or bypass the
audience gate.

## Migration Plan

No migration: no config, state, or wire change beyond the additional Bot API method. A downgrade
removes the call and leaves Telegram's accepted list in place; the next upgrade republishes on the
next verified start.
