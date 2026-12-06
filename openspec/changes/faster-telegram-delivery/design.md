# Design

## Context

One `Outbox` per group runs a FIFO pump. Before every job the pump calls `gate()`, which waits for
`nextAllowedAt` and then moves it 3 s forward. `sendMessage`, `sendResolved`, `editMessage`,
`editTopicName`, `typing`, and `reserveSlot` all enqueue through the same pump, so each one reserves
the 3 s slot. `editTopicName` additionally calls `gate()` inside its job, so a rename reserved two
slots.

Telegram's documented group limit is about twenty new messages per minute. Typing actions, topic
renames, and message edits are not new messages and have their own, looser limits. The poll loop
awaits the drain, and command handlers await their outbox sends, so a quiet operation that holds a
message slot delays the next `getUpdates` too.

## Decisions

### D1 - Only messages reserve the 3 s slot

A job carries a `charged` flag. `sendMessage` and `sendResolved` are charged; `editMessage`,
`editTopicName`, `typing`, `reserveSlot`, and `reserveRepairSlot` are not. An uncharged job never
moves `nextAllowedAt`, so it cannot starve a message. The inner `gate()` in the rename job is
removed: the pump no longer charges it.

### D2 - Quiet operations respect only a 429 cooldown

`deferGroup` and `applyFailurePolicy` record a separate `cooldownUntil`. Every job waits out that
deadline; only a charged job also waits and moves `nextAllowedAt`. Every client call rechecks the
cooldown in the same synchronous segment as the request, and the client reports every 429 to the
queue, so a handler that swallows the error still pauses delivery. A rename or typing action that
hits a 429 therefore waits for Telegram's deadline instead of retrying immediately, but an ordinary
message slot does not delay it.

### D3 - Interactive replies jump the queue

`send`, `sendMessage`, and `sendResolved` accept `priority`. A priority job is inserted after the
priority jobs already waiting and before every ordinary job, so interactive replies keep their
arrival order and still precede streamed text. The bridge uses it for command outcomes, the session
panel, `/new` confirmations, and the suspension notice; the question and approval brokers use it
for cards and notices. Streamed assistant text, owner echoes, and history import stay ordinary.
Priority still takes one charged slot, so the group limit holds. A reply can now appear above
assistant text that was queued before it; the transcript reflects the interaction order, not the
event order.

## Alternatives

- Lower the message interval or raise the group limit. Rejected: Telegram returns 429 and a ban
  window; the cap is not ours to change.
- Give command replies a separate exempt budget. Rejected: they are messages and count against the
  same limit.
- Move polling off the drain instead of fixing the queue. Rejected as the first step: the staging
  cursor and replay guarantees are more delicate than the queue change; with quiet operations off
  the budget the drain returns after at most one message slot.

## Risks

- Reordering interactive replies above queued assistant text is visible. The spec now states it.
- A burst of quiet edits can still hit Telegram's edit limit; the existing rename retry keeps the
  latest name and honors `retry_after`.
- `state.save` writes synchronously per event, but measurements put it at milliseconds, not
  seconds; it stays unchanged.
