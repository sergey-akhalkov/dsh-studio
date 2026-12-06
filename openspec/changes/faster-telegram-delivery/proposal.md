# Proposal

## Why

The outbox charges every queued operation the same 3 s group slot. Typing actions, topic renames,
and message edits are not messages, yet they consume the budget meant to keep new messages inside
Telegram's group limit of about twenty per minute. A single turn therefore spends about fifteen
seconds of queue: typing at the start, two topic markers, the assistant text, and the completion.
Typing alone can take twelve of the twenty slots per minute, so assistant text is starved. Command
replies wait behind that backlog, and the poll loop awaits the drain that sends them.

## What Changes

- Charge the 3 s group budget only to new messages. Typing, topic renames, message edits, and topic
  creation pass without reserving a message slot. They still respect an explicit `retry_after`
  cooldown, so a 429 pauses every operation.
- Give interactive replies queue priority: command outcomes, the session panel, `/new`
  confirmations, question and approval cards, and question notices jump ahead of streamed assistant
  text. They still consume one message slot.
- Keep one FIFO queue per group and the existing trimming, multipart, suspension, and retry rules.
- No new configuration key and no change to the 3 s message interval.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `telegram-bridge`: the rate-limited delivery requirement now separates the message budget from
  quiet operations and states the interactive priority.

## Impact

- `packages/plugin-telegram/src/host/outbox.ts`, `bridge.ts`, `questions.ts`, `approvals.ts`.
- `packages/plugin-telegram/test/outbox.test.ts` and any timing assertion that assumed a quiet
  operation reserves a message slot.
- `docs/telegram.md` rate-limit section and the `telegram-bridge` spec.
- Telegram still caps a group at about twenty new messages per minute; this change removes the
  queueing of non-messages and does not raise that cap.
