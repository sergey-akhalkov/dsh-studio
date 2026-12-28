# GIF evidence

- Verdict: not available in this environment (live Telegram capture not authorized/available)
- Date: 2026-12-28

The visible behavior of this change is Telegram forum-topic message delivery: a quiet topic receives
one final completion while streaming `/verbose` topics show assistant messages and GUI prompt
echoes. Reproducing a real chat GIF would require the owner's live bot token and private group chat,
which are machine-local secrets and were not read or used in this session. No live Telegram message
was sent or recorded.

Automated behavioral evidence on the final tree is in `packages/plugin-telegram/test/mesh-hub.test.ts`
(quiet default final completion, quiet echo suppression, `/verbose` and `/quiet` switching, quiet
mid-turn switch dedup, unstreamed final after `/verbose`, immediate error/archive notices, verbose
ordering) and in `reviews/conformance.md`; the real three-node mesh runtime/failover suites passed in
the full gate. If the owner wants a live chat GIF, it can be captured after deploying the branch with
the real bot and recording the approved quiet/verbose scenario.
