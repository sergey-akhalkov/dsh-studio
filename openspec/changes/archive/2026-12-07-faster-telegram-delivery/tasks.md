# Tasks

## 1. Outbox message budget

- [x] 1.1 Add a `charged` flag to outbox jobs; charge the message slot only for `sendMessage` and `sendResolved`, move the slot reservation into the send guard after the permission checks, make typing, `editMessage`, `editTopicName`, and `runCreate` uncharged, and keep the pump FIFO. Verify `pnpm exec vitest run packages/plugin-telegram/test/outbox.test.ts`.
- [x] 1.2 Record a `cooldownUntil` deadline in `deferGroup` and `applyFailurePolicy`; run every queued request through `whenAllowed`, which rechecks the deadline and then runs the guard in one synchronous segment. The client reports each 429 to the queue. Verify the extended-cooldown and refused-send tests.
- [x] 1.3 Update the outbox tests: a rename and an edit no longer advance the group clock, `runCreate` neither consumes a message slot nor bypasses the cooldown, a refused send holds no slot, and a typing 429 still delays the next send.

## 2. Interactive priority

- [x] 2.1 Add `priority` to `send`, `sendMessage`, and `sendResolved`, insert a priority job after the priority jobs already waiting and before ordinary jobs, and use it for bridge command outcomes, the session panel, `/new` confirmations, the suspension notice, question and approval cards, and question notices; leave streamed text, owner echoes, and history import ordinary. Verify `pnpm exec vitest run packages/plugin-telegram/test/outbox.test.ts packages/plugin-telegram/test/questions-approvals.test.ts`.
- [x] 2.2 Assert in the outbox tests that a queued priority reply overtakes ordinary sends without exceeding one slot, that two interactive replies keep their arrival order, and that a reply arriving during a busy slot takes the next one.

## 3. Documentation and spec sync

- [x] 3.1 Update the rate-limit paragraph in `docs/telegram.md`: only new messages are budgeted, quiet operations add no slot, interactive replies take precedence, and 429 still pauses everything.
- [x] 3.2 Run `pnpm build` so the committed `lib/**` matches the source, then `pnpm exec vitest run packages/plugin-telegram/test` and `pnpm validate:repo`.
