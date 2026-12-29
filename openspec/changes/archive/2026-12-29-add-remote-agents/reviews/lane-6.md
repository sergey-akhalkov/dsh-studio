# Lane 6 Review — Host gateway, idempotence and target context

- Change: `add-remote-agents`
- Worktree: repository worktree `add-remote-agents`
- Reviewed commit: `ee6b2291d` (group 6 implementation)
- Follow-up commit: `561b27458` adds encoded `subagentCatalog` ids and remote
  workspace access answers; those are covered by focused client tests and the
  integration review record.
- Reviewer: `lane6-review-7` (fresh independent read-only Codex reviewer). Earlier
  rounds (`lane6-review` through `lane6-review-6`) reported blockers; each was
  repaired and rechecked because those reviewer backends cannot accept follow-ups.
- Scope: group 6 tasks 6.1–6.5, both delta specs, host read model and mesh
  gateway, client target-context adapters, and loopback multi-PC tests.

## Verdict

**PASS** for group 6 at `ee6b2291d`: no blocking findings remained in the
independent read-only review. Earlier rounds' findings were closed as follows:

1. Unknown/interrupted non-idempotent actions no longer repeat side effects;
   loaded `attempted` records return an explicit unknown outcome and `stop`
   reconciles against its persisted original turn, including a persisted `null`
   turn. Conflicting or malformed state fails closed with `state-load-failed`,
   and stored `RemoteCommandOutcome` records require valid required fields.
2. Request ids are reused on native retry after unknown outcomes, including
   `RemoteSession.cancel()`; explicit stop requests no longer bypass the retry
   map.
3. One cached read model per runtime shares in-memory deduplication across
   concurrent actions while resolving DSH services through lazy getters.
4. Per-session model and preset catalogs are scoped to the active owning PC;
   unsupported actions are refused with `capability-unavailable` before send;
   uploads and the offline read-only composer block route through the owning
   Host; Forge/worktree adapters replace getter-only namespace and method
   accessors and restore them on dispose.
5. The Host action gateway skips `touchRemoteWatch` for `create` so an allowlisted
   candidate can be created, rejects disallowed workspaces before RPC, builds
   catalog environments only from allowed workspaces, refuses a candidate owned
   by another workspace with `session-id-conflict`, and has real loopback mesh
   tests for concurrent local plus two remote prompts, idempotent retry,
   conflict, offline target, re-created target instance, revoked node and
   oversized payload rejection.
6. Tenant data stays off Raft and logs; no transcript, attachment or credential
   leakage was found in the reviewed ordinary-session paths.

## Verification evidence

- Reviewer `lane6-review-7` performed static review of commit `ee6b2291d` and
  reported PASS with no blockers.
- Earlier reviewer rounds ran the focused host/client suites, mesh-core and
  Telegram mesh suites, and the multi-PC gateway loopback test
  `test/host/host-network-actions.test.ts`.
- Lead verification on `ee6b2291d`/follow-up tree: `packages/plugin-remote-agents/test`
  passed 264 tests at `ee6b2291d`; after the 4.5 follow-up the package suite
  passed 281 tests, `tsc -p tsconfig.check.json --noEmit`, build, generation
  check and `scripts/validate-repo.ts` passed.
- The loopback tests use real authenticated mesh transports between in-process
  Host runtimes on loopback; they are not physical multi-PC acceptance, which
  remains under 4.8.

## Residual limits

- Physical two-PC Desktop/Web owner verification remains task 4.8.
- The loopback gateway test uses three in-process runtime instances rather than
  separate machines.
- Final combined-tree verification is recorded in the integration review and
  full-gate records for task 7.3/7.2.
