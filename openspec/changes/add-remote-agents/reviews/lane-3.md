# Lane 3 Review — Remote-agents Host

- Change: `add-remote-agents`
- Worktree: `D:\sa-gh\dsh-setup\.agents\worktrees\add-remote-agents`
- Branch: `add-remote-agents`
- Reviewed commit: `3acf688c2751e929b105de6a385f9e1b93c5a20c`
- Reviewer: `lane3-reviewer` (fresh independent read-only subagent; the lane author is `lead`)
- Review date: 2026-12-28
- Scope: group 3 tasks 3.1–3.8 in `packages/plugin-remote-agents/**`, the shared host-relevant primitives in `packages/mesh-core/**`, and generated/vendored artifacts for those packages.
- Verification environment note: Node `v26.15.1` emitted the repository's unsupported-engine warning, which was environmental and did not affect command results.

## Verdict

**PASS**

No blocking findings remain on the reviewed code commit. The reviewer made no edits and did not write this record.

## Review rounds and blocker closure

### Round 1 — BLOCKED at `b939d29d0`

The first review of the composed Host runtime found six blockers:

1. No real Host network runtime; listener, discovery, peer transport, pairing and remote dispatch existed only in test doubles.
2. Remote lead `open`/`stream`/`prompt` from another PC was not forwarded to the leader.
3. Worker budgets were only enforced by manual `sweep()`/`reconcile()`, and Host wiring had no cost meter.
4. Worker relayed approvals accepted caller-provided trust instead of replicated, quorum-confirmed owner trust.
5. Replicated board state lacked dispatch metadata and resource reservations.
6. Runtime worker activation used the static configured role and did not react to role changes or revocation.

All six were repaired in `6716397b6` and re-reviewed:

1. `src/host/network.ts` now builds real `MeshTransport` (TLS files or PSK key file; loopback-only ephemeral-PSK default) and optional `MeshDiscovery`; `runtime.ts` registers Raft, lead-session, worker, trust and pairing RPC handlers and builds a remote worker directory/proxy; `cluster.ts` exposes peer trust/revocation/voter checks. `host-network.test.ts` covers real loopback listener/discovery start and stop, two-node PSK election/replication, network pairing with human code confirmation, remote worker dispatch and revocation.
2. `lead.ts` accepts a `remoteRelay`; `open`/`stream`/`prompt` on a follower with a known leader forward over authenticated peer RPC, while local leader service tests without a relay still refuse. The network test calls `n2.lead.open/stream/prompt` and observes the n1 leader session with no local proxy.
3. `worker.ts` adds idempotent `start()`/`stop()` periodic budget enforcement (unref'd timer, bounded by `budgetSweepIntervalMs`); `runtime.ts` starts/stops it and `index.ts` wires a session-usage cost meter and budget interval. Tests cover timer-driven time and cost expiry without manual `sweep()` and Host-managed budget expiry.
4. `worker.ts` accepts `ownerTrustProvider` and uses it exclusively for relayed decisions; `cluster.ownerTrustView()` + Raft `quorumConfirmedAt()` combine replicated owner-trust state with active quorum confirmation (leader ignores stale/inactive leases; follower tracks active-leader contact and requires applied==commit). Tests cover leader/follower confirmation and null after quorum loss, valid owner proof accepted through the runtime provider, and fail-closed remote decisions with local owner-UI decisions preserved after cluster stop.
5. `board.ts` adds deterministic `TaskDispatch`/`TaskReservation`, records dispatch and resource reservations on `task.assign`, rejects same-worker conflicts, retains through active/unknown states and clears on terminal outcomes. Tools put the dispatch into the replicated command, start assigned tasks from saved dispatch, and expose it in status/placement. Board/tools tests cover round-trip, malformed dispatch, conflict/release, saved-dispatch restart and duplicate prompt idempotency. Terminal completion now clears attention.
6. `runtime.ts` activates/pauses the worker from replicated `activeRole`, starts/stops its supervisor timer, and rejects work when the local worker is revoked; a periodic `cluster.authorize` peer check marks the local worker revoked and offline on terminal `node-revoked`. Tests cover voter↔both pause/reactivation and remote worker revocation over the network.

### Round 2 — BLOCKED at `6716397b6`

The second review confirmed all six prior blockers closed and raised two new blockers:

1. Host Raft RPC handlers checked only peer trust, not payload identity/membership; a trusted peer could spoof `candidateId`/`leaderId`, and learners accepted `AppendEntries` from non-voters.
2. `cluster.test.ts` still had an intermittent failover/owner-reset flake under stress with `--retry=0`, masked by `retry: 1`.

Both were repaired in `3acf688c2`:

1. `runtime.ts` now requires an object payload, a current voter/joint voter sender (never self), and `candidateId === from` / `leaderId === from` before dispatching to Raft. `raft.ts` requires `leaderIsMember` for learners too, keeping only a narrow bootstrap exception for a fresh self-only learner with no other configured voters/workers. `raft-snapshot.test.ts` proves a learner rejects a non-voting worker leader; `host-network.test.ts` sends real spoofed RequestVote/AppendEntries and worker-as-leader AppendEntries over the mesh and asserts `forbidden`. Leader-side `quorumConfirmedAt` also now requires `lastApplied === commitIndex`.
2. `ServiceCluster` uses a deterministic per-node synchronous in-memory Raft storage (`MemoryClusterStorage`) reused across `restart()`, leaving identity/trust files and direct file-storage tests untouched. The failover test chooses whichever of n2/n3 is active leader instead of hardcoding n2. Root-cause timing in `RaftNode.stop()` now waits for the storage `persistChain` to settle before resolving (without awaiting a hung reducer, preserving stop-aborts-pending-proposals semantics), and the top-level wait helper yields a real-time turn for file-backed election writes. `cluster.test.ts --retry=0` passed 10/10 consecutive runs, including alongside the full suite.

### Final review — PASS at `3acf688c2`

The reviewer re-ran the full relevant suite and targeted stress tests:

- `pnpm exec vitest run packages/plugin-remote-agents/test packages/mesh-core/test packages/plugin-telegram/test` — 42 files, 357/357 tests passed.
- `packages/plugin-remote-agents/test --retry=0` — 9 files, 89/89 tests passed.
- `host-network.test.ts --retry=0` — 3/3 passed in five consecutive runs; learner spoof test 3/3.
- `cluster.test.ts --retry=0` — 10/10 consecutive passes (also run in parallel with the full suite).
- `pnpm exec tsc -p tsconfig.check.json`, Biome check (only pre-existing warning/info), `pnpm gen:check` (865 files), `pnpm validate:repo` (1996 files) — exit code 0.
- `git status --short` and `git diff --exit-code` clean after the review; `lib/**` and setup vendor copies match byte-for-byte.

## Task coverage

- 3.1 scaffold, manifest, fragment/row, module-load test and workspace wiring — verified.
- 3.2 activation lifecycle, identity/pairing/revocation, owner authority, replicated owner trust and proof freshness/apply semantics — verified.
- 3.3 deterministic board reducer, statuses, DAG rules, dispatch/reservations, idempotency and snapshot safety — verified.
- 3.4 lead binding/replacement, lease/session authority, admin guards, remote status/open/stream/prompt relay, seeding and replay/restart proof handling — verified.
- 3.5 tool registration/scope, dependency gating, follow-up/status/placement and multi-session load scenario — verified.
- 3.6 worker supervisor, durable helper sessions, budgets, capacity/resource locks, workspace/worktree isolation, result references and local/relayed approvals — verified.
- 3.7 supervisor persistence/recovery, failover reconciliation, stale fencing, single unacknowledged attention per task and bounded queue headroom — verified.
- 3.8 independent lane review — PASS recorded here on `3acf688c2`.

## Non-blocking observations

- Production `apply` uses the documented fail-closed owner-proof verifier until the profile WebAuthn origin/authenticator verifier seam lands; owner-authorized Host administration remains unavailable in production until then. This is a documented external prerequisite, not a group-3 code blocker.
- `createLeadSessionHost` returns empty `pendingQuestions`/`pendingApprovals` arrays; live pending interaction projection belongs with the Client/acceptance lane.
- `parseDispatch` still permits `workspaceId` and `workspacePath` together for legacy assignments; launch consumers prefer configured workspace resolution and this does not corrupt replicated state.
- A locally revoked worker supervisor remains cached with `revoked: true` until state reset; a fresh pairing/re-add of the same node identity requires local worker-state reset in this version.
- `GitWorkspaceCheckout` keeps its prepared-checkout map in memory, so cleanup after a worker process restart logs a warning and leaves the worktree in place.
- External group 1 DSH seams, group 4 Client UI and live Desktop/Web authenticator acceptance were not part of this lane review.
