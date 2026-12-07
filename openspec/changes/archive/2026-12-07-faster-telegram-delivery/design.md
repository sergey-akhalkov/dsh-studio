# Design

## Context

One `Outbox` per group runs a FIFO pump. Before every job the pump calls `gate()`, which waits for
the group deadlines. `sendMessage`, `sendResolved`, `editMessage`, `editTopicName`, `typing`, and
`runCreate` all enqueue through the same pump, so a quiet operation used to reserve the same 3 s
message slot. `editTopicName` additionally called `gate()` inside its job, so a rename reserved two
slots.

Telegram's documented group limit is about twenty new messages per minute. Typing actions, topic
renames, and message edits are not new messages and have their own, looser limits. The poll loop
awaits the drain, and command handlers await their outbox sends, so a quiet operation that holds a
message slot delays the next `getUpdates` too.

## Decisions

### D1 - Only messages reserve the 3 s slot

A job carries a `charged` flag. `sendMessage` and `sendResolved` are charged; `editMessage`,
`editTopicName`, `typing`, and `runCreate` are not. An uncharged job never moves `nextAllowedAt`, so
it cannot starve a message. A charged job reserves its slot inside the send guard, after every
permission check and immediately before the request, so a refused send never holds a slot.
`runCreate` starts the topic request inside its queued turn: an ordinary creation takes the FIFO
turn, a repair already inside a job starts in place, and both wait an active `retry_after`. Only the
request start is serialized, so a slow response does not block the queue.

### D2 - Quiet operations respect only a 429 cooldown

`deferGroup` and `applyFailurePolicy` record a separate `cooldownUntil`. Every queued request
rechecks that deadline through `whenAllowed` in the same synchronous segment as the request, then
runs its guard (audience gate, binding generation, actionable-copy currency, topic mapping) and
starts the call. A 429 from any call, including one the client reports from a direct call outside
the queue, pauses the queue. A direct call itself does not wait its turn; a callback answer can
still start during a cooldown, and the queue pauses afterward when the client reports the 429. A
rename or typing action that hits a 429 waits for Telegram's deadline instead of retrying
immediately, but an ordinary message slot does not delay it.

### D3 - Interactive replies jump the queue

`send`, `sendMessage`, and `sendResolved` accept `priority`. A priority job is inserted after the
priority jobs already waiting and before every ordinary job, so interactive replies keep their
arrival order and still precede streamed text. The bridge uses it for command outcomes, the session
panel, `/new` confirmations, and the suspension notice; the question and approval brokers use it
for cards and notices. Streamed assistant text, owner echoes, and history import stay ordinary.
Priority still takes one charged slot, so the group limit holds. A reply can appear above assistant
text queued before it; the transcript reflects the interaction order, not the event order. A job
already dispatched keeps its reserved slot, so a reply that arrives during that slot takes the next
free one.

## Alternatives

- Lower the message interval or raise the group limit. Rejected: Telegram returns 429 and a ban
  window; the cap is not ours to change.
- Give command replies a separate exempt budget. Rejected: they are messages and count against the
  same limit.
- Move polling off the drain instead of fixing the queue. Rejected as the first step: the staging
  cursor and replay guarantees are more delicate than the queue change. The drain still awaits one
  slot per queued reply, so a page with several panels delays the next `getUpdates` by that many
  slots; with quiet operations off the budget a page without replies drains immediately.

## Risk posture

- Deployment stays the machine-local single-bot forum bridge: one owner, one private group, one
  instance id. No new endpoint, credential, or listener is added.
- Delivery loss stays explicit: an unknown send outcome is never replayed automatically, a partial
  multipart send keeps only its accepted prefix, and a refused reply is logged once. This change
  does not add or relax any replay path.
- No new data is exposed: message text, threads, and state stay in the existing store; the only new
  state is an in-memory cooldown deadline.
- Residual P1s are acceptable for this change: a reply can still wait the slot held by an already
  dispatched multipart message, and a direct client call outside the queue can start during a
  cooldown until its own 429 pauses the queue.

## Risks

- Reordering interactive replies above queued assistant text is visible. The spec now states it.
- A burst of quiet edits can still hit Telegram's edit limit; the existing rename retry keeps the
  latest name and honors `retry_after`.
- `state.save` writes synchronously per event, but measurements put it at milliseconds, not
  seconds; it stays unchanged.
