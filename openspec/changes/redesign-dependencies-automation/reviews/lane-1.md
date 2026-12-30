# Lane 1 review record

- Change: `redesign-dependencies-automation`
- Lane: 1 — shared placement status and observations
- Implementation commits: `81477ba71`, repair round 1 `ff3db37d2`, repair round 2 `8fde53288`
- Integration merges: `346576eb9`, `4ead0e0ce`, `d2570c0f6`
- Reviewers (independent read-only Codex sessions, none authored the plan or lane):
  - round 1 `codex-lane-1-review` at `81477ba71` — BLOCKED
  - round 2 `codex-lane-1-rereview` at `ff3db37d2` — BLOCKED
  - round 3 `codex-lane-1-rereview-2` at `8fde53288` — PASS
- Preferred reviewer routing: Codex. Redaction: requests contained only repository paths, commits, and planning text; no secrets, tokens, keys, or credentials.

## Verdict

PASS at `8fde53288` — no blocking findings.

## Blocking findings and closure

1. `leadershipSnapshot` derived follower/worker quorum from `leaderId`/`leaseStatus().quorum`, which is `active` and does not prove an active leader lease. Closure:
   - `leadershipSnapshotFromReplication`, Lead/Runtime `leadershipSnapshot()`, and Host wiring now require `quorumConfirmedAt(5000)` for followers/workers; active leader uses its lease; missing/stale/failed confirmation fails closed.
   - Tests cover active leader, live follower (`non-leader-active-leader`, `quorum:true`, `leaderNodeId`), unconfirmed/stale follower, isolated real worker with stale `leaderId`, and two-runtime production wiring.
2. Cluster setup status reader accepted `previouslyConfigured:false` with a disabled `cluster.json` and accepted legacy clusters without mandatory `nodeId` or with invalid key pairs. Closure:
   - Strict writer/reader invariants reject contradictory combinations, require full runtime cluster fields and a matching key pair; fail-closed `unknown` tests cover disabled cluster + fresh flag, missing `nodeId`, corrupt/mismatched keys, and contradictory records.
3. Observation read failure collapsed to an empty list and the next write overwrote retained unacknowledged observations. Closure:
   - Unreadable observations are held pending without overwriting or acking over them; after recovery old and new records merge atomically and remain replayable/acknowledgeable; transient read failure test reproduces and verifies recovery.

## Verified evidence

- `packages/mesh-core/test` + placement/integration/host-runtime suites: 15 files, 172 tests passed (round 2 author run; final reviewer ran 190 tests in 17 files across mesh-core and remote-agents host including lead/host-network).
- `packages/plugin-remote-agents/test/host`: 21 files, 238 tests passed.
- Full-lifecycle multi-session scenario is in `automation-placement-integration.test.ts`; sanitized commands/results in `evidence/lane-1/full-lifecycle.md` and `evidence/lane-1/checks.md`.
- Owned-path boundaries respected; `packages/mesh-core/lib/**` was built locally for tests and excluded from lane commits; serial tail owns generated output.
- Reviewers confirmed `leaseStatus`/`RaftStatus` and existing create/mark/clear/list/error-code contracts remain intact.

## Post-PASS integration addendum

After lane PASS, the serial integration tail added the `stateDir` property to the published `AutomationPlacementService` (`automation-placement.ts`, commit `9d30c311e`) so consumers can resolve the actual Remote agents state directory without assuming the default. Independent read-only reviews (`codex-fix-rereview-2`/`-3`/`-4` and final integration `codex-integration-review-5`) verified the service contract, stateDir propagation, and the full-lifecycle placement suite; final integration verdict PASS is recorded in `reviews/integration-review.md`.
