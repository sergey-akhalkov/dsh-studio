# Lane 1 review — BLOCKED

Reviewed commit: `b487f71515c97ab7b1fd3d3fd5492d70c6dd7d7c` (parent `45857290a`). Scope: tasks 1.1–1.4, their delta requirements and approved Host design. References below are commit-relative; source paths are under `packages/plugin-remote-agents/src/host/`.

## Commands and results

- `git fetch origin main`: passed; reviewed the explicitly requested commit without changing branches.
- Bundled Node (`C:\Users\Sergey\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe`) with `node_modules\vitest\vitest.mjs run packages/plugin-remote-agents/test`: **113 tests / 13 files passed**, exit 0.
- Same Node with `node_modules\typescript\bin\tsc -p packages/plugin-remote-agents/tsconfig.json --noEmit`: passed, exit 0.
- Read-only Node VM execution of the owner-page script extracted with `git show b487f7151:.../owner-verification.ts`: assertion credential ID reaches `navigator.credentials.get` as **string**, not BufferSource. The strict test double rejects it. This is a page-contract reproduction, not a real authenticator test.
- `pnpm exec biome check --write openspec/changes/add-remote-agents/reviews/lane-1.md`: exit 1, no files processed because the review path is ignored; no fixes applied.

The worktree was clean when tests ran. Another session subsequently modified `api.ts`; that change was neither edited nor included in findings. No revert/mutation testing was performed under the read-only restriction. No Windows Hello/browser acceptance was performed.

## Closed checks

- Implementation is plugin-side; the commit changes no DSH source and the read model does not create local proxy sessions or replicate histories into Raft.
- Catalog code reads session services independently of board tasks and represents active/completed/archived sessions, subagents and attention counts. History supports forward cursor pages and explicit reset. API preserves cached offline PC catalogs and identifies the failed node on session reads.
- Direct bridge tests demonstrate unwatched delegation, resolution of the original approval promise, first-decision exclusion, abort closure and denial returning `rejected` without a session-stop call. These are unit-level findings, not proof of native UI arbitration.
- Owner assertion verification checks challenge, origin, RP hash, UP/UV and signature using public keys; its proof contains the assertion evidence and deterministic binding. Registration parses attested credential data and COSE public fields. Tests exercise actual signature verification and loopback HTTP, busy-port, expiry, no-owner-UI and closed-registration replay. They are not merely verifier mocks.
- Startup uses plugin-owned origin defaults. Remote decision RPC requires proof; the local decision route uses local authority. The additional authorization gap below prevents closing task 1.4.

## Blockers and minimal fixes

1. **Workspace permissions are bypassed by the new read/command surface.** `read-model.ts:245,279,389,493,565,614` enumerates all sessions and accepts any nonempty session ID for history/prompt/stop. Its options have no workspace allowlist; `runtime.ts:604` passes only services, while the worker's allowlist is configured separately in `index.ts:153`. A paired peer can therefore read/control sessions outside permitted workspaces. Pass the configured access policy into the read model and enforce it on catalog, open/stream, watch and every command, including cold sessions. Add disallowed-workspace RPC tests.

2. **Remote decisions bypass quorum-confirmed owner-trust freshness.** `runtime.ts:1256` verifies against `host.state.ownerTrust` directly, then resolves the bridge. It does not use `ownerTrustView`/the confirmation check used by the existing worker authority (`runtime.ts:804`). A partitioned Host can accept a decision using stale owner trust, including a key revoked elsewhere. Reuse the current-trust gate and test partitioned, unconfirmed and revoked-before-sync cases through this new RPC, preserving local UI authority.

3. **The shipped owner page cannot submit an assertion with its supplied options.** `owner-verification.ts:1157` serializes `allowCredentials[].id` as base64url text; `:558` passes it unchanged to WebAuthn, which requires BufferSource. Decode each credential ID before calling `get`. Add a test executing the served page against a strict WebAuthn boundary and complete real browser acceptance. Existing tests call `completeAssertion` directly and miss this failure.

4. **Pending interaction updates have no stream/cursor contract.** `read-model.ts:440` includes interactions only in the open snapshot; `:449` streams transcript events alone. `interaction-bridge.ts:289` neither emits events nor assigns a stream sequence. An approval appearing after open is claimed but absent from subsequent stream responses; answer/abort closure also cannot be resumed by cursor. Add interaction snapshots/deltas with a consistent baseline and reset, then test a request arriving between open and stream and closure across reconnect. Refreshing transcript events alone does not satisfy this requirement.

5. **The bridge admits invalid question answers and has no timeout lifecycle.** `interaction-bridge.ts:236` validates only that `answers` is an array, so an empty array for a nonempty question set wins and closes the request (explicitly accepted by `test/host/interaction-bridge.test.ts`). Neither handler assigns `expiresAt`; timeout metadata is merely copied at `:187`, and `close(..., 'timed-out')` has no timer caller. Validate IDs, selections and required answers before arbitration; connect the actual DSH deadline/cancellation semantics and preserve the terminal reason. Test malformed-first/valid-second decisions and elapsed deadlines without an external abort.

6. **Unknown delivery and idempotent decision retry are incomplete.** `api.ts:307,335,362` converts mesh timeouts to generic errors, losing the addressed accepted/refused/unknown command contract. Decision calls carry no command request ID; after successful delivery with a lost response, retry fails as `interaction-closed` (`runtime.ts:1239`). `read-model.ts:501,570` also caches only by request ID, so reusing an ID for another session or operation returns the earlier result. Bind deduplication to action/target/payload, retain a verifiable delivery receipt, and return explicit unknown outcomes with IDs on transport uncertainty. Test response loss followed by verification/retry and mismatched ID reuse.

7. **Required identity, environment and relation data are missing or unstable.** `read-model.ts:80,116` has no DSH profile/instance identity or current Environment payload (only optional cwd/workspace path). Helper rows omit the available lead node ID. `runtime.ts:645` derives every helper's lead session from the *current* binding rather than its historical link; `worker.ts:1977` exposes no historical lead session ID. Add complete composite addresses/environment and persist relation endpoints per attempt, testing duplicate session IDs across instances and lead replacement without historical redirection.

8. **Owner unavailable states are not implemented end to end.** `owner-verification.ts:565` displays browser cancellation/unsupported errors only in page text; Host request state stays pending until generic timeout. There is no missing-browser reporting path. `:545,1133` also gives the owner only a generic action prompt, omitting target/action/decision context. Add explicit ceremony failure reporting and contextual confirmation. Test browser cancellation, unsupported authenticator, missing browser and UP/UV/challenge/RP/COSE rejection against the real service; the six current owner tests do not cover the claimed matrix.

Tasks 1.1–1.4 are not ready for PASS. The green suite provides useful component coverage, but its API mocks and direct bridge/verifier calls do not establish the missing production paths above.
