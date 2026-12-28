# Lane 1 independent re-review — BLOCKED

Reviewed commit: `66f9d7c89a438688b603d91fe101bcfde85e9fd4`, against `9025d60d3`, including the earlier Host fixes from `a2ed827aa`. Scope: B1–B6, tasks 1.1–1.4, and the approved design and remote-agents delta specification.

## Commands and review boundary

- `git fetch origin main`: exit 0. Inspected the requested worktree without switching branches or resetting it.
- Reviewed `git diff 9025d60d3..66f9d7c89` for Host implementation and tests, current Host sources, and the design/spec/tasks. Generated changes were checked as supporting output, not treated as independent implementation evidence.
- `C:\Users\Sergey\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe node_modules\vitest\vitest.mjs run packages/plugin-remote-agents/test`: **exit 0; 142 tests passed, 16 files passed**.
- Same Node executable, `node_modules\typescript\bin\tsc -p tsconfig.check.json --noEmit`: **exit 0**.
- Same Node, `--input-type=module`, with read-only inline assertions against the committed built Host modules: **exit 0**. Verified production registered decision-RPC rejection after a workspace change and preserved local authority; lower old-incarnation cursor reset; elapsed question deadline and late-decision rejection. Reproduced the B4 stop retry and B6 confirmation defects below. No diagnostic files were created.
- During review, another session advanced HEAD to `5c84ec9d7` (portable test fixture paths) and edited `src/client/session.tsx`. Those changes were neither made nor reverted by this reviewer. `git diff --quiet 66f9d7c89 -- packages/plugin-remote-agents/src/host packages/plugin-remote-agents/lib`: **exit 0**. The production code and built modules used for diagnostics therefore match the reviewed commit. The suite result describes the worktree run, not an isolated checkout guarantee.
- After inspecting the concurrent test-only commit, reran the affected `node_modules\vitest\vitest.mjs run packages/plugin-remote-agents/test/host/read-model.test.ts`: **exit 0; 11 tests passed**.

- `pnpm exec biome check --write openspec/changes/add-remote-agents/reviews/lane-1.md`: exit 1 because the configured ignore rules exclude this path; no files processed or fixed. `git diff --check -- openspec/changes/add-remote-agents/reviews/lane-1.md`: exit 0.

Only this review record was intentionally written. No source edits, build/generation, mutation/revert testing, live-profile changes, or real authenticator acceptance testing were performed. Served-page evidence is VM execution against the actual loopback service, not hardware/browser acceptance. References below are relative to `packages/plugin-remote-agents/`; Host source line numbers are from `66f9d7c89`.

## B1–B6 status

| Item | Status | Evidence and limits |
| --- | --- | --- |
| B1 — Current workspace policy for remote decisions | FIXED | `src/host/runtime.ts:1296` calls `assertRemoteDecisionAllowed` before a new decision, with only receipt retries exempted; `src/host/read-model.ts:857` resolves the actual interaction session and checks current policy. The committed test at `test/host/read-model.test.ts:333` proves rejection leaves the interaction pending. An additional reviewer assertion invoked the actual registered production RPC handler and real read-model getter with stubbed cluster/registry services: watch while allowed, change workspace to denied, send a new remote decision, receive refusal before the proof gate, observe the original promise still unresolved, then resolve it through local owner UI. The repository test itself does not cover that RPC composition; retaining this regression case in the suite would strengthen coverage. |
| B2 — Restart-safe interaction cursor | FIXED | The bridge owns a random incarnation (`src/host/interaction-bridge.ts:241`) and resets on mismatch (`:389`); open/stream, HTTP and RPC propagate it. `test/host/interaction-bridge.test.ts:184` uses two bridges with equal old/new sequence numbers and checks explicit reset with the new snapshot. Reviewer assertions additionally tested a lower old cursor against a newer bridge with two events. Same-incarnation continuation remains covered. |
| B3 — Question deadline lifecycle | FIXED | `src/host/interaction-bridge.ts:145` retains elapsed absolute deadlines; `:548` schedules terminal expiry and cleanup clears the timer. `:445` fences late decisions independently of timer scheduling. `test/host/interaction-bridge.test.ts:215` waits past a 15 ms deadline without manual abort and checks rejection/closed reason. Reviewer assertions confirmed a late decision is rejected after automatic expiry. Existing cancellation and timeout-abort tests pass and preserve distinct terminal reasons. |
| B4 — Request reservation and uncertain reconciliation | PARTIAL / BLOCKED | `src/host/read-model.ts:872` reserves identity before execution, retains unknown entries, coalesces identical in-flight calls and rejects different fingerprints. Prompt retries preserve the downstream request ID and retry durable flush; the test at `test/host/read-model.test.ts:466` covers flush uncertainty, changed text and concurrency. However, an unknown stop is retried against whichever run is current, without retaining its original turn. Reproduced below. |
| B5 — Historical relation endpoint identity | FIXED | Tools attach lead profile/instance; worker attempts persist them with lead node/session and runtime/read-model carry them into rows. `src/host/api.ts:318` matches stored endpoint components independently of current lead role; reverse links use the same stored components. `test/host/api.test.ts:442` checks an old lead alongside its replacement and another node's identical session ID, returns the historical endpoint for helper navigation, and preserves old-lead-to-helper links while the replacement has none. This is Host address-resolution evidence, not a Client navigation acceptance test. |
| B6 — Served-page failures and confirmation context | PARTIAL / BLOCKED | Feature detection at `src/host/owner-verification.ts:567` now reports unsupported WebAuthn. `test/host/owner-verification.test.ts:621` executes the served script with unavailable credentials API and a rejecting authenticator and observes unsupported versus cancelled states through HTTP. The Host API test at `test/host/api.test.ts:533` verifies short question/answer/session text and a specific revoke target. But interaction identity is not displayed, and truncation can remove the entire proposed answer. Reproduced below. |

## Remaining blockers and minimal fixes

### B4 — Retrying an uncertain stop can cancel a later run

**Location:** `src/host/read-model.ts:810`, `:822`, `:904`.

The stop fingerprint contains the session and request ID, but no observed turn. `runCommand` deliberately leaves an unknown result retryable, and `stop` then calls `controller.cancel({ sessionId })` again. It neither records the original open turn nor checks whether that turn has already ended. This violates the approved design's explicit stop rule (`design.md:123`): pin the observed turn so a retry cannot stop a later run, and task 1.2's uncertain-outcome verification requirement.

Read-only reproduction used the real `RemoteSessionReadModel` with a controller stub: the first cancellation records the original turn and throws `TimeoutError`, yielding `unknown`; the current turn then changes; repeating the identical session/request ID invokes cancellation again for the later turn and reports `accepted`. The recorded cancellations are `['original', 'later']`. This is a deterministic contract test of the existing unknown branch, not a claim that the real controller routinely throws this error.

**Minimal fix:** reserve the observed turn along with stop identity before cancellation. On an uncertain retry, reconcile that original turn and never cancel a different current turn; reuse the shared adapter's existing stop-turn semantics where appropriate. Add a regression test that changes the run after an uncertain first cancellation, retries the same ID, and asserts no cancellation of the replacement run. Keep the reservation/coalescing and conflict checks already added.

### B6 — Owner confirmation can omit the answer and never identifies the interaction

**Location:** `src/host/api.ts:717` and `:723`; served rendering at `src/host/owner-verification.ts:562`.

Question context concatenates session, all question text and answers, then truncates the entire result to 500 characters. A question longer than that budget removes the answer completely. The displayed context also contains neither `interaction.id` nor its request ID. Two pending interactions in the same session can therefore look identical, and opposite proposed answers to a long question display exactly the same confirmation.

Read-only reproduction invoked the real registered Host `ownerBegin` HTTP route twice with a 600-character question and answers `yes` and `no`. Both responses were HTTP 200; the captured owner contexts were deeply equal, contained no `Answer:` text, and omitted the interaction ID. The served page displays only those context fields, so the omitted content is not recoverable there. The new short-context test does not detect this case.

**Minimal fix:** display session and interaction/request identity explicitly, and render question and proposed answer separately so truncation cannot silently remove a decision-critical field. Provide access to full content when bounding the initial view. Add Host API/served-page regression tests for long and multiple questions, differing answers, and same-session interactions; assert that each confirmation remains distinguishable and includes the actual answer. Preserve the now-passing unsupported/cancellation handling and specific admin-target context.

## Prior passing items and verdict

No regression was observed in the exercised owner-verification rejection matrix: registration/assertion presence and verification flags, challenge, origin, RP hash, unsupported credential key, tampered assertion and closed-ceremony replay checks all pass. The served-page binary credential-ID test still executes the script, requires `Uint8Array` IDs and completes an assertion through HTTP (`test/host/owner-verification.test.ts:527`). Quorum-current owner-trust gating, receipt retries, first-valid arbitration, local owner authority and denial without stopping the helper remain covered by passing tests. The revoked-key test still uses an already-updated trust fixture; it is not an end-to-end partition/revocation-before-sync simulation.

**BLOCKED.** B1, B2, B3 and B5 are resolved at the reviewed Host boundary. B4 and B6 retain the concrete behavioral gaps above, despite the green suite and typecheck. Tasks 1.1–1.4 cannot receive an unconditional PASS until those gaps are fixed and covered.
