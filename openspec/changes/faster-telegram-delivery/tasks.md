# Tasks

## 1. Outbox message budget

- [x] 1.1 Add a `charged` flag to outbox jobs and charge `nextAllowedAt` only for `sendMessage` and `sendResolved`; make typing, `editMessage`, `editTopicName`, `reserveSlot`, and `reserveRepairSlot` uncharged, remove the inner rename gate, and keep the pump FIFO. Verify `pnpm exec vitest run packages/plugin-telegram/test/outbox.test.ts`.
- [x] 1.2 Add a `cooldownUntil` deadline set by `deferGroup` and `applyFailurePolicy`, wait for it in every job, and keep the message spacing for charged jobs only. Verify the 429 typing and rename tests.
- [x] 1.3 Update the outbox tests: a rename and an edit no longer advance the group clock, `reserveSlot` does not consume a message slot, and a typing 429 still delays the next send.

## 2. Interactive priority

- [x] 2.1 Add `priority` to `send`, `sendMessage`, and `sendResolved`, unshift a priority job, and use it for bridge command outcomes, the session panel, `/new` confirmations, the suspension notice, question and approval cards, and question notices; leave streamed text, owner echoes, and history import ordinary. Verify `pnpm exec vitest run packages/plugin-telegram/test/outbox.test.ts packages/plugin-telegram/test/questions-approvals.test.ts`.
- [x] 2.2 Assert in the outbox test that a queued priority send overtakes an ordinary send without exceeding one message slot.

## 3. Documentation and spec sync

- [x] 3.1 Update the rate-limit paragraph in `docs/telegram.md`: only new messages are budgeted, quiet operations add no slot, interactive replies take precedence, and 429 still pauses everything.
- [x] 3.2 Run `pnpm build` so the committed `lib/**` matches the source, then `pnpm exec vitest run packages/plugin-telegram/test` and `pnpm validate:repo`.
