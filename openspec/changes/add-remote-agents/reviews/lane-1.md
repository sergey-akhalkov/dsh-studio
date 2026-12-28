# Lane 1 final independent re-review — PASS

Reviewed commit: `ace92bfe49e4f041b48d4c8846a497d0e4f2e81a` (`ace92bfe4`). Reviewed delta: `a6a9f04e4..ace92bfe4`, including current Host implementation and tests and the earlier fixes from `66f9d7c89`. Scope: B1–B6 and group 1 tasks 1.1–1.4 against the change's design and remote-agents delta specification.

## Commands and review boundary

- `git fetch origin main`: exit 0. Reviewed the requested commit in the existing worktree without switching or resetting branches.
- `git diff a6a9f04e4..ace92bfe4`: inspected the Host source/test changes and corresponding generated Host implementation changes.
- Using the exact Node executable supplied in the review request, `node_modules\vitest\vitest.mjs run packages/plugin-remote-agents/test`: **exit 0; 144 tests passed across 16 files**.
- Using that same Node executable, `node_modules\typescript\bin\tsc -p tsconfig.check.json --noEmit`: **exit 0**.
- Using that same Node executable with `--input-type=module`, read-only inline assertions against the committed built `RemoteSessionReadModel`: **exit 0**. Verified concurrent uncertain stops coalesce into one cancellation; same-turn retry subsequently succeeds; accepted receipt retry does not cancel again; reuse for a different session or command is rejected; and an uncertain stop retried after a replacement turn does not cancel that turn. No diagnostic files were created.
- `git diff --quiet ace92bfe4 -- packages/plugin-remote-agents/src/host packages/plugin-remote-agents/test/host packages/plugin-remote-agents/lib`: **exit 0**. Reviewed Host sources, tests and built modules match the named commit.

The worktree already contained concurrent changes in `src/client/session.tsx`, `test/client/activities.test.ts` and `test/client/api.test.ts`. They were not changed or reverted by this reviewer. By the final status check, concurrent modifications also appeared in `scripts/test/dependencies.test.ts` and `scripts/test/openspec.test.ts`; neither was touched by this reviewer. The full-suite result is a worktree result, including those Client changes; the Host comparison above establishes the reviewed Host boundary. Only this review record was intentionally written. No build/generation, source edits, live-profile changes or mutation/revert testing were performed.

References below are relative to `packages/plugin-remote-agents/` and use current source line numbers.

Record formatting: `pnpm exec biome check --write openspec/changes/add-remote-agents/reviews/lane-1.md` processed no files because repository configuration ignores this path; no fixes were applied. `git diff --check -- openspec/changes/add-remote-agents/reviews/lane-1.md` passed.

## B1–B6 status

| Item | Status | Evidence |
| --- | --- | --- |
| B1 — Current workspace policy | FIXED | `src/host/runtime.ts:1296` checks the actual interaction's current workspace policy before a new remote decision, retaining the receipt-retry exception. `src/host/read-model.ts:899` resolves the interaction session and checks access. The policy test at `test/host/read-model.test.ts:265` passes, including refusal leaving the interaction pending. This path was not changed by the reviewed delta. |
| B2 — Restart-safe cursor | FIXED | `src/host/interaction-bridge.ts:389` resets on incarnation mismatch and includes the current snapshot/incarnation. `test/host/interaction-bridge.test.ts:185` checks an old-process cursor with matching sequence numbers and contrasts same-incarnation continuation. Open/stream propagation remains present; the passing read-model stream tests cover delivery. |
| B3 — Question deadline | FIXED | `src/host/interaction-bridge.ts:445` fences late decisions; `:548` schedules deadline closure, with timer cleanup on settlement. `test/host/interaction-bridge.test.ts:215` confirms automatic timeout without external abort. Cancellation, first-valid decision and receipt tests also pass. |
| B4 — Uncertain stop retry | FIXED | `src/host/read-model.ts:832` reads the open turn inside the reserved command; `:852` stores turn and fingerprint before cancellation. A changed turn returns `stop-reconciled-unknown` before reaching cancel. `test/host/read-model.test.ts:502` makes the first cancel throw `TimeoutError`, replaces turn 1 with turn 2, retries the same ID and asserts cancel was called only once. Additional reviewer assertions confirm same-turn retry, concurrent coalescing, accepted receipt retry and conflicting ID rejection. |
| B5 — Historical endpoint identity | FIXED | `src/host/api.ts:318` resolves stored node/session/profile/instance identity independently of current lead role, including reverse helper links. `test/host/api.test.ts:442` still passes with a historical lead, its replacement and another node's equal session ID. No change to this path in the reviewed delta. |
| B6 — Complete owner confirmation | FIXED | `src/host/api.ts:680` and `:722` provide separate session, interaction, request, question and answer fields. The former 500-character truncation is gone. `src/host/owner-verification.ts:549` bounds the context view with `max-height:220px; overflow:auto`; `:566` places complete field content in `textContent`. Host API and served-page regression tests pass, as detailed below. |

## Focused findings

**B4:** command identity is reserved by `runCommand` before executing the stop body. The observed turn and stop fingerprint are recorded before the synchronous controller cancellation. An unknown result retains its identity and turn reservation. Retrying while that turn remains current can execute cancellation again; retrying after the turn changes returns an explicit unknown reconciliation result without claiming success or cancelling the replacement. Different fingerprints are rejected before the stop body. The new committed regression test directly exercises the previously reported failing sequence. Its final cancellation-count assertion would fail under the previous implementation; this is established by comparison, not by modifying/reverting source during review.

**B6:** `test/host/api.test.ts:601` uses a question longer than 500 characters plus a second question, submits opposite answers through the actual registered HTTP route for two interactions in the same session, and asserts full question content, interaction identity, actual yes/no answers and distinct contexts. `:533` checks session/request identity and the short answer, then confirms the specific administrative revoke target. `test/host/owner-verification.test.ts:527` executes the served script against the real loopback service, asserts displayed session/interaction/request fields, the full long question suffix and actual answer, and completes an assertion through the strict binary credential-ID boundary. The unchanged unsupported/cancellation branches remain exercised by `:637`. Full content is retained in the DOM and available by scrolling; CSS bounding was inspected directly. Equal request/interaction IDs are displayed once as interaction identity; distinct request IDs are explicitly rendered.

The prior implementation lacks the new stop guard and separate context fields, so the new assertions discriminate the reported defects. No actual fail-on-revert run was performed under this read-only review constraint.

## Regression assessment and verdict

The green suite retains coverage for real non-board catalogs and composite addresses, pagination/reset and interaction streaming, durable prompt flush and uncertain delivery, first-valid arbitration, late/duplicate decisions, denial without session cancellation, local owner authority, quorum-current remote decision admission, startup without DSH WebAuthn configuration, and owner-verification challenge/origin/RP/flag/key validation and unavailable states. The reviewed delta introduces no DSH seam or local proxy session.

Served-page tests use VM execution with a simulated authenticator, not real browser layout or Windows Hello/hardware-key acceptance. The revoked-key fixture is not a full partition/revocation-before-sync simulation. These existing acceptance boundaries are unchanged and are not represented as completed physical-device or end-to-end rollout checks.

**Remaining blockers: none found for tasks 1.1–1.4 at the reviewed Host boundary.**

**Verdict: PASS.** B1–B6 are resolved; the two previously outstanding blockers are fixed with targeted regression evidence. This verdict does not certify the other implementation lanes or the later physical-device acceptance/release gates.
