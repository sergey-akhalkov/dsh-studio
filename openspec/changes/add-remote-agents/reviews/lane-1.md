# Lane 1 independent re-review — BLOCKED

Reviewed commit: `a2ed827aa`, against parent `b487f7151`. Scope: tasks 1.1–1.4, the eight prior blockers, and the approved design and remote-agents delta specification.

## Commands and review boundary

- `git fetch origin main`: exit 0. Reviewed the requested commit without changing branches or resetting the shared worktree.
- `git diff b487f7151..a2ed827aa`: inspected the Host changes and their tests, alongside current sources.
- Using the requester-specified bundled Node executable: `node.exe node_modules\vitest\vitest.mjs run packages/plugin-remote-agents/test`: **exit 1; 132 passed, 3 failed; 14 files passed, 2 failed**. All 128 Host/scaffold tests passed. Failures were the Client API error test at `test/client/api.test.ts:123` and relation activity tests at `test/client/activities.test.ts:80,128`.
- Same Node: `node.exe node_modules\typescript\bin\tsc -p packages/plugin-remote-agents/tsconfig.json --noEmit`: **exit 0**.
- Read-only inline Node assertions against unchanged built modules reproduced the scope, deadline, restart-cursor, uncertain-command and historical-relation gaps below. Node VM execution of the owner-page script from `git show a2ed827aa:.../owner-verification.ts` reproduced the missing-WebAuthn misclassification. No test files were created.
- `pnpm exec biome check --write openspec/changes/add-remote-agents/reviews/lane-1.md`: exit 1, path ignored, no files processed or fixed. `git diff --check -- openspec/changes/add-remote-agents/reviews/lane-1.md`: exit 0.
- An initial diagnostic incorrectly expected the installed DSH `TimeoutReason('ASK_TIMEOUT', 10)` to be classified as cancellation; that assertion failed. A corrected check passed with `timed-out`. This is not a finding: the real timeout abort reason is recognized.

The initial worktree was clean at HEAD `4a49897419bc2b97d8162b7b61226ac9e634fd8c`; commits after the reviewed commit changed Client files only. Concurrent sessions subsequently edited documentation, tasks, Client sources/tests, generated setup files and `test/host/api.test.ts`. Those edits were not changed or credited to this commit. `git diff --quiet a2ed827aa -- packages/plugin-remote-agents/src/host` and equivalent checks for the built modules used in reproductions passed. The full-suite result is a current-worktree result, not a clean-checkout test result for `a2ed827aa`. The later added unknown-delivery API test was not in the reviewed commit or the initial run.

No revert/mutation testing or real Windows Hello/hardware-key acceptance was performed. The served-page test is VM-based functional evidence, not real browser acceptance. Only this review record was intentionally written by the reviewer.

References below use paths relative to `packages/plugin-remote-agents/` and line numbers from the reviewed Host commit.

## Prior blockers, one by one

| Prior blocker | Status | Evidence |
| --- | --- | --- |
| 1. Workspace permissions | PARTIAL / BLOCKED | Configuration now reaches the read model; catalog, open/stream, watch, prompt and stop have scope checks, including cold open. Decisions still bypass the policy (B1). |
| 2. Quorum-current owner trust | FIXED IN CODE | `src/host/runtime.ts:1280` calls the new gate with `cluster.ownerTrustView`; `src/host/remote-decision.ts:97` checks confirmation revision/age before proof admission. Local UI remains separate. Unit tests cover null/stale/mismatched confirmation and a removed key. They do not simulate a real partition/revocation-before-sync through this RPC: the named revocation test supplies already-updated trust. |
| 3. BufferSource credential IDs | FIXED | `src/host/owner-verification.ts:575` decodes IDs into `Uint8Array`. `test/host/owner-verification.test.ts:527` executes the served script, asserts the binary boundary and completes a verified assertion through HTTP. |
| 4. Pending interaction stream | PARTIAL / BLOCKED | Open snapshots and opened/decided/closed deltas now exist and same-process cursor tests pass. Restart cursor collisions still silently lose the new baseline (B2). |
| 5. Question validation and deadline lifecycle | PARTIAL / BLOCKED | Answer IDs/options/cardinality and first-valid arbitration are implemented; abort terminal reasons are retained. The advertised deadline is not enforced and no actual timed-request lifecycle test establishes it (B3). |
| 6. Unknown delivery and idempotent retry | PARTIAL / BLOCKED | Transport uncertainty is represented, successful decision receipts can be retried, and recorded commands reject conflicting reuse. Unknown/in-flight prompts do not reserve their request ID (B4). |
| 7. Composite identity/environment and historical relations | PARTIAL / BLOCKED | Catalog/open include profile/instance/environment; worker attempts now persist `leadSessionId` and runtime uses it. Relation resolution still ignores the stored node and requires the old endpoint to remain the current lead (B5). |
| 8. Owner unavailable states and contextual confirmation | PARTIAL / BLOCKED | Failure-report endpoints and contextual page text exist. Registration/assertion UP/UV/challenge/origin/RP and unsupported-COSE rejection tests now pass. Missing WebAuthn is misreported, and confirmation context remains incomplete (B6). |

## Remaining blockers and minimal fixes

### B1 — Remote decisions do not enforce the configured workspace policy

`src/host/runtime.ts:1262` authorizes the peer and passes the interaction directly to `applyRemoteDecision` at `:1280`. Neither that helper (`src/host/remote-decision.ts:85,125`) nor `src/host/read-model.ts:838` checks the interaction's session against `assertSessionAllowed`. Watch admission alone is insufficient: an interaction can remain pending after its workspace association changes, or be created through another bridge watch. The new permission test (`test/host/read-model.test.ts:266`) excludes decisions.

Reproduction: the same restricted read model rejects `assertSessionAllowed('denied')` with `forbidden`, yet `decide(..., 'remote-owner', ...)` resolves that session's original waiting approval as allowed.

Minimal fix: before a new remote decision is applied, resolve its real interaction/session and enforce the current read-model policy in the production RPC path. Preserve local owner-UI authority. Add RPC tests for a disallowed session and a workspace becoming disallowed after watch/open; assert that the original request stays unresolved.

### B2 — A restart can silently reuse an interaction cursor

`src/host/interaction-bridge.ts:246` starts `eventSeq` at zero; `:365` detects only numerical range/retention mismatch. The stream cursor has no bridge incarnation. After reconnect, an old cursor of 1 and a new process's first event both equal 1: `eventsSince(1)` returns no events and `reset: false`, despite a different pending approval. This was reproduced using two bridge instances. API/RPC forward only the numeric cursor (`src/host/api.ts:415`, `src/host/runtime.ts:1225`).

Minimal fix: include a stream incarnation in the cursor and require an explicit snapshot reset when it differs, or provide an equivalent restart-safe cursor contract. Test reconnect after restart with an equal/lower old cursor, not only out-of-range numbers and retained-buffer truncation.

### B3 — An exposed question deadline does not close or fence the request

`src/host/interaction-bridge.ts:140,320` calculates `expiresAt`; `:498` only installs an abort listener. There is no deadline timer, and `decide` at `:425` checks status but not expiry. A request with `timeout.remainingMs: 10` remains pending after 30 ms without an external abort and can still be answered. Already-elapsed absolute deadlines are discarded by the `value > now` condition. The new test at `test/host/interaction-bridge.test.ts:128` manually aborts with a manufactured timeout; it does not demonstrate deadline expiry driven by the DSH request.

Minimal fix: connect the real DSH timed-request/deadline contract, including cleanup and its terminal outcome; enforce any terminal expiry advertised by the bridge and reject late decisions. Add elapsed-deadline tests without manually calling `abort`, using actual DSH deadline semantics. If a DSH foreground wait is nonterminal, represent it separately rather than presenting it as terminal interaction expiry. Keep the now-correct timeout/cancellation distinction.

### B4 — Unknown prompts lose the request-ID binding before retry

`src/host/read-model.ts:715` checks only `commandResults`; the fingerprint is saved only by `record` at `:853`. Timeout, missing-live-session and unconfirmed-flush paths return unknown without saving it (`:752,756,773`). Therefore an already-attempted request ID can be reused with a different payload/target, and overlapping calls can pass the lookup before either records a result.

Reproduction: prompt `('s', 'first', 'same-id')` reaches the controller but returns unknown because flush is false; retry `('s', 'different', 'same-id')` reaches the controller again and returns accepted. A downstream DSH deduplicator could instead return the first request's receipt, still falsely associating it with the changed text. Successful decision receipts do not fix this command path.

Minimal fix: reserve action/target/payload identity before the first side effect, retain it for unknown outcomes, coalesce concurrent identical requests and reject conflicting ones. Verify/reconcile the original operation before reporting retry success. Add lost-response/flush-uncertain and concurrent retry tests, including mismatched payload and target.

### B5 — Stored historical endpoints are not used to resolve relations

`src/host/api.ts:319` selects helpers by `leadSessionId` alone. At `:325` it selects a helper's lead by session ID and current `role === 'lead'`, ignoring `leadNodeId`, profile and instance; absent IDs even allow a fallback to any current lead. Meanwhile `src/host/read-model.ts:464` assigns the lead role only from the current binding.

Read-only route reproductions confirmed both failures: replacing the lead makes the still-existing historical endpoint disappear from the helper's relation, and a row with the same session ID on another node is selected as its lead. The new duplicate-instance test checks two open-address objects, not relation resolution; no lead-replacement regression test was added.

Minimal fix: persist and resolve full immutable relation endpoint addresses independently of current role, use them in both relation directions, and never substitute an unrelated current lead. Test old lead -> replacement, same session ID on different nodes/instances, and navigation to a completed historical lead.

### B6 — Unavailable-browser classification and confirmation context remain incomplete

The served page calls `navigator.credentials.create/get` unconditionally (`src/host/owner-verification.ts:570,577`). Its catch at `:585` maps the resulting `TypeError` to `cancelled`. VM execution with `navigator: {}` confirmed that a browser without WebAuthn reports cancellation rather than `unsupported-authenticator`. The new failure test at `test/host/owner-verification.test.ts:474` invokes `failRequest` or POST directly; it does not exercise browser cancellation/unsupported execution paths. The Host missing-browser reporting endpoint itself is now present.

Context also omits material confirmation details: `src/host/api.ts:638` substitutes “Session question” for the questions/answers, omits the session identity, and admin context at `:839` names the cluster rather than the specific node/credential being revoked or changed. The owner cannot distinguish same-action requests with different targets/payloads from the displayed page.

Minimal fix: feature-detect the WebAuthn API and report unsupported explicitly; execute the served page with unavailable API, authenticator rejection and cancellation in tests. Render the actual bound session/interaction, proposed answers and specific administrative target in the confirmation. Verify the failure-report route and contextual fields through Host API tests, retaining the passing verification rejection matrix.

## Verdict

**BLOCKED.** The fix substantially improves the Host foundation, but B1–B6 remain within tasks 1.1–1.4 and the approved permission, reconnect, timeout, request-id, historical identity and owner-verification requirements. The passing Host suite does not establish those missing production behaviors. The independent Client failures are recorded separately and are not the reason for this Host verdict.
