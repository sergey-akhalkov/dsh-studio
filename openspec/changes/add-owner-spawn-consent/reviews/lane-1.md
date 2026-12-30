# Lane 1 Review — Host owner consent, provenance, owner-access routes

- **Lane**: tasks 1.1–1.6 in `tasks.md`
- **Final reviewed commit**: `d5d4165b61031cc3ca3df29c5c57752842067573`
- **Base**: spec-review base `9fbdf41f272c631746728718f1b370a98000ee33`
- **Final reviewer**: `lane1-owner-consent-r4` (fresh read-only Codex subagent, non-author)
- **Verdict**: PASS
- **Read-only checks on final commit**:
  - `DSH_SKIP_UPDATE=1 pnpm exec vitest run packages/plugin-session-tools/test/host packages/plugin-remote-agents/test/host/root-session-owner-consent-integration.test.ts --testTimeout=90000 --hookTimeout=30000 --retry=0` → 8 files / 96 tests passed.
  - `DSH_SKIP_UPDATE=1 pnpm exec tsc -p tsconfig.check.json --pretty false --incremental false` → exit 0.
  - Final tree clean; no reviewer edits.

## Review history and closure

| Round | Commit | Reviewer | Verdict | Findings and closure |
| --- | --- | --- | --- | --- |
| 1 | `a4b1a1282` | `lane1-owner-consent-review` | FINDINGS | Pending approval survived disposal and recreated authority; provenance failure during approval wait still issued a grant; GET owner-access accepted unknown query fields; task 1.6 integration did not mount the real RemoteAgentsPlugin entry. |
| 2 | `b2a91d6ae` | `lane1-owner-consent-r2` | FINDINGS | Disposal/late-approval partially closed; eligibility could change during revalidation awaits; cancellation after approval during metadata read still created a session; post-reservation disposal still dispatched local creation and `setGuardActive`+`attachAutomationGrant` could recreate a grant; pending consent could overwrite a newly active grant; generated compatibility declarations stale. Unknown GET query fixed and real two-entry integration confirmed closed. |
| 3 | `608c1202a` | `lane1-owner-consent-r3` | FINDINGS | Eligibility revalidation after await, post-approval cancellation, disposal guards (session-tools + authority), active-grant preservation, and generated declarations closed. One gap remained: caller cancellation arriving after `reserveSpawn` but before continuation still created a local session. |
| 4 | `d5d4165b6` | `lane1-owner-consent-r4` | PASS | Cancellation is checked inside the spawn lock after `activeChildren` and before reservation, and after reservation before remote/local dispatch; an unused reservation settles as `refused/cancelled` (quota/rate restored, pending intent removed) and no controller/transport dispatch occurs. Deterministic `queueMicrotask` cancellation regression passes. All prior closures remain intact; no blocking findings. |

## Final scope verified

- Owner consent path with active-grant bypass, live `exec.agent`, exact approval answer, en/ru question copy with validated target/limits, no timeout, installed error mapping including `ASK_ABORTED`, pending marker, fixed bounded memory-only grant, labels, and post-approval spawn failure retention.
- Consent-only target prevalidation ignoring revoked/expired scope while preserving registration/reachability and active-grant enforcement; local and remote changed-target regressions.
- Write-ahead `managed-children.json` provenance with pending intents before creation, actual returned child id recording and atomic intent clearing on caller/target Hosts, failure/unknown/pending/corrupt fail-closed behavior without overwriting corrupt state, legacy deterministic grammar and explicit legacy-nonmatching unknown-provenance contract, subagent guard, disposed-authority terminal guards, and tests for nonmatching controller-returned ids locally and on targets.
- Installable DSH owner-only exact Fetch routes on `connection.fetch` (`/api/plugins/dsh-studio-session-tools/owner-access` GET and `/revoke` POST) with strict query/body validation, sanitized view, owner-wide selection, automation/child exclusion, and real `HostConnectionService`/`ConnectionAuthentication`/`Peer` admission tests (401 unauthenticated/disposed, 403 cross-origin, 403 exact-route non-owner, 200 owner, 404 unsupported methods).
- Real two-entry integration test mounts both `SessionToolsPlugin` and `RemoteAgentsPlugin` through `ctx.plugin` with a Host-boundary `userQuestions`-compatible answerer stub, exercising local/paired spawn, lifecycle, reject/cancel, revoke, changed targets, restart/unload child refusal, and pending-intent fail-closed.
- Minimal type-only `Omit<Context, 'connection'>` adaptations in `plugin-admin-indicator`/`plugin-observability` plus their generated declarations, needed because pinning `@deepseek-ai/dsh-client-connection` resolves `dsh-api-gateway` client types that augment `Context.connection`; runtime behavior unchanged.

## Notes

- No Remote agents production source changes; Remote agents test-only addition.
- Optional wording note about active grants under corrupt provenance is interpreted as grants stay stored while new creation requires a writable provenance record (write-ahead requirement); accepted as defensible.
- Generated Client build and Client lane files were excluded from this Host review.

Lane 1 is ready for integration. This record is review bookkeeping and changes no reviewed implementation input.
