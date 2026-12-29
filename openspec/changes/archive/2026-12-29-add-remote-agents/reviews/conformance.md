# Conformance mapping draft — task 6.1

Baseline: requested commit `7e2909d3d` on `add-remote-agents`. `origin/main` was fetched for reference without switching the requested review baseline. Another session advanced HEAD during authoring; test names/line references and delta inventory below are resolved from `git show 7e2909d3d:<path>`, not silently credited to later fixes. The supplied owner-acceptance procedure was also read. Only this record is authored. No build, generation, test suite, live-profile or device acceptance was run for this mapping.

This is an evidence map for the lead, **not an independent review PASS**. Tasks **6.1 and 4.8 remain open**. Requirement/scenario titles follow both delta specs verbatim and in source order.

- **A** — implementation and concrete automated test/check mapped. This means coverage at the cited boundary, not a new passing run or physical-device acceptance.
- **P** — implemented with partial evidence; an integration/browser/owner obligation remains **unverified / gap**.
- **G** — open conformance/acceptance gap; available lower-level evidence does not close it.
- Requirement status is the weakest scenario status. Its implementation paths apply to every scenario in that table. Test IDs resolve to exact repository paths and test names in the evidence index. All P/G rows name a gap; counts include both as unverified.

## Coverage counts

| Delta / item | Mapped / total | A | P | G | Unverified (P + G) |
| --- | --- | --- | --- | --- | --- |
| cluster-mesh requirements | 12 / 12 | 12 | 0 | 0 | 0 |
| cluster-mesh scenarios | 42 / 42 | 42 | 0 | 0 | 0 |
| remote-agents requirements | 34 / 34 | 13 | 18 | 3 | 21 |
| remote-agents scenarios | 122 / 122 | 73 | 46 | 3 | 49 |
| Total requirements | 46 / 46 | 25 | 18 | 3 | 21 |
| Total scenarios | 164 / 164 | 115 | 46 | 3 | 49 |

All titles are mapped; unverified means an evidence/behavior gap, not an omitted row. Proposal/design traceability below is separate and does not inflate delta counts.


| Additional mapping inventory | Mapped |
| --- | --- |
| Proposal What Changes goals, including nested bullets | 21 |
| Design goals | 8 |
| Design non-goals | 9 |
| Design decision clauses | 41 |
| Design risk/trade-off mitigations | 17 |
| Migration steps plus rollback | 7 |

## Recorded checks and boundaries

Record paths here are relative to `openspec/changes/add-remote-agents/`. Results are attributed to their records, not re-certified for the requested HEAD.

| Record | Evidence | Boundary / current interpretation |
| --- | --- | --- |
| `reviews/lane-1.md` | Host read model, cursor reset, uncertain stop, historical identity, complete owner context; 144 package tests/typecheck at `ace92bfe4`. | PASS for Host only; virtual/VM authenticator, not hardware. |
| `reviews/lane-2.md` | mesh-core 91, Telegram 175, initial remote-agents 5 tests; migration/restore/packaging checks at `c7578a472`. | Earlier revocation and linked CLI observations must be read with lanes 3/5 repairs. |
| `reviews/lane-3.md` | Composed Host, real loopback RPC, role/revocation, budgets, quorum trust; 357 tests and repeated no-retry checks at `3acf688c2`. | Old external owner-verifier prerequisite superseded by lane-1/plugin-owned verification; not a current upstream blocker. |
| `reviews/lane-4.md` | Client helper/registration tests and repairs through `9a5ceeb68`. | BLOCKERS, not PASS; claim that menus/rename/keyboard/drag code is absent superseded by current code/client-interaction-smoke. Full acceptance still incomplete. |
| `reviews/lane-5.md` | Vendored imports, linked installed restore, disabled setup default, generator/validators at `5851c2a42`. | PASS for delivery boundary only. |
| `reviews/live-web-smoke.md` | Installed DSH Web, virtual WebAuthn bootstrap, real local workspace/session, experimental override/fallback, no console errors. | One PC; no remote panel, remote approval, hardware or Desktop acceptance. |
| `reviews/client-interaction-smoke.md` | Real local menus, workspace/session rename, ArrowDown, local open/fallback. | No real drag/drop gesture; native extra actions/content search not reproduced. |
| `reviews/owner-acceptance-procedure.md` | Required real-device/two-PC checks. | Procedure only; no `reviews/owner-acceptance.md` result present. Never count as executed evidence. |
| `reviews/full-gate.md` | At `a3275677f`: 3587 passed/5 skipped; typecheck, lint, build/gen drift, repo/composition/installer and strict OpenSpec validation recorded green. | Provisional older-tree gate, explicitly not final delivery; no current-HEAD rerun here. |

## Delta requirements and scenarios

### cluster-mesh

#### M1 — Authenticated peer transport

Implementation: `packages/mesh-core/src/transport.ts`.

| ID / kind | Requirement or scenario | Status | Test/check evidence and limit |
| --- | --- | --- | --- |
| M1 requirement | Authenticated peer transport | A | Combined scenario evidence below; implementation paths above. |
| M1.1 scenario | Unknown peer calls a method | A | `mt:284` |
| M1.2 scenario | Sender identity does not match transport identity | A | `mt:320`, `mt:361` |
| M1.3 scenario | Paired peer calls an allowed method | A | `mt:344` |

#### M2 — Independent per-PC pairing and revocation

Implementation: `packages/mesh-core/src/pairing.ts`, `packages/mesh-core/src/transport.ts`.

| ID / kind | Requirement or scenario | Status | Test/check evidence and limit |
| --- | --- | --- | --- |
| M2 requirement | Independent per-PC pairing and revocation | A | Combined scenario evidence below; implementation paths above. |
| M2.1 scenario | Discovery does not enroll a PC | A | `mp:378`, `md:159` |
| M2.2 scenario | Human confirms both sides | A | `mp:106`, `hc:786` |
| M2.3 scenario | Invitation is expired, reused or mismatched | A | `mp:172`, `mp:232`, `mp:272` |
| M2.4 scenario | Join fails after partial exchange | A | `mp:296` |
| M2.5 scenario | A node is revoked and tries to rejoin | A | `mp:320`, `mp:358`, `hc:1011`, `hn:510` |
| M2.6 scenario | Telegram credential is presented | A | `mp:420`, `hc:1061` |
| M2.7 scenario | Pairing needs no Telegram token | A | `mp:77`, `hn:273`, `mk:17` |

#### M3 — Discovery is only a hint

Implementation: `packages/mesh-core/src/discovery.ts`, `packages/mesh-core/src/membership.ts`.

| ID / kind | Requirement or scenario | Status | Test/check evidence and limit |
| --- | --- | --- | --- |
| M3 requirement | Discovery is only a hint | A | Combined scenario evidence below; implementation paths above. |
| M3.1 scenario | Forged or stale announcement | A | `md:159`, `md:177`, `hc:579` |

#### M4 — Pluggable authorization policy

Implementation: `packages/mesh-core/src/policy.ts`, `packages/mesh-core/src/owner.ts`, `packages/mesh-core/src/raft.ts`.

| ID / kind | Requirement or scenario | Status | Test/check evidence and limit |
| --- | --- | --- | --- |
| M4 requirement | Pluggable authorization policy | A | Combined scenario evidence below; implementation paths above. |
| M4.1 scenario | Telegram enrollment policy is preserved | A | `mo:309`, `mm:705` |
| M4.2 scenario | Remote-agents policy rejects an unproven command | A | `hc:1448`, `mm:939` |
| M4.3 scenario | Replicated proof cannot be replayed | A | `mm:726`, `hc:1584` |

#### M5 — Quorum leader election and lease fencing

Implementation: `packages/mesh-core/src/raft.ts`.

| ID / kind | Requirement or scenario | Status | Test/check evidence and limit |
| --- | --- | --- | --- |
| M5 requirement | Quorum leader election and lease fencing | A | Combined scenario evidence below; implementation paths above. |
| M5.1 scenario | Leader loses quorum | A | `mr:292`, `ht:626`, `hw:1110` |
| M5.2 scenario | No quorum | A | `mr:292`, `tr:520` |
| M5.3 scenario | Stale result returns after failover | A | `hw:1004`, `ht:1374` |
| M5.4 scenario | Single voter | A | `mr:280` |

#### M6 — Membership roles and removal

Implementation: `packages/mesh-core/src/membership.ts`, `packages/mesh-core/src/raft.ts`.

| ID / kind | Requirement or scenario | Status | Test/check evidence and limit |
| --- | --- | --- | --- |
| M6 requirement | Membership roles and removal | A | Combined scenario evidence below; implementation paths above. |
| M6.1 scenario | Add a worker | A | `mm:348`, `hc:1938` |
| M6.2 scenario | Remove a voter | A | `mm:424` |
| M6.3 scenario | Worker-only node attempts leadership | A | `mm:642`, `mr:309`, `hn:273` |
| M6.4 scenario | Worker reaches its task capacity | A | `mm:642`, `hc:2028` |

#### M7 — Durable replicated state with snapshot compaction

Implementation: `packages/mesh-core/src/raft.ts`, `packages/mesh-core/src/state-store.ts`, `packages/mesh-core/src/snapshot.ts`, `packages/mesh-core/src/restore.ts`, `packages/mesh-core/src/restore-cli.ts`.

| ID / kind | Requirement or scenario | Status | Test/check evidence and limit |
| --- | --- | --- | --- |
| M7 requirement | Durable replicated state with snapshot compaction | A | Combined scenario evidence below; implementation paths above. |
| M7.1 scenario | Restart from snapshot and tail | A | `mr:382`, `mr:451` |
| M7.2 scenario | Compaction preserves Telegram Hub state | A | `ts:52` |
| M7.3 scenario | Snapshot excludes full transcripts and secrets | A | `mr:425`, `hb:350` |
| M7.4 scenario | Legacy Telegram state is upgraded with backup | A | `ms:226`, `ts:256` |
| M7.5 scenario | Older binary refuses compacted state | A | `ms:606`, `sr:78` |
| M7.6 scenario | Installed restore entry point | A | `sp:39`, `sr:78`, `sr:95` |

#### M8 — Idempotent node session operations

Implementation: `packages/mesh-core/src/adapter.ts`.

| ID / kind | Requirement or scenario | Status | Test/check evidence and limit |
| --- | --- | --- | --- |
| M8 requirement | Idempotent node session operations | A | Combined scenario evidence below; implementation paths above. |
| M8.1 scenario | Retried create | A | `ma:189` |
| M8.2 scenario | Retried prompt | A | `ma:244` |
| M8.3 scenario | Late stop retry | A | `ma:282`, `hm:515` |

#### M9 — Durable node event queue and backpressure

Implementation: `packages/mesh-core/src/event-queue.ts`.

| ID / kind | Requirement or scenario | Status | Test/check evidence and limit |
| --- | --- | --- | --- |
| M9 requirement | Durable node event queue and backpressure | A | Combined scenario evidence below; implementation paths above. |
| M9.1 scenario | Event acknowledgement is lost | A | `me:41` |
| M9.2 scenario | Backlog reaches its bound | A | `me:125`, `me:159`, `hw:1222` |
| M9.3 scenario | All in-flight tasks finish while the leader is offline | A | `me:71`, `me:183` |
| M9.4 scenario | Multiple sequential attention requests while the leader is offline | A | `me:104`, `hw:1222` |

#### M10 — Node question and approval authority

Implementation: `packages/mesh-core/src/interactions.ts`.

| ID / kind | Requirement or scenario | Status | Test/check evidence and limit |
| --- | --- | --- | --- |
| M10 requirement | Node question and approval authority | A | Combined scenario evidence below; implementation paths above. |
| M10.1 scenario | Two answers arrive | A | `mi:139`, `hi:29` |
| M10.2 scenario | Approval expires | A | `mi:354` |

#### M11 — Node RPC authorization and capability advertisement

Implementation: `packages/mesh-core/src/adapter.ts`.

| ID / kind | Requirement or scenario | Status | Test/check evidence and limit |
| --- | --- | --- | --- |
| M11 requirement | Node RPC authorization and capability advertisement | A | Combined scenario evidence below; implementation paths above. |
| M11.1 scenario | Unauthorized workspace request | A | `ma:324`, `ma:394`, `ma:492`, `hm:278` |
| M11.2 scenario | Capabilities reflect configuration | A | `ma:572` |
| M11.3 scenario | Non-leader orchestration RPC | A | `ht:626`, `hc:2237` |

#### M12 — Telegram bridge compatibility through shared core

Implementation: `packages/mesh-core/src/transport.ts`, `packages/mesh-core/src/raft.ts`, `packages/mesh-core/src/adapter.ts`, `packages/mesh-core/src/policy.ts`.

| ID / kind | Requirement or scenario | Status | Test/check evidence and limit |
| --- | --- | --- | --- |
| M12 requirement | Telegram bridge compatibility through shared core | A | Combined scenario evidence below; implementation paths above. |
| M12.1 scenario | Existing Telegram mesh behavior | A | `mo:309`, `ts:52`, `tr:388` |
| M12.2 scenario | Shared core without Telegram | A | `mk:17`, `hn:273` |

### remote-agents

#### R1 — One bound lead session per term

Implementation: `packages/plugin-remote-agents/src/host/lead.ts`, `packages/plugin-remote-agents/src/host/tools.ts`.

| ID / kind | Requirement or scenario | Status | Test/check evidence and limit |
| --- | --- | --- | --- |
| R1 requirement | One bound lead session per term | P | Combined scenario evidence below; implementation paths above. |
| R1.1 scenario | Two sessions on the leader PC | A | `hl:746`, `ht:626` |
| R1.2 scenario | Leadership changes | A | `hl:1667`, `ht:626` |
| R1.3 scenario | Human binds a lead session from another PC | P | `hl:1491`; unverified / gap G1: synthetic worker-owner bind covered; real two-PC ceremony absent. |
| R1.4 scenario | Model, helper or relay node tries to bind | A | `hl:1237`, `ht:560` |

#### R2 — Remote-agents owner-device authority

Implementation: `packages/plugin-remote-agents/src/host/cluster.ts`, `packages/plugin-remote-agents/src/host/owner-verification.ts`.

| ID / kind | Requirement or scenario | Status | Test/check evidence and limit |
| --- | --- | --- | --- |
| R2 requirement | Remote-agents owner-device authority | P | Combined scenario evidence below; implementation paths above. |
| R2.1 scenario | Owner device is enrolled separately | P | `mo:126`, `ho:384`, `hc:1103`; unverified / gap G1: registration/bootstrap covered with simulated or virtual authenticator, not real hardware. |
| R2.2 scenario | Worker PC with owner UI enrolls | P | `hc:2507`, `hl:1491`; unverified / gap G1/G5: worker-role trust update covered; installed second-device enrollment ceremony unverified. |
| R2.3 scenario | Model or helper tries to sign | A | `mo:343`, `ho:384`, `ht:560`: no owner private key or silent signer exists; headless/no-owner-UI hosts have no owner service; every registered model tool is orchestration-only with `additionalProperties: false` and refuses admin/approval fields. Boundary: structural/code-level proof, not a live model file/shell/computer exercise. |
| R2.4 scenario | Relay or replay cannot alter authority | A | `hl:1074`, `hc:2237` |

#### R3 — Plugin-owned loopback owner verification

Implementation: `packages/plugin-remote-agents/src/host/owner-verification.ts`.

| ID / kind | Requirement or scenario | Status | Test/check evidence and limit |
| --- | --- | --- | --- |
| R3 requirement | Plugin-owned loopback owner verification | P | Combined scenario evidence below; implementation paths above. |
| R3.1 scenario | Fixed loopback origin | P | `ho:225`, `ho:236`, `ho:327`; unverified / gap G1: registration/bootstrap covered with simulated or virtual authenticator, not real hardware. |
| R3.2 scenario | Origin changes after enrollment | A | `ho:281`, `hc:759` |
| R3.3 scenario | Owner page is unavailable | P | `ho:353`, `ho:474`, `ho:637`, `cb:11`, `cb:17`; unverified / gap G1: busy port and simulated cancellation/browser errors covered; real OS/authenticator outcomes pending. |
| R3.4 scenario | Verification data does not match | A | `ho:395`, `ho:281` |

#### R4 — Owner-device enrollment and trust updates

Implementation: `packages/plugin-remote-agents/src/host/cluster.ts`, `packages/plugin-remote-agents/src/host/owner-verification.ts`.

| ID / kind | Requirement or scenario | Status | Test/check evidence and limit |
| --- | --- | --- | --- |
| R4 requirement | Owner-device enrollment and trust updates | P | Combined scenario evidence below; implementation paths above. |
| R4.1 scenario | First owner device bootstrap | P | `hc:641`, `ho:236`; unverified / gap G1: registration/bootstrap covered with simulated or virtual authenticator, not real hardware. |
| R4.2 scenario | Add a second owner device | P | `hc:1148`, `mo:178`; unverified / gap G1/G5: worker-role trust update covered; installed second-device enrollment ceremony unverified. |
| R4.3 scenario | Self-enrollment without an existing owner | A | `hc:1148`, `mo:178` |
| R4.4 scenario | Revoke an owner device | A | `hc:1148`, `mo:178` |
| R4.5 scenario | Stable authenticator origin | A | `hc:682`, `hc:759`, `ho:281` |

#### R5 — Owner-device loss recovery limit

Implementation: `packages/plugin-remote-agents/src/host/cluster.ts`.

| ID / kind | Requirement or scenario | Status | Test/check evidence and limit |
| --- | --- | --- | --- |
| R5 requirement | Owner-device loss recovery limit | A | Combined scenario evidence below; implementation paths above. |
| R5.1 scenario | All owner devices are lost | A | `hc:1306` |

#### R6 — Replicated owner decisions

Implementation: `packages/plugin-remote-agents/src/host/cluster.ts`, `packages/plugin-remote-agents/src/host/lead.ts`, `packages/plugin-remote-agents/src/host/runtime.ts`.

| ID / kind | Requirement or scenario | Status | Test/check evidence and limit |
| --- | --- | --- | --- |
| R6 requirement | Replicated owner decisions | A | Combined scenario evidence below; implementation paths above. |
| R6.1 scenario | Replicated role or membership change | A | `hc:1938`, `hc:2370`, `mm:939` |
| R6.2 scenario | Revoked node does not receive updates | A | `hc:2147`, `hn:510` |
| R6.3 scenario | Leader or follower tampers with a command | A | `hc:1448`, `hl:1074` |
| R6.4 scenario | Failover and replay | A | `hc:2370`, `hl:2006` |

#### R7 — Proof freshness and deterministic verification

Implementation: `packages/plugin-remote-agents/src/host/cluster.ts`, `packages/plugin-remote-agents/src/host/lead.ts`, `packages/plugin-remote-agents/src/host/remote-decision.ts`, `packages/plugin-remote-agents/src/host/worker.ts`.

| ID / kind | Requirement or scenario | Status | Test/check evidence and limit |
| --- | --- | --- | --- |
| R7 requirement | Proof freshness and deterministic verification | A | Combined scenario evidence below; implementation paths above. |
| R7.1 scenario | Proof expires after admission | A | `hl:1916` |
| R7.2 scenario | Clock skew across voters | A | `hc:2370`, `mo:231` |
| R7.3 scenario | Expired proof at ingress | A | `hc:2237`, `mi:238` |
| R7.4 scenario | Replay after restart | A | `hl:2006`, `hw:1607` |

#### R8 — Local worker approval authority

Implementation: `packages/plugin-remote-agents/src/host/interaction-bridge.ts`, `packages/plugin-remote-agents/src/host/remote-decision.ts`, `packages/plugin-remote-agents/src/host/worker.ts`.

| ID / kind | Requirement or scenario | Status | Test/check evidence and limit |
| --- | --- | --- | --- |
| R8 requirement | Local worker approval authority | A | Combined scenario evidence below; implementation paths above. |
| R8.1 scenario | Local worker decision | A | `hw:1388`, `ha:305` |

#### R9 — Worker owner-trust freshness

Implementation: `packages/plugin-remote-agents/src/host/runtime.ts`, `packages/plugin-remote-agents/src/host/remote-decision.ts`, `packages/plugin-remote-agents/src/host/worker.ts`.

| ID / kind | Requirement or scenario | Status | Test/check evidence and limit |
| --- | --- | --- | --- |
| R9 requirement | Worker owner-trust freshness | A | `hd:116`, `hd:95`, `hw:1735`, `hw:1801`, `hr:611`, `mr:330`; see the R9.1 boundary note in the lead addendum. |
| R9.1 scenario | Revoked owner key before worker sync | A | `hd:116`, `hw:1801`: a proof from the revoked key is refused with `unknown-owner-device` against trust revision 2 and the pending interaction stays pending; provider confirmation rejects stale/revoked/mismatched views. Network transport of the revocation is covered by the separate cluster replication tests, not this decision test. |
| R9.2 scenario | Partitioned worker has stale trust | A | `hd:95`, `hw:1735`, `hr:611`, `mr:330` |

#### R10 — Human access to the current leader

Implementation: `packages/plugin-remote-agents/src/host/lead.ts`, `packages/plugin-remote-agents/src/host/api.ts`, `packages/plugin-remote-agents/src/client/workspaces.tsx`, `packages/plugin-remote-agents/src/client/session.tsx`.

| ID / kind | Requirement or scenario | Status | Test/check evidence and limit |
| --- | --- | --- | --- |
| R10 requirement | Human access to the current leader | P | Combined scenario evidence below; implementation paths above. |
| R10.1 scenario | Failover while the owner is on the former leader | P | `hl:2204`, `hn:273`; unverified / gap G1/G2: Host follows leader; mounted former-leader Workspaces flow absent. |
| R10.2 scenario | Replacing an existing lead session | P | `hl:932`; unverified / gap G1/G2: Host replacement confirmation enforced; real replacement/cancel ceremony absent. |
| R10.3 scenario | New leader continues from the board | A | `hl:1341` |

#### R11 — Remote lead-session view

Implementation: `packages/plugin-remote-agents/src/host/read-model.ts`, `packages/plugin-remote-agents/src/host/api.ts`, `packages/plugin-remote-agents/src/client/session.tsx`.

| ID / kind | Requirement or scenario | Status | Test/check evidence and limit |
| --- | --- | --- | --- |
| R11 requirement | Remote lead-session view | P | Combined scenario evidence below; implementation paths above. |
| R11.1 scenario | Owner opens the leader from another PC | P | `hl:2089`, `hn:273`, `hm:101`; unverified / gap G1/G2: Host remote session/prompt exercised; full live remote panel flow absent. |
| R11.2 scenario | Remote view shows the lead relation section | P | `ca:52`, `ha:753`; unverified / gap G2: relation data/activity tested; remote lead panel not mounted in acceptance. |
| R11.3 scenario | Reconnect preserves the view | P | `cs:198`, `cs:233`, `hm:175`; unverified / gap G2: cursor/draft helpers tested; mounted reconnect and scroll preservation unverified. |

#### R12 — Replicated orchestration board and task lifecycle

Implementation: `packages/plugin-remote-agents/src/host/board.ts`, `packages/plugin-remote-agents/src/host/runtime.ts`, `packages/plugin-remote-agents/src/host/tools.ts`.

| ID / kind | Requirement or scenario | Status | Test/check evidence and limit |
| --- | --- | --- | --- |
| R12 requirement | Replicated orchestration board and task lifecycle | A | Combined scenario evidence below; implementation paths above. |
| R12.1 scenario | Leader fails after assigning work | A | `hr:552`, `ht:1950` |
| R12.2 scenario | Duplicate command arrives | A | `hb:21`, `ht:2101` |
| R12.3 scenario | Outcome is unknown | A | `hw:2032`, `ht:1374` |

#### R13 — Task dependency graphs

Implementation: `packages/plugin-remote-agents/src/host/board.ts`, `packages/plugin-remote-agents/src/host/tools.ts`.

| ID / kind | Requirement or scenario | Status | Test/check evidence and limit |
| --- | --- | --- | --- |
| R13 requirement | Task dependency graphs | A | Combined scenario evidence below; implementation paths above. |
| R13.1 scenario | Cycle is rejected | A | `hb:158` |
| R13.2 scenario | Dependent task waits for prerequisites | A | `hb:158`, `ht:723` |
| R13.3 scenario | Prerequisite finishes | A | `hb:158` |
| R13.4 scenario | Prerequisite stops or is unknown | A | `hb:262` |
| R13.5 scenario | Dependency added to a running or done task | A | `hb:158` |
| R13.6 scenario | Lead inspects graph state | A | `ht:723` |

#### R14 — Durable helper sessions with follow-up

Implementation: `packages/plugin-remote-agents/src/host/worker.ts`, `packages/plugin-remote-agents/src/host/tools.ts`, `packages/plugin-remote-agents/src/host/read-model.ts`.

| ID / kind | Requirement or scenario | Status | Test/check evidence and limit |
| --- | --- | --- | --- |
| R14 requirement | Durable helper sessions with follow-up | P | Combined scenario evidence below; implementation paths above. |
| R14.1 scenario | Lead sends a follow-up | A | `hw:495`, `ht:1134` |
| R14.2 scenario | Leader fails while a helper works | A | `hw:1110`, `hw:495` |
| R14.3 scenario | Owner continues a helper | P | `ha:241`, `hm:218`; unverified / gap G1/G2: Host remote session/prompt exercised; full live remote panel flow absent. |
| R14.4 scenario | Stop request | A | `ma:282`, `hw:1004` |

#### R15 — Explicit parallel placement and worker capacity

Implementation: `packages/plugin-remote-agents/src/host/worker.ts`, `packages/plugin-remote-agents/src/host/tools.ts`.

| ID / kind | Requirement or scenario | Status | Test/check evidence and limit |
| --- | --- | --- | --- |
| R15 requirement | Explicit parallel placement and worker capacity | A | Combined scenario evidence below; implementation paths above. |
| R15.1 scenario | Parallel tasks on two workers | A | `hw:612`, `ht:1625` |
| R15.2 scenario | Exclusive resource is already held | A | `hw:689`, `hb:492` |
| R15.3 scenario | Worker is saturated or offline | A | `hw:612`, `ht:918` |

#### R16 — Workspace and repository isolation

Implementation: `packages/plugin-remote-agents/src/host/worker.ts`, `packages/plugin-remote-agents/src/host/git-workspace.ts`.

| ID / kind | Requirement or scenario | Status | Test/check evidence and limit |
| --- | --- | --- | --- |
| R16 requirement | Workspace and repository isolation | A | Combined scenario evidence below; implementation paths above. |
| R16.1 scenario | Two tasks on one repository | A | `hg:49`, `hw:736` |
| R16.2 scenario | Requested workspace is unavailable | A | `hw:811`, `hg:122` |
| R16.3 scenario | Results return to the lead | A | `hw:736`, `hg:49` |

#### R17 — Human approval and worker authority

Implementation: `packages/plugin-remote-agents/src/host/worker.ts`, `packages/plugin-remote-agents/src/host/interaction-bridge.ts`, `packages/plugin-remote-agents/src/host/remote-decision.ts`.

| ID / kind | Requirement or scenario | Status | Test/check evidence and limit |
| --- | --- | --- | --- |
| R17 requirement | Human approval and worker authority | P | Combined scenario evidence below; implementation paths above. |
| R17.1 scenario | Lead model attempts approval | A | `ht:560`, `hl:2343` |
| R17.2 scenario | Relay node forwards an unproven decision | A | `hw:1388`, `hd:151` |
| R17.3 scenario | Local worker owner decides | A | `hw:1388`, `ha:305` |
| R17.4 scenario | Human approves inside the helper session | P | `hw:1607`, `hd:82`, `ho:527`; unverified / gap G1/G2: simulated proof/bridge chain; real current-PC browser UV/remote helper continuation absent. |
| R17.5 scenario | Request is denied or expires | A | `hi:56`, `mi:354`, `hi:128` |

#### R18 — Leader failure and task reconciliation

Implementation: `packages/plugin-remote-agents/src/host/lead.ts`, `packages/plugin-remote-agents/src/host/worker.ts`, `packages/plugin-remote-agents/src/host/tools.ts`.

| ID / kind | Requirement or scenario | Status | Test/check evidence and limit |
| --- | --- | --- | --- |
| R18 requirement | Leader failure and task reconciliation | A | Combined scenario evidence below; implementation paths above. |
| R18.1 scenario | Old leader is partitioned | A | `ht:626`, `hw:1110` |
| R18.2 scenario | New leader reconciles in-flight work | A | `hw:1110`, `ht:1374` |
| R18.3 scenario | Stale attempt result arrives | A | `hw:1004` |
| R18.4 scenario | Cancellation is acknowledged | A | `hw:1004` |

#### R19 — Worker-side run limits

Implementation: `packages/plugin-remote-agents/src/host/worker.ts`, `packages/plugin-remote-agents/src/host/runtime.ts`.

| ID / kind | Requirement or scenario | Status | Test/check evidence and limit |
| --- | --- | --- | --- |
| R19 requirement | Worker-side run limits | A | Combined scenario evidence below; implementation paths above. |
| R19.1 scenario | Budget expires while the lead is offline | A | `hw:1941`, `hw:1974`, `hr:422`, `hr:499` |
| R19.2 scenario | Next leader reads the terminal outcome | A | `hw:869`, `ht:1374` |

#### R20 — Remote lead and helper relation sections

Implementation: `packages/plugin-remote-agents/src/host/api.ts`, `packages/plugin-remote-agents/src/client/activities.ts`, `packages/plugin-remote-agents/src/client/session.tsx`, `packages/plugin-remote-agents/src/client/surfaces.ts`.

| ID / kind | Requirement or scenario | Status | Test/check evidence and limit |
| --- | --- | --- | --- |
| R20 requirement | Remote lead and helper relation sections | G | Combined scenario evidence below; implementation paths above. |
| R20.1 scenario | Local lead session has remote helpers | P | `ca:42`, `ca:52`; unverified / gap G2: native activity data/order tested; mounted section/time layout absent. |
| R20.2 scenario | Helper session shows its lead | P | `ca:104`, `ha:458`; unverified / gap G2: native navigation tested; remote helper section/browser route unverified. |
| R20.3 scenario | Ordinary session | P | `ca:143`; unverified / gap G2: test covers native source on read error, not ordinary remote panel rendering. |
| R20.4 scenario | Helpers are empty or cluster unconfigured | A | `ca:158`, `ci:13` |
| R20.5 scenario | User reorders sections | G | `ca:42`; unverified / gap G4: default order tested only; user reorder persistence has no test/check. |
| R20.6 scenario | A helper awaits the human | P | `ca:52`; unverified / gap G2: attention row asserted; section/panel count rendering unverified. |

#### R21 — Remote session identity and selection

Implementation: `packages/plugin-remote-agents/src/host/api.ts`, `packages/plugin-remote-agents/src/client/selection.ts`, `packages/plugin-remote-agents/src/client/state.ts`, `packages/plugin-remote-agents/src/client/activities.ts`, `packages/plugin-remote-agents/src/client/session.tsx`.

| ID / kind | Requirement or scenario | Status | Test/check evidence and limit |
| --- | --- | --- | --- |
| R21 requirement | Remote session identity and selection | P | Combined scenario evidence below; implementation paths above. |
| R21.1 scenario | Open a helper from the relation section | A | `ca:52` |
| R21.2 scenario | Return to the lead | P | `cs:198`, `cf:10`; unverified / gap G2: return stack/focus helpers exist; lead-tree expansion/focus round trip unverified. |
| R21.3 scenario | Same remote session from Workspaces and relation row | A | `ct:89`, `cap:178`, `ha:753` |
| R21.4 scenario | Remote helper is not a local subagent | A | `ca:52`, `hl:2089` |

#### R22 — Stale selection and relation changes

Implementation: `packages/plugin-remote-agents/src/host/api.ts`, `packages/plugin-remote-agents/src/client/state.ts`, `packages/plugin-remote-agents/src/client/session.tsx`.

| ID / kind | Requirement or scenario | Status | Test/check evidence and limit |
| --- | --- | --- | --- |
| R22 requirement | Stale selection and relation changes | P | Combined scenario evidence below; implementation paths above. |
| R22.1 scenario | Rapid selection | A | `cs:223`, `cs:328`, `cs:335` |
| R22.2 scenario | Relation changes while a session is open | P | `ha:458`, `cs:180`; unverified / gap G2: historical address tested; relation change while mounted lacks integration assertion. |

#### R23 — Remote PC workspace tree in Workspaces

Implementation: `packages/plugin-remote-agents/src/host/api.ts`, `packages/plugin-remote-agents/src/host/read-model.ts`, `packages/plugin-remote-agents/src/client/tree.ts`, `packages/plugin-remote-agents/src/client/workspaces.tsx`.

| ID / kind | Requirement or scenario | Status | Test/check evidence and limit |
| --- | --- | --- | --- |
| R23 requirement | Remote PC workspace tree in Workspaces | P | Combined scenario evidence below; implementation paths above. |
| R23.1 scenario | Remote PC shows real contents | P | `hm:101`, `ct:58`, `ha:199`; unverified / gap G1/G2: real read-model fixtures; paired-PC tree browser flow absent. |
| R23.2 scenario | Offline PC stays visible | A | `ha:199`, `ct:75` |
| R23.3 scenario | Local workspaces remain | P | `ci:13`; unverified / gap G3: local tree/open observed in live-web-smoke; full parity remains partial. |
| R23.4 scenario | Same workspace name on two PCs | A | `ct:75`, `ct:89` |
| R23.5 scenario | Empty PC or workspace | P | `ct:66`; unverified / gap G2: matching empty workspace helper covered; empty-PC/no-create rendered state unverified. |
| R23.6 scenario | Reference layout order | P | `ct:89`; unverified / gap G2: composite identity covered; remote-first render/order change not checked. |

#### R24 — Workspaces override with native fallback and local parity

Implementation: `packages/plugin-remote-agents/src/host/cluster.ts`, `packages/plugin-remote-agents/src/client/override.ts`, `packages/plugin-remote-agents/src/client/surfaces.ts`, `packages/plugin-remote-agents/src/client/workspaces.tsx`, `packages/plugin-remote-agents/src/client/workspace-actions.ts`.

| ID / kind | Requirement or scenario | Status | Test/check evidence and limit |
| --- | --- | --- | --- |
| R24 requirement | Workspaces override with native fallback and local parity | G | Combined scenario evidence below; implementation paths above. |
| R24.1 scenario | Disabled or unconfigured plugin | A | `co:39`, `hc:413`, `ci:13` |
| R24.2 scenario | Override fails to render | A | `co:55`, `co:71` |
| R24.3 scenario | Local Workspaces actions still work | G | `cw:9`, `cw:20`, `cw:26`; unverified / gap G3: new browser smoke covers menus/rename/ArrowDown; full native action parity and real drag/drop remain incomplete. |
| R24.4 scenario | Offline PC does not unload the tree | A | `cs:82`, `co:39` |

#### R25 — Remote session view

Implementation: `packages/plugin-remote-agents/src/host/read-model.ts`, `packages/plugin-remote-agents/src/client/surfaces.ts`, `packages/plugin-remote-agents/src/client/session.tsx`.

| ID / kind | Requirement or scenario | Status | Test/check evidence and limit |
| --- | --- | --- | --- |
| R25 requirement | Remote session view | P | Combined scenario evidence below; implementation paths above. |
| R25.1 scenario | Open a real remote session | P | `hm:101`, `ha:241`, `ci:13`; unverified / gap G1/G2: Host remote session/prompt exercised; full live remote panel flow absent. |
| R25.2 scenario | Unsupported operation is hidden | P | `ma:572`, `cx:22`; unverified / gap G2: capability/read-only helpers covered; stop/queue/attachment/fork/archive DOM controls unverified. |

#### R26 — Remote view state and offline behavior

Implementation: `packages/plugin-remote-agents/src/host/api.ts`, `packages/plugin-remote-agents/src/client/state.ts`, `packages/plugin-remote-agents/src/client/session.tsx`, `packages/plugin-remote-agents/src/client/interaction.ts`.

| ID / kind | Requirement or scenario | Status | Test/check evidence and limit |
| --- | --- | --- | --- |
| R26 requirement | Remote view state and offline behavior | P | Combined scenario evidence below; implementation paths above. |
| R26.1 scenario | Offline session is read-only | P | `cx:22`, `cs:198`; unverified / gap G2: offline composer helper and cached state tested; snapshot label/stale running DOM unverified. |
| R26.2 scenario | Reconnect preserves the draft | P | `cx:29`, `cs:198`; unverified / gap G2: draft/retry persistence unit coverage; mounted reconnect/no-autosend unverified. |
| R26.3 scenario | Remote read error | P | `cap:107`, `cs:82`, `ha:199`; unverified / gap G2: node error and cached tree covered; complete remote-error/local-tree browser flow absent. |

#### R27 — Owner verification for remote actions

Implementation: `packages/plugin-remote-agents/src/host/owner-verification.ts`, `packages/plugin-remote-agents/src/host/api.ts`, `packages/plugin-remote-agents/src/host/remote-decision.ts`, `packages/plugin-remote-agents/src/client/session.tsx`, `packages/plugin-remote-agents/src/client/browser.ts`.

| ID / kind | Requirement or scenario | Status | Test/check evidence and limit |
| --- | --- | --- | --- |
| R27 requirement | Owner verification for remote actions | P | Combined scenario evidence below; implementation paths above. |
| R27.1 scenario | Approve a remote action with owner verification | P | `ha:347`, `hd:82`, `ho:527`; unverified / gap G1/G2: simulated proof/bridge chain; real current-PC browser UV/remote helper continuation absent. |
| R27.2 scenario | Verification is unavailable | P | `ho:637`, `ho:474`, `cb:17`, `hd:151`; unverified / gap G1/G2: failure mechanisms covered; complete waiting-card browser failure flow unverified. |
| R27.3 scenario | Local worker owner decision | A | `ha:305`, `hw:1388` |

#### R28 — Remote decision delivery

Implementation: `packages/plugin-remote-agents/src/host/interaction-bridge.ts`, `packages/plugin-remote-agents/src/host/api.ts`, `packages/plugin-remote-agents/src/client/session.tsx`.

| ID / kind | Requirement or scenario | Status | Test/check evidence and limit |
| --- | --- | --- | --- |
| R28 requirement | Remote decision delivery | P | Combined scenario evidence below; implementation paths above. |
| R28.1 scenario | Deny a remote action | A | `hi:56` |
| R28.2 scenario | Decision is not confirmed | P | `ha:404`, `cap:58`; unverified / gap G2: unknown/refused API outcome covered; rendered pending/unknown card not checked. |

#### R29 — Remote workspace and session catalog

Implementation: `packages/plugin-remote-agents/src/host/read-model.ts`, `packages/plugin-remote-agents/src/host/api.ts`.

| ID / kind | Requirement or scenario | Status | Test/check evidence and limit |
| --- | --- | --- | --- |
| R29 requirement | Remote workspace and session catalog | A | Combined scenario evidence below; implementation paths above. |
| R29.1 scenario | Catalog includes non-board sessions | A | `hm:101`, `hm:144`, `hm:557` |

#### R30 — Remote session history and commands

Implementation: `packages/plugin-remote-agents/src/host/read-model.ts`, `packages/plugin-remote-agents/src/host/api.ts`, `packages/plugin-remote-agents/src/client/state.ts`, `packages/plugin-remote-agents/src/client/session.tsx`.

| ID / kind | Requirement or scenario | Status | Test/check evidence and limit |
| --- | --- | --- | --- |
| R30 requirement | Remote session history and commands | A | Combined scenario evidence below; implementation paths above. |
| R30.1 scenario | Unknown delivery outcome | A | `hm:243`, `ha:404`, `cs:58`, `cs:70` |

#### R31 — Pending interaction bridge

Implementation: `packages/plugin-remote-agents/src/host/interaction-bridge.ts`, `packages/plugin-remote-agents/src/host/read-model.ts`, `packages/plugin-remote-agents/src/host/runtime.ts`, `packages/plugin-remote-agents/src/client/session.tsx`.

| ID / kind | Requirement or scenario | Status | Test/check evidence and limit |
| --- | --- | --- | --- |
| R31 requirement | Pending interaction bridge | P | Combined scenario evidence below; implementation paths above. |
| R31.1 scenario | Pending approval is bridged | P | `hi:29`, `hi:86`, `hm:144`; unverified / gap G2: DSH-shaped waterfall and read projection tested; actual remote card not observed. |
| R31.2 scenario | First valid answer wins | A | `hi:29`, `mi:139` |
| R31.3 scenario | Request times out or is cancelled | A | `hi:66`, `hi:128`, `hi:215` |
| R31.4 scenario | Reconnect has no lost events | A | `hi:156`, `hi:185`, `hm:431`, `cs:233` |

#### R32 — Cluster administration and pairing surface

Implementation: `packages/plugin-remote-agents/src/host/api.ts`, `packages/plugin-remote-agents/src/host/cluster.ts`, `packages/plugin-remote-agents/src/host/owner-verification.ts`, `packages/plugin-remote-agents/src/client/settings.tsx`.

| ID / kind | Requirement or scenario | Status | Test/check evidence and limit |
| --- | --- | --- | --- |
| R32 requirement | Cluster administration and pairing surface | G | Combined scenario evidence below; implementation paths above. |
| R32.1 scenario | Enable cluster setup | P | `hc:549`, `hc:641`; unverified / gap G1: registration/bootstrap covered with simulated or virtual authenticator, not real hardware. |
| R32.2 scenario | Enroll an owner device | P | `ho:236`, `mo:343`; unverified / gap G1/G5: worker-role trust update covered; installed second-device enrollment ceremony unverified. |
| R32.3 scenario | Owner loopback service is unavailable | P | `ho:353`; unverified / gap G2: service reports busy/unavailable; settings rendering not browser-checked. |
| R32.4 scenario | Authenticator is unavailable | P | `ho:474`, `ho:637`; unverified / gap G1/G2: simulated cancel/unavailable; real UI retry/alternate authenticator acceptance absent. |
| R32.5 scenario | Approve a joining PC | G | `hc:786`, `hn:273`; unverified / gap G1/G5: core/network pairing tested; installed UI second-member setup and selected-role roster flow not established. |
| R32.6 scenario | Reject or lose a join request | P | `hc:905`, `hc:986`, `ha:743`; unverified / gap G2: backend denial/expiry tested; named UI outcomes not mounted. |
| R32.7 scenario | Change a node role | P | `ha:671`, `ha:721`, `hc:1938`; unverified / gap G1/G2: proof/roster propagation or real loopback revocation checked; physical-PC UI ceremony absent. |
| R32.8 scenario | Revoke a node | P | `hn:510`, `hc:2147`; unverified / gap G1/G2: proof/roster propagation or real loopback revocation checked; physical-PC UI ceremony absent. |
| R32.9 scenario | Non-owner tries administration | A | `hc:1361`, `hl:1237` |

#### R33 — Cluster activation states

Implementation: `packages/plugin-remote-agents/src/host/cluster.ts`, `packages/plugin-remote-agents/src/host/runtime.ts`, `packages/plugin-remote-agents/src/client/surfaces.ts`, `packages/plugin-remote-agents/src/client/override.ts`.

| ID / kind | Requirement or scenario | Status | Test/check evidence and limit |
| --- | --- | --- | --- |
| R33 requirement | Cluster activation states | P | Combined scenario evidence below; implementation paths above. |
| R33.1 scenario | Setup default is disabled | A | `hc:413`, `ci:13`, `sp:14` |
| R33.2 scenario | Plugin enabled before cluster setup | A | `hc:413`, `ci:13` |
| R33.3 scenario | Cluster is configured | A | `hc:549`, `ci:13`, `co:39` |
| R33.4 scenario | Cluster is disabled again | A | `hc:413`, `ci:13`, `co:39` |
| R33.5 scenario | Plugin disabled or absent while configured | P | `co:71`, `ci:13`; unverified / gap G2: registration disposal covered; installed row-disable/absent Client while configured not exercised. |

#### R34 — Offline and no-quorum human states

Implementation: `packages/plugin-remote-agents/src/host/lead.ts`, `packages/plugin-remote-agents/src/host/api.ts`, `packages/plugin-remote-agents/src/client/state.ts`, `packages/plugin-remote-agents/src/client/session.tsx`, `packages/plugin-remote-agents/src/client/workspaces.tsx`.

| ID / kind | Requirement or scenario | Status | Test/check evidence and limit |
| --- | --- | --- | --- |
| R34 requirement | Offline and no-quorum human states | P | Combined scenario evidence below; implementation paths above. |
| R34.1 scenario | No quorum | P | `hl:2204`; unverified / gap G2: Host refuses no-quorum binding; actual controls/card no-quorum display unverified. |
| R34.2 scenario | Disconnected former leader | P | `hl:2204`, `cx:22`; unverified / gap G2: no-proxy and read-only helpers tested; combined disconnected view not exercised. |
| R34.3 scenario | Connectivity returns | P | `hl:2204`, `cs:198`; unverified / gap G2: leader update and stored drafts covered separately; mounted explicit-retry flow absent. |
| R34.4 scenario | Remote PC goes offline with a draft open | P | `cx:22`, `cx:29`, `cs:198`; unverified / gap G2: offline helper coverage only; actual remote decision disable/reconnect absent. |
| R34.5 scenario | Helper view loses connection | P | `hm:175`, `cs:198`, `cs:233`; unverified / gap G2: cursor/draft state covered; helper browser disconnect/retry unverified. |

Additional requirement-level checks: M12 uses the recorded complete Telegram suite in lane-2/lane-3, not just snapshot/lease tests. R30 also uses `hm:175`, `hm:218`, `hm:515` for paging, durable prompt flush and retry fencing. R33 setup defaults are checked by lane-5/full-gate composition and installer checks. R33 configured Workspaces registration still requires the explicit experimental flag, as specified by R24/design. R15 parallel-worker tests use two worker harnesses, not physical PCs.

## Automated evidence index

IDs are stable within this draft. Paths/lines refer to the baseline commit. Names are literal test titles; a helper test does not certify an entire live UI flow.

| ID | Test file and exact test name |
| --- | --- |
| mt:284 | `packages/mesh-core/test/transport.test.ts:284` — rejects unauthenticated and unknown peers before handlers run |
| mt:320 | `packages/mesh-core/test/transport.test.ts:320` — rejects an envelope sender that differs from the TLS certificate identity |
| mt:361 | `packages/mesh-core/test/transport.test.ts:361` — binds the envelope sender to the authenticated PSK identity |
| mt:344 | `packages/mesh-core/test/transport.test.ts:344` — lets a paired authorized peer call a handler with its authenticated identity |
| mp:378 | `packages/mesh-core/test/pairing.test.ts:378` — does not pair from discovery announcements |
| md:159 | `packages/mesh-core/test/discovery.test.ts:159` — offers candidates without enrolling them in trust |
| mp:106 | `packages/mesh-core/test/pairing.test.ts:106` — requires explicit confirmation on both sides before committing trust |
| hc:786 | `packages/plugin-remote-agents/test/host/cluster.test.ts:786` — pairs two PCs with matching human confirmation and persists only public trust state |
| mp:172 | `packages/mesh-core/test/pairing.test.ts:172` — rejects mismatched codes and forged or mismatched confirmations without trust |
| mp:232 | `packages/mesh-core/test/pairing.test.ts:232` — rejects expired invitations and requires a fresh invitation |
| mp:272 | `packages/mesh-core/test/pairing.test.ts:272` — rejects reused invitations and commit attempts for a second node |
| mp:296 | `packages/mesh-core/test/pairing.test.ts:296` — leaves no trust after a failed join and allows a fresh invitation to retry |
| mp:320 | `packages/mesh-core/test/pairing.test.ts:320` — revokes a node and its old credential until a fresh human-confirmed pairing |
| mp:358 | `packages/mesh-core/test/pairing.test.ts:358` — rejects old credentials after re-pairing and issues a new credential |
| hc:1011 | `packages/plugin-remote-agents/test/host/cluster.test.ts:1011` — rejects revoked nodes, gives them no further access and allows only fresh pairing to re-add them |
| hn:510 | `packages/plugin-remote-agents/test/host/host-network.test.ts:510` — revokes a remote worker node and stops its local worker on replicated revocation |
| mp:420 | `packages/mesh-core/test/pairing.test.ts:420` — rejects Telegram-derived secrets, never stores them and never logs them |
| hc:1061 | `packages/plugin-remote-agents/test/host/cluster.test.ts:1061` — never accepts Telegram-derived credentials or writes a Telegram token to state |
| mp:77 | `packages/mesh-core/test/pairing.test.ts:77` — creates independent per-PC Ed25519 identities and matching fingerprints and codes |
| hn:273 | `packages/plugin-remote-agents/test/host/host-network.test.ts:273` — elects a leader over real peer RPC, forwards remote lead session calls and dispatches work to a remote worker |
| mk:17 | `packages/mesh-core/test/package.test.ts:17` — loads directly without a Telegram dependency |
| md:177 | `packages/mesh-core/test/discovery.test.ts:177` — rejects forged, stale, malformed, oversized and self announcements |
| hc:579 | `packages/plugin-remote-agents/test/host/cluster.test.ts:579` — treats discovery announcements only as admin candidates and never enrolls or changes membership |
| mo:309 | `packages/mesh-core/test/owner-policy.test.ts:309` — publishes a pluggable policy hook and keeps Telegram enrollment free of owner proofs |
| mm:705 | `packages/mesh-core/test/membership.test.ts:705` — keeps membership usable without proofs and with an allow-all policy |
| hc:1448 | `packages/plugin-remote-agents/test/host/cluster.test.ts:1448` — reduces tampered or unproven leader proposals without changing replicated state |
| mm:939 | `packages/mesh-core/test/membership.test.ts:939` — rejects a tampered replicated config entry during apply |
| mm:726 | `packages/mesh-core/test/membership.test.ts:726` — checks freshness at ingress, applies deterministically across clock skew, and rejects replay after failover and restart |
| hc:1584 | `packages/plugin-remote-agents/test/host/cluster.test.ts:1584` — persists owner trust in transcript-free snapshots and restores consumed proof ids |
| mr:292 | `packages/mesh-core/test/raft-snapshot.test.ts:292` — pauses and fences leadership when quorum is lost |
| ht:626 | `packages/plugin-remote-agents/test/host/tools.test.ts:626` — refuses every non-bound, stale, offline and no-quorum caller before mutation |
| hw:1110 | `packages/plugin-remote-agents/test/host/worker.test.ts:1110` — reconciles failover without reassigning and refuses stale leader calls |
| tr:520 | `packages/plugin-telegram/test/mesh-raft.test.ts:520` — keeps a 2-node quorum unavailable while one node is down and never fails over |
| hw:1004 | `packages/plugin-remote-agents/test/host/worker.test.ts:1004` — acknowledges cancellation only after worker confirmation and fences stale results |
| ht:1374 | `packages/plugin-remote-agents/test/host/tools.test.ts:1374` — reconciles stale and unknown outcomes without bypassing worker fencing or budgets |
| mr:280 | `packages/mesh-core/test/raft-snapshot.test.ts:280` — elects a single voter immediately and applies committed commands |
| mm:348 | `packages/mesh-core/test/membership.test.ts:348` — adds and removes workers without changing voters or quorum and derives roles |
| hc:1938 | `packages/plugin-remote-agents/test/host/cluster.test.ts:1938` — adds and removes workers and changes roles through proof-carrying Raft membership without changing quorum |
| mm:424 | `packages/mesh-core/test/membership.test.ts:424` — removes a voter through joint consensus and the removed node cannot vote or lead |
| mm:642 | `packages/mesh-core/test/membership.test.ts:642` — refuses worker-only leadership and keeps quorum stable when a worker-only node is saturated |
| mr:309 | `packages/mesh-core/test/raft-snapshot.test.ts:309` — rejects AppendEntries from a non-voting worker on a learner |
| hc:2028 | `packages/plugin-remote-agents/test/host/cluster.test.ts:2028` — keeps quorum stable for a saturated worker and blocks removed workers and voters |
| mr:382 | `packages/mesh-core/test/raft-snapshot.test.ts:382` — compacts applied entries into a complete snapshot and restores snapshot plus tail |
| mr:451 | `packages/mesh-core/test/raft-snapshot.test.ts:451` — catches a lagging follower up with a compacted snapshot and tail |
| ts:52 | `packages/plugin-telegram/test/mesh-snapshot.test.ts:52` — compacts and restores complete Hub state without transcripts, attachments or secrets |
| mr:425 | `packages/mesh-core/test/raft-snapshot.test.ts:425` — rejects snapshots carrying transcripts, attachments, private keys or credentials |
| hb:350 | `packages/plugin-remote-agents/test/host/board.test.ts:350` — keeps snapshots transcript-free and preserves deterministic state through the reducer |
| ms:226 | `packages/mesh-core/test/state-store.test.ts:226` — writes a verified pre-compaction backup before replacing legacy state with v2 |
| ts:256 | `packages/plugin-telegram/test/mesh-snapshot.test.ts:256` — loads a legacy Telegram Raft file, backs it up before v2, and restores the rollback state |
| ms:606 | `packages/mesh-core/test/state-store.test.ts:606` — v2 state has no top-level legacy log field and is rejected by the old reader |
| sr:78 | `scripts/test/restore-mesh-state.test.ts:78` — backups a legacy file, refuses it to an old reader, then restores via the installed entry point |
| sp:39 | `scripts/test/standalone-mesh-core.test.ts:39` — resolves and runs the installed restore entry point from the generated setup bundle |
| sr:95 | `scripts/test/restore-mesh-state.test.ts:95` — restores an installed setup through the root repository wrapper |
| ma:189 | `packages/mesh-core/test/adapter.test.ts:189` — returns the same session id for a retried create without creating another session |
| ma:244 | `packages/mesh-core/test/adapter.test.ts:244` — delivers a prompt at most once and returns the recorded outcome across retries and restart |
| ma:282 | `packages/mesh-core/test/adapter.test.ts:282` — keeps a late stop retry pinned to the observed run and never stops a later run |
| hm:515 | `packages/plugin-remote-agents/test/host/read-model.test.ts:515` — never cancels a later run when retrying an uncertain stop |
| me:41 | `packages/mesh-core/test/event-queue.test.ts:41` — keeps events until acknowledged and replays them after restart without duplicates |
| me:125 | `packages/mesh-core/test/event-queue.test.ts:125` — coalesces routine progress by key and enforces byte headroom |
| me:159 | `packages/mesh-core/test/event-queue.test.ts:159` — returns queue-full when bounded progress records exhaust unreserved bytes |
| hw:1222 | `packages/plugin-remote-agents/test/host/worker.test.ts:1222` — allows one unacknowledged attention per task and applies reserved-headroom backpressure |
| me:71 | `packages/mesh-core/test/event-queue.test.ts:71` — reserves attention and terminal headroom and survives all tasks finishing offline |
| me:183 | `packages/mesh-core/test/event-queue.test.ts:183` — keeps maximum-size attention and terminal records for every task at the byte cap |
| me:104 | `packages/mesh-core/test/event-queue.test.ts:104` — allows only one unacknowledged attention record per task and unblocks after acknowledgement |
| mi:139 | `packages/mesh-core/test/interactions.test.ts:139` — lets the first local or remote answer win and rejects the other |
| hi:29 | `packages/plugin-remote-agents/test/host/interaction-bridge.test.ts:29` — holds a watched approval and delivers the first decision to the original request |
| mi:354 | `packages/mesh-core/test/interactions.test.ts:354` — fails closed when a request expires |
| ma:324 | `packages/mesh-core/test/adapter.test.ts:324` — refuses unauthorized peers, callers and out-of-scope sessions before touching resources |
| ma:394 | `packages/mesh-core/test/adapter.test.ts:394` — enforces configured workspace roots and workspace/caller scope before resolving or creating |
| ma:492 | `packages/mesh-core/test/adapter.test.ts:492` — refuses cold title and prompt outside allowed roots or caller workspace before controller access |
| hm:278 | `packages/plugin-remote-agents/test/host/read-model.test.ts:278` — enforces the configured workspace scope on catalog, history, watch and commands |
| ma:572 | `packages/mesh-core/test/adapter.test.ts:572` — advertises only supported operations, configured workspaces, presets, capacity and limits |
| hc:2237 | `packages/plugin-remote-agents/test/host/cluster.test.ts:2237` — rejects missing, tampered, expired and replayed membership and owner-trust commands |
| tr:388 | `packages/plugin-telegram/test/mesh-raft.test.ts:388` — fails over a partitioned leader without active-lease overlap and catches it up after healing |
| hl:746 | `packages/plugin-remote-agents/test/host/lead.test.ts:746` — binds one lead session per active term and refuses other local, helper and remote callers |
| hl:1667 | `packages/plugin-remote-agents/test/host/lead.test.ts:1667` — replicates owner keys, binding proofs and consumed ids through clock skew, failover and restart |
| hl:1491 | `packages/plugin-remote-agents/test/host/lead.test.ts:1491` — enrolls a worker-role owner UI, lets it bind and replace, propagates roles and revokes with terminal rejection |
| hl:1237 | `packages/plugin-remote-agents/test/host/lead.test.ts:1237` — keeps the admin channel human-only and separates it from the lead tool authority |
| ht:560 | `packages/plugin-remote-agents/test/host/tools.test.ts:560` — registers only strict model orchestration tools and refuses admin or approval fields |
| mo:126 | `packages/mesh-core/test/owner-policy.test.ts:126` — bootstraps only by explicit local confirmation on an unconfigured owner UI regardless of role |
| ho:384 | `packages/plugin-remote-agents/test/host/owner-verification.test.ts:384` — does not create an owner service without an owner UI |
| hc:1103 | `packages/plugin-remote-agents/test/host/cluster.test.ts:1103` — bootstraps owner trust on explicit local confirmation even on a worker-role PC and keeps no owner key or signer |
| hc:2507 | `packages/plugin-remote-agents/test/host/cluster.test.ts:2507` — enrolls an owner device on a worker-role PC with an owner UI and accepts its administration proof |
| mo:343 | `packages/mesh-core/test/owner-policy.test.ts:343` — holds public keys only and exposes no owner signer |
| hl:1074 | `packages/plugin-remote-agents/test/host/lead.test.ts:1074` — rejects expired, untrusted, tampered, replayed and stale proofs and tampered leader proposals |
| ho:225 | `packages/plugin-remote-agents/test/host/owner-verification.test.ts:225` — resolves only a fixed loopback origin and matching RP ID |
| ho:236 | `packages/plugin-remote-agents/test/host/owner-verification.test.ts:236` — verifies registration and produces an assertion proof any voter can check |
| ho:327 | `packages/plugin-remote-agents/test/host/owner-verification.test.ts:327` — serves the owner page and posts a registration over the fixed origin |
| ho:281 | `packages/plugin-remote-agents/test/host/owner-verification.test.ts:281` — rejects tampered assertions, wrong origin or RP ID, and replay of a closed ceremony |
| hc:759 | `packages/plugin-remote-agents/test/host/cluster.test.ts:759` — keeps the stable relying-party origin across restarts |
| ho:353 | `packages/plugin-remote-agents/test/host/owner-verification.test.ts:353` — reports a busy port and expired verification as explicit unavailable states |
| ho:474 | `packages/plugin-remote-agents/test/host/owner-verification.test.ts:474` — reports browser cancellation and missing-browser failures and shows owner context |
| ho:637 | `packages/plugin-remote-agents/test/host/owner-verification.test.ts:637` — reports unavailable WebAuthn and authenticator cancellation from the served page |
| cb:11 | `packages/plugin-remote-agents/test/client/browser.test.ts:11` — reports a missing browser instead of waiting for verification |
| cb:17 | `packages/plugin-remote-agents/test/client/browser.test.ts:17` — treats a blocked popup as missing browser and detaches the opener on success |
| ho:395 | `packages/plugin-remote-agents/test/host/owner-verification.test.ts:395` — rejects wrong UP/UV flags, challenge, origin, RP hash and unsupported COSE keys |
| hc:641 | `packages/plugin-remote-agents/test/host/cluster.test.ts:641` — requires local confirmation and an owner UI for the first owner key |
| hc:1148 | `packages/plugin-remote-agents/test/host/cluster.test.ts:1148` — requires proof from an already-trusted owner for later owner-device add and remove |
| mo:178 | `packages/mesh-core/test/owner-policy.test.ts:178` — requires proof from an already-trusted owner to add or remove a device |
| hc:682 | `packages/plugin-remote-agents/test/host/cluster.test.ts:682` — rejects non-verified, origin-mismatched and unverifiable owner registrations |
| hc:1306 | `packages/plugin-remote-agents/test/host/cluster.test.ts:1306` — blocks owner administration after the last owner key is removed and recovers only by local reset |
| hc:2370 | `packages/plugin-remote-agents/test/host/cluster.test.ts:2370` — replicates owner trust and membership proofs across clock skew, failover and restart |
| hc:2147 | `packages/plugin-remote-agents/test/host/cluster.test.ts:2147` — revokes a worker and a voter through proof-carrying commands and blocks them until fresh pairing |
| hl:2006 | `packages/plugin-remote-agents/test/host/lead.test.ts:2006` — persists owner keys, consumed proof ids and the lead binding across snapshot restart |
| hl:1916 | `packages/plugin-remote-agents/test/host/lead.test.ts:1916` — commits a proof admitted before expiry after failover despite voter clock skew |
| mo:231 | `packages/mesh-core/test/owner-policy.test.ts:231` — checks freshness at ingress but applies deterministically without wall-clock rejection |
| mi:238 | `packages/mesh-core/test/interactions.test.ts:238` — rejects unproven, expired, wrong-target and stale-trust decisions while local UI still works |
| hw:1607 | `packages/plugin-remote-agents/test/host/worker.test.ts:1607` — accepts a fresh proven owner decision once and rejects durable proof replay after restart |
| hw:1388 | `packages/plugin-remote-agents/test/host/worker.test.ts:1388` — accepts local worker owner UI decisions without proof and refuses unproven relayed decisions |
| ha:305 | `packages/plugin-remote-agents/test/host/api.test.ts:305` — uses local owner authority for local decisions and requires proof for remote ones |
| hd:116 | `packages/plugin-remote-agents/test/host/remote-decision.test.ts:116` — refuses a proof from an owner key revoked before the worker trust sync |
| hw:1801 | `packages/plugin-remote-agents/test/host/worker.test.ts:1801` — uses provider trust over caller trust and rejects stale, revoked or mismatched confirmations |
| hd:95 | `packages/plugin-remote-agents/test/host/remote-decision.test.ts:95` — fails closed when the host is partitioned or its trust confirmation is stale |
| hw:1735 | `packages/plugin-remote-agents/test/host/worker.test.ts:1735` — fails closed when the owner trust provider is missing, unconfirmed or throws while local decisions work |
| hr:611 | `packages/plugin-remote-agents/test/host/host-runtime.test.ts:611` — uses replicated quorum-confirmed owner trust for worker decisions and reacts to role changes |
| mr:330 | `packages/mesh-core/test/raft-snapshot.test.ts:330` — confirms replicated owner-trust currency only under an active quorum lease |
| hl:2204 | `packages/plugin-remote-agents/test/host/lead.test.ts:2204` — reports unavailable when there is no quorum, disables local leader creation and follows the new leader after reconnect |
| hl:932 | `packages/plugin-remote-agents/test/host/lead.test.ts:932` — requires explicit replacement confirmation naming the current leader and session |
| hl:1341 | `packages/plugin-remote-agents/test/host/lead.test.ts:1341` — seeds a newly bound lead session from the replicated board without the prior transcript |
| hl:2089 | `packages/plugin-remote-agents/test/host/lead.test.ts:2089` — serves remote status/open/stream/prompt from another paired PC without a local proxy session |
| hm:101 | `packages/plugin-remote-agents/test/host/read-model.test.ts:101` — builds the real workspace and session catalog including subagents and relation links |
| ca:52 | `packages/plugin-remote-agents/test/client/activities.test.ts:52` — lists remote helpers for a lead and opens the remote session view on click |
| ha:753 | `packages/plugin-remote-agents/test/host/api.test.ts:753` — resolves relations by full remote session address even when a local session shares the id |
| cs:198 | `packages/plugin-remote-agents/test/client/state.test.ts:198` — persists offline retry state and the remote return stack across view unmounts |
| cs:233 | `packages/plugin-remote-agents/test/client/state.test.ts:233` — merges cursor deltas once and replaces history on reset |
| hm:175 | `packages/plugin-remote-agents/test/host/read-model.test.ts:175` — pages history by cursor and resets explicitly when a cursor cannot be resumed |
| hr:552 | `packages/plugin-remote-agents/test/host/host-runtime.test.ts:552` — restores the board and owner trust through the same composed Raft state on restart |
| ht:1950 | `packages/plugin-remote-agents/test/host/tools.test.ts:1950` — replicates assignment dispatch and reservations and recovers saved dispatch after failover |
| hb:21 | `packages/plugin-remote-agents/test/host/board.test.ts:21` — binds one current lead and runs a task through every lifecycle state idempotently |
| ht:2101 | `packages/plugin-remote-agents/test/host/tools.test.ts:2101` — returns a recorded prompt command result instead of repeating a worker follow-up |
| hw:2032 | `packages/plugin-remote-agents/test/host/worker.test.ts:2032` — never reports a helper result as done without a worker-observed terminal outcome |
| hb:158 | `packages/plugin-remote-agents/test/host/board.test.ts:158` — rejects self, unknown and cyclic edges and gates work on prerequisites |
| ht:723 | `packages/plugin-remote-agents/test/host/tools.test.ts:723` — enforces dependency gating and exposes blocked reasons and unsatisfied prerequisites |
| hb:262 | `packages/plugin-remote-agents/test/host/board.test.ts:262` — keeps dependents blocked when a prerequisite stops or is unknown until reconciled or unlinked |
| hw:495 | `packages/plugin-remote-agents/test/host/worker.test.ts:495` — creates durable helper sessions, reuses them for prompts/follow-ups and survives restart |
| ht:1134 | `packages/plugin-remote-agents/test/host/tools.test.ts:1134` — delivers follow-ups to the same helper session, handles attention, and waits for events |
| ha:241 | `packages/plugin-remote-agents/test/host/api.test.ts:241` — reads local and remote sessions and addresses prompts and stops to the owning PC |
| hm:218 | `packages/plugin-remote-agents/test/host/read-model.test.ts:218` — delivers addressed prompts with request-id dedupe and real flushes |
| hw:612 | `packages/plugin-remote-agents/test/host/worker.test.ts:612` — runs parallel tasks on different workers and refuses saturated or offline workers |
| ht:1625 | `packages/plugin-remote-agents/test/host/tools.test.ts:1625` — runs two lead sessions and two remote helpers through concurrent prompts, approvals, stops and failover without leakage |
| hw:689 | `packages/plugin-remote-agents/test/host/worker.test.ts:689` — enforces exclusive resource reservations until release |
| hb:492 | `packages/plugin-remote-agents/test/host/board.test.ts:492` — rejects malformed dispatch and reserved resource conflicts deterministically |
| ht:918 | `packages/plugin-remote-agents/test/host/tools.test.ts:918` — places tasks by explicit worker or constraints and exposes live capacity and refusals |
| hg:49 | `packages/plugin-remote-agents/test/host/git-workspace.test.ts:49` — creates isolated attempt worktrees at the pinned commit, collects results and cleans up |
| hw:736 | `packages/plugin-remote-agents/test/host/worker.test.ts:736` — isolates repo tasks in per-task worktrees and returns commit/branch references |
| hw:811 | `packages/plugin-remote-agents/test/host/worker.test.ts:811` — refuses missing or disallowed workspaces without preparing files or sessions |
| hg:122 | `packages/plugin-remote-agents/test/host/git-workspace.test.ts:122` — refuses invalid commits, branch conflicts and cleanup of an unprepared path |
| hl:2343 | `packages/plugin-remote-agents/test/host/lead.test.ts:2343` — requires owner-device proof for remote approvals while local worker owner UI decisions need none |
| hd:151 | `packages/plugin-remote-agents/test/host/remote-decision.test.ts:151` — requires owner proof for a new remote decision |
| hd:82 | `packages/plugin-remote-agents/test/host/remote-decision.test.ts:82` — accepts a fresh proof against quorum-confirmed trust exactly once |
| ho:527 | `packages/plugin-remote-agents/test/host/owner-verification.test.ts:527` — runs the served owner page against a strict WebAuthn boundary and completes an assertion |
| hi:56 | `packages/plugin-remote-agents/test/host/interaction-bridge.test.ts:56` — denial rejects the approval but leaves the session running |
| hi:128 | `packages/plugin-remote-agents/test/host/interaction-bridge.test.ts:128` — records a timeout reason from the DSH deadline abort and exposes expiresAt |
| hw:1941 | `packages/plugin-remote-agents/test/host/worker.test.ts:1941` — enforces time budgets autonomously on the background sweep timer |
| hw:1974 | `packages/plugin-remote-agents/test/host/worker.test.ts:1974` — enforces cost budgets autonomously from the injected meter |
| hr:422 | `packages/plugin-remote-agents/test/host/host-runtime.test.ts:422` — enforces worker budgets autonomously after the Host starts the supervisor timer |
| hr:499 | `packages/plugin-remote-agents/test/host/host-runtime.test.ts:499` — meters real DSH assistant usage into worker cost budget units |
| hw:869 | `packages/plugin-remote-agents/test/host/worker.test.ts:869` — enforces time budgets offline and lets the next leader read the terminal outcome |
| ca:42 | `packages/plugin-remote-agents/test/client/activities.test.ts:42` — registers lead and helper sections after Subagents at orders 210 and 211 |
| ca:104 | `packages/plugin-remote-agents/test/client/activities.test.ts:104` — lists the local lead for a helper and opens the native Conversation locally |
| ha:458 | `packages/plugin-remote-agents/test/host/api.test.ts:458` — resolves historical lead endpoints by stored node/profile/instance, not by current role |
| ca:143 | `packages/plugin-remote-agents/test/client/activities.test.ts:143` — hides both sections for ordinary sessions and keeps the last rows offline |
| ca:158 | `packages/plugin-remote-agents/test/client/activities.test.ts:158` — hides an empty lead section even when the session is the bound lead |
| ci:13 | `packages/plugin-remote-agents/test/client/index.test.ts:13` — declares the package identity and registers its slot surfaces with flag fallback |
| cf:10 | `packages/plugin-remote-agents/test/client/focus.test.ts:10` — restores focus to the initiating control after the UI updates |
| ct:89 | `packages/plugin-remote-agents/test/client/tree.test.ts:89` — builds and compares composite cluster/node/profile/instance/session targets |
| cap:178 | `packages/plugin-remote-agents/test/client/api.test.ts:178` — addresses relation queries to the remote node, profile and instance |
| cs:223 | `packages/plugin-remote-agents/test/client/state.test.ts:223` — ignores an older request after a newer selection or refresh begins |
| cs:328 | `packages/plugin-remote-agents/test/client/state.test.ts:328` — rejects an older-page response after unmount, invalidation or a changed baseline |
| cs:335 | `packages/plugin-remote-agents/test/client/state.test.ts:335` — does not let an older request clear the loading state of a newer page request |
| cs:180 | `packages/plugin-remote-agents/test/client/state.test.ts:180` — keys drafts and caches by cluster, node, profile, instance and session |
| ct:58 | `packages/plugin-remote-agents/test/client/tree.test.ts:58` — shows real workspace contents and sorts attention, running, then completed sessions |
| ha:199 | `packages/plugin-remote-agents/test/host/api.test.ts:199` — probes paired PCs, caches a last-known catalog and keeps the PC visible offline |
| ct:75 | `packages/plugin-remote-agents/test/client/tree.test.ts:75` — keeps same-named workspaces on different PCs distinct and retains offline catalog rows |
| ct:66 | `packages/plugin-remote-agents/test/client/tree.test.ts:66` — filters by workspace or session title and keeps explicit empty rows for matching workspaces |
| co:39 | `packages/plugin-remote-agents/test/client/override.test.ts:39` — registers the exact lower-priority slot only while wanted |
| hc:413 | `packages/plugin-remote-agents/test/host/cluster.test.ts:413` — starts no network services while disabled or unconfigured and stops them cleanly on disable |
| co:55 | `packages/plugin-remote-agents/test/client/override.test.ts:55` — releases on render failure and retries only after the flag becomes unwanted and wanted again |
| co:71 | `packages/plugin-remote-agents/test/client/override.test.ts:71` — stops releasing and re-registering after unload |
| cw:9 | `packages/plugin-remote-agents/test/client/workspace-actions.test.ts:9` — moves keyboard focus through tree rows and clamps at the edges |
| cw:20 | `packages/plugin-remote-agents/test/client/workspace-actions.test.ts:20` — trims rename input and ignores empty or unchanged titles |
| cw:26 | `packages/plugin-remote-agents/test/client/workspace-actions.test.ts:26` — maps local drags to durable workspace/session reorder operations |
| cs:82 | `packages/plugin-remote-agents/test/client/state.test.ts:82` — exposes loading, then configured catalog, and retains the last catalog on read error |
| cx:22 | `packages/plugin-remote-agents/test/client/interaction.test.ts:22` — keeps the composer read-only offline or when the remote Host cannot prompt |
| cx:29 | `packages/plugin-remote-agents/test/client/interaction.test.ts:29` — preserves a draft per remote address outside the local session store |
| cap:107 | `packages/plugin-remote-agents/test/client/api.test.ts:107` — reports API errors with code and node and begins owner/admin ceremonies |
| ha:347 | `packages/plugin-remote-agents/test/host/api.test.ts:347` — begins a loopback assertion bound to the exact remote decision |
| ha:404 | `packages/plugin-remote-agents/test/host/api.test.ts:404` — returns addressed unknown/refused outcomes on uncertain delivery instead of false success |
| cap:58 | `packages/plugin-remote-agents/test/client/api.test.ts:58` — posts addressed commands and keeps explicit outcomes |
| hm:144 | `packages/plugin-remote-agents/test/host/read-model.test.ts:144` — marks sessions with pending interactions and exposes the bridge list |
| hm:557 | `packages/plugin-remote-agents/test/host/read-model.test.ts:557` — reads workspace title and session membership through registry getters |
| hm:243 | `packages/plugin-remote-agents/test/host/read-model.test.ts:243` — reports refused prompts and unknown flush outcomes without caching unknown as success |
| cs:58 | `packages/plugin-remote-agents/test/client/state.test.ts:58` — reuses an unknown prompt request id for retry and releases definitively settled commands |
| cs:70 | `packages/plugin-remote-agents/test/client/state.test.ts:70` — keeps an unknown stop request id until a later stop settles definitively |
| hi:86 | `packages/plugin-remote-agents/test/host/interaction-bridge.test.ts:86` — bridges a question and validates its structured answer |
| hi:66 | `packages/plugin-remote-agents/test/host/interaction-bridge.test.ts:66` — closes an approval as cancelled when the DSH request aborts |
| hi:215 | `packages/plugin-remote-agents/test/host/interaction-bridge.test.ts:215` — closes a timed question at its deadline without an external abort |
| hi:156 | `packages/plugin-remote-agents/test/host/interaction-bridge.test.ts:156` — streams opened, decided and closed interaction events from a consistent cursor |
| hi:185 | `packages/plugin-remote-agents/test/host/interaction-bridge.test.ts:185` — forces a reset when a cursor comes from a restarted bridge process |
| hm:431 | `packages/plugin-remote-agents/test/host/read-model.test.ts:431` — streams pending interaction changes with cursors |
| hc:549 | `packages/plugin-remote-agents/test/host/cluster.test.ts:549` — starts only the runtime services that are configured |
| hc:905 | `packages/plugin-remote-agents/test/host/cluster.test.ts:905` — refuses expired, reused or mismatched invitations and commits no trust on failed joins |
| hc:986 | `packages/plugin-remote-agents/test/host/cluster.test.ts:986` — denies a pending pairing without committing trust and blocks invitation reuse |
| ha:743 | `packages/plugin-remote-agents/test/host/api.test.ts:743` — denies a pending pairing through the admin route without adding trust |
| ha:671 | `packages/plugin-remote-agents/test/host/api.test.ts:671` — binds role-change proofs to each membership step and known node endpoint |
| ha:721 | `packages/plugin-remote-agents/test/host/api.test.ts:721` — applies a trusted node role change with the proof map and resolved endpoint |
| hc:1361 | `packages/plugin-remote-agents/test/host/cluster.test.ts:1361` — refuses admin calls from peers, model sessions, helpers and anonymous callers |
| sp:14 | `scripts/test/standalone-mesh-core.test.ts:14` — pins mesh-core as a setup dependency without a bundle row or selection |

## Proposal and design traceability

References to M/R rows below inherit their concrete implementation paths and named tests; they are not substitutes for evidence. Delivery evidence **DEL** is `scripts/lib/generate.ts`, `scripts/validate-repo.ts`, `scripts/lib/release-version.ts`, `scripts/restore-mesh-state.ts`, package manifests, `packages/setup/defaults.yml`, `remote-agents.md` and the package/root READMEs: `sp:14`, `sp:24` (index supplement below), `sp:39`, `sr:78`, plus lane-5's vendored import/linked-restore checks and full-gate's recorded generation, composition and installer commands. No new delivery checks were run here.

### Proposal goals (every What Changes bullet, including nested bullets)

| ID | Goal | Code/test/check mapping | Status / limits |
| --- | --- | --- | --- |
| P1 | Extract direct-import shared library: secure transport, pairing, Raft/leases, snapshots, roles, node adapter, policy; no mounted row/service. | M1–M12; `packages/mesh-core/src/index.ts`; DEL (`sp:14`, `sp:24`). | A at library/Host/check boundary. |
| P2 | Preserve Telegram Hub/topics/outbox/state/enrollment, compatible backed-up migration; remove duplicate mesh internals. | M7/M12; `packages/plugin-telegram/src/host/mesh/{connector,runtime,auto-cluster,hub,raft,raft-transport}.ts`; `ts:52`, `ts:256`; lane-2 full Telegram suite and lane-3 shared regression. | A; re-export compatibility modules remain, not a second Raft implementation. |
| P3 | Orchestrator board/DAG, unique bound lead, placement/capacity/locks/worktrees, durable helpers/budgets/fencing, bounded events and human approvals. | R1, R12–R19; M5/M8–M10. | P: Host automated; owner approval acceptance G1/G2. |
| P4 | Wire-enforced opt-in owner UV independent of role/pairing; no signer; deterministic proof apply/replay; local authority and quorum-fresh remote trust. | R2, R6–R9, R17/R27; M4/M10; `mo:343`, `hl:1916`, `hw:1801`. | P: G1/G6/G7; no physical/model-tool acceptance or real revocation-before-sync timeline. |
| P5 | Local first-owner bootstrap, proven later trust updates, fixed loopback Host WebAuthn, no remote loss recovery. | R3–R5; `hc:641`, `hc:1148`, `hc:1306`, `ho:395`. | P: G1/G5; initial virtual bootstrap is observed, second-PC ceremony unverified. |
| P6 | All-session Host read model, metadata/environment/history/cursors/interactions/Subagents, addressed commands/outcomes; no transcripts in Raft. | R29–R31; M7; `hm:101`, `hm:175`, `ha:404`, `hb:350`; `src/host/read-model.ts` and `interaction-bridge.ts` under plugin package. | P: API/bridge automated; rendered pending card G2. |
| P7 | Human control and administration surfaces. | P7a–P7c; R10/R11/R32. | G: G1/G2/G5/G8. |
| P7a | Setup/fingerprint/pairing, owner enrollment/removal, revocation/roles and unavailable states. | R32; `src/client/settings.tsx`, `src/host/api.ts` under plugin package; `ha:721`, `hn:510`; live-web-smoke. | G: G1/G2/G5. |
| P7b | Any owner UI observes/continues leader and creates or binds lead regardless of node role. | R1/R10/R11; `hl:1491`, `hl:2089`; `src/client/session.tsx`. | G: G1/G2 and G8 wording conflict: remote creation explicitly deferred elsewhere; binding covered. |
| P7c | Lead delegates to durable helpers and revisits them after leader loss; owner retains access. | R14/R18; `hw:495`, `hw:1110`, `ht:1134`. | P: real owner continuation G1/G2. |
| P8 | Flagged Workspaces replacement and real remote session navigation. | R20–R26; `src/client/surfaces.ts`, `workspaces.tsx`, `session.tsx` under plugin package. | G: G2/G3/G4. |
| P8a | Remote PC top-level groups; fresh DSH reachability/last contact rather than quorum. | R23; `src/host/api.ts`; `ha:199`. | P: G1/G2 paired-PC browser rendering. |
| P8b | Real active/completed workspace sessions, composite identities; local workspaces/New Session stay local. | R21/R23; `ct:75`, `ct:89`, `hm:101`; live-web-smoke. | P: G2/G3. |
| P8c | Plugin keyed main Conversation-style view of actual remote Host, no proxy/native Conversation. | R11/R25; `ci:13`, `hl:2089`. | P: G1/G2. |
| P8d | Environment/native remote Subagents plus role sections; local activity sources 210/211, hide empty, user-reorderable. | R20; `ca:42`, `ca:52`, `ca:104`, `ca:158`; `src/client/session.tsx`. | G: G2/G4. |
| P8e | Retain offline tree/history; disable sends, explicit retry, no stale running claim. | R26/R34; `ha:199`, `cs:198`, `cx:22`. | P: G2 mounted offline/reconnect flow. |
| P8f | Per-address draft/cursor/selection/return state; local and remote highlights follow active panel. | R21/R22/R26; `ct:107`, `cs:180`, `cs:198`, `cs:223`. | P: G2 return/focus/scroll acceptance. |
| P9 | Plugin-owned local owner page, system-browser UV, public keys only, no layout change; local authority preserved. | R3/R27; `ho:527`, `ha:347`, `ha:305`; `src/client/browser.ts`, `session.tsx`. | P: G1/G2/G6. |
| P10 | Disabled default, enabled-unconfigured admin only, configured services/override, native fallback on disable; offline local usability. | R24/R33; `hc:413`, `ci:13`, `co:39`; DEL/live-web-smoke. | P: disabled/fallback automated and partly live; installed absent-Client case G2. |
| P11 | Defer remote creation, attachments, fork/archive and cross-PC search. | R25.2; `src/client/session.tsx`, `src/host/read-model.ts`; capability advertisements `ma:572`; inspect absent create controls. | P: G2 capability DOM check; G8 reconcile P7b wording. |
| P12 | Library-aware generation/validation/versioning, inert setup delivery, docs/trust/load/restore/limits. | DEL; M7; `packages/mesh-core/src/restore-cli.ts`; lane-5/full-gate. | A at recorded delivery boundary; no current-HEAD release claim. |

Proposal capability declarations map to M1–M12 and R1–R34. Its six Impact bullets map respectively to P1/P3 (new packages), P2 (Telegram), P12 (tooling), P8/P10 (plugin UI), P12 (setup/assets/docs) and P4/P5/P6/M7 (state/credentials/rollback); none implies an extra completed acceptance gate.

### Design goals and non-goals

| ID | Design item (source order) | Code/test/check mapping | Status / limits |
| --- | --- | --- | --- |
| DG1 | One shared mesh and node adapter, no second implementation. | P1/P2; M12; `mk:17`, `sp:24`; Telegram connector imports `NodeAdapter`. | A. |
| DG2 | One active leader/bound lead, human access/admin after failover. | M5, R1/R10/R32; `mr:350`, `hl:1667`. | P: G1/G2/G5. |
| DG3 | Durable helpers, explicit DAG/placement/capacity/resources. | R12–R16/R18/R19; `ht:1950`, `hw:495`. | A at Host boundary. |
| DG4 | Telegram behavior preserved. | P2/M12; lane-2/lane-3 Telegram regression. | A. |
| DG5 | Real PC/workspace/session tree, reachability/offline retention. | R23/R26; `ha:199`, `ct:75`. | P: G1/G2/G3. |
| DG6 | Conversation-style remote view with Environment/Subagents/relations. | R11/R20/R25; `hm:101`, `ci:13`. | G: G2/G4. |
| DG7 | Plugin-only non-exportable human owner verification independent of DSH origin. | R2/R3; `ho:395`, `hr:927`. | P: G1/G6. |
| DG8 | Secrets/transcripts/model credentials stay on owning PCs; Raft summaries/relations/results only. | M7/R12/R29/R30; `mr:425`, `hb:350`; `src/host/network.ts`, `read-model.ts`, `worker.ts`. | P: transcript/credential guards covered; broad model-tool/local secret boundary acceptance G6. Owner-authenticated view streaming is the stated transcript exception. |
| DN1 | No Internet relay/NAT/hosted control plane. | `src/host/network.ts`; `hn:233`, `hn:273`; LAN/seed configuration inspection. | A as a scope/implementation check, not WAN acceptance. |
| DN2 | No live session/lead-conversation migration. | `src/host/lead.ts`; `hl:1341`, `hl:2089`; seed summaries instead. | A. |
| DN3 | No shared filesystem/implicit sync. | `src/host/git-workspace.ts`, `worker.ts`; `hg:49`, `hw:736`. | A. |
| DN4 | Remote helpers never local Subagents/children. | R21.4; `ca:52`, `hl:2089`. | A. |
| DN5 | No native Conversation reuse for remote Host. | `src/client/surfaces.ts`, `session.tsx`; `ci:13`, `ca:52`. | A structural check; visual parity G2. |
| DN6 | Defer remote create/attachments/fork/archive/cross-PC search/drag and auxiliary panels; global New Session local. | P11/R25.2; `src/client/workspaces.tsx`, `session.tsx`; live local New Session path inspection. | P: G2/G8. Remote drag deferral does not waive required local drag parity G3. |
| DN7 | No one-shot-only helper model. | R14; `hw:495`, `ht:1134`. | A. |
| DN8 | No hidden load placement, automatic workspace creation or multi-tenant admin. | R15/R16/R32.9; `ht:918`, `hw:811`, `hc:1361`. | A. |
| DN9 | No DSH owner launch token for machine RPC or local surrogate sessions. | `src/host/network.ts`, `lead.ts`, `runtime.ts`; `mt:284`, `hl:2089`; `ho:384`. | A structural/RPC coverage; broad model boundary G6. |

Paths beginning `src/` in these tables are relative to `packages/plugin-remote-agents/` unless explicitly prefixed otherwise.

### Design decisions (all sections and their substantive sub-decisions)

| ID | Decision | Code/test/check evidence | Status / limits |
| --- | --- | --- | --- |
| D1a | Library direct imports; plugin-owned instances; no row/service; bundleDependencies only packing; one vendored copy/version. | P1/P12/DEL; `src/host/runtime.ts`; `sp:14`, `sp:24`; lane-5. | A. |
| D1b | Telegram owns Hub/enrollment; remote-agents owns board/owner/read model/UI; separate wire modules. | P2/P3/P6; `packages/plugin-telegram/src/host/mesh/{hub,model,connector}.ts`; M12/R12/R29. | A structural/regression coverage. |
| D1c | General adapter idempotency, events, admission/auth; Telegram wording/4096/outbox stay Telegram-specific. | M8–M11; `packages/mesh-core/src/adapter.ts`; `ma:620`; Telegram connector. | A; event/interaction primitives composed by Host worker, not a standalone mounted adapter service. |
| D2a | Persistent independent node identity; owner-only state; owner authority opt-in regardless of role, no headless signer. | M2/R2; `src/host/cluster.ts`; `mp:77`, `hc:1103`, `ho:384`. | P: G1/G6. |
| D2b | Fixed loopback origin/RP, Host challenges/attestation/assertion/UP/UV/COSE validation, public metadata, explicit failures. | R3; `ho:225`, `ho:395`, `ho:474`. | P: G1 real platform/browser outcomes. |
| D2c | Local-only first-owner bootstrap, later proven trust changes; no remote recovery after all keys lost. | R4/R5; `hc:641`, `hc:1148`, `hc:1306`. | P: G1/G5; reset is modeled, not a physical all-voter drill. |
| D2d | Expiring human-confirmed invitations; discovery hints; failed joins atomic; revoke/re-pair; static network trust; no Telegram credentials. | M1–M3/R32; `mp:296`, `mp:420`, `hn:273`, `hc:1011`. | P: core automated; joining-PC UI G5. |
| D2e | Settings admin with status, roles/revoke/owner devices/failures; trusted-only updates; Telegram policy unchanged. | R32/M12; `ha:721`, `hn:510`, `mo:309`. | G: G1/G2/G5. |
| D3a | Nodes authenticate machines; per-plugin policy; remote human proof versus local OS authority. | M4/M10/R8/R17; `mo:309`, `hw:1388`. | A at policy boundary. |
| D3b | Proof binds action/target/request/task/session/lease/nonce/expiry/payload; non-exportable UV, relay cannot alter/replay. | R2/R6/R7; `hl:1074`, `hc:2237`, `ho:281`; `packages/mesh-core/src/owner.ts`. | P: G1/G6. |
| D3c | Freshness at ingress only, deterministic apply; replicated keys/consumed IDs; quorum-current worker trust; original waiting request/first answer/deny not stop. | R6–R9/R28/R31; `hl:1916`, `hw:1607`, `hi:56`, `hr:611`. | P: G7 and browser confirmation G2. |
| D4a | Persistent term/vote/log/commit, complete opaque reducer snapshots; bounded Hub payloads allowed, no transcripts/attachments/secrets. | M7/R12; `mr:382`, `mr:425`, `ts:52`, `hr:552`; `tr:706`. | A. |
| D4b | Snapshot install/compaction, legacy compatibility, verified backup before replacement, older refusal and installed/root restore. | M7; `ms:226`, `ms:606`, `sr:78`, `sp:39`; lane-5 linked CLI. | A. |
| D4c | Majority monotonic term/epoch lease, before/after fences, pause/no quorum, late-result rejection. | M5/R18; `mr:292`, `tr:320`, `tr:388`, `ht:626`, `hw:1004`. | A. |
| D4d | Separate voter/worker/both roles, learner catch-up/joint consensus, few voters, saturation stable, removed nodes blocked. | M6/R15; `mm:550`, `mm:642`, `hc:2147`. | A. |
| D5a | Optional lease-scoped binding, no automatic conversation, owner selects/binds/replaces with named confirmation; bound-only tools. | R1/R10; `hl:746`, `hl:932`, `ht:626`; `src/host/lead.ts`. | P: G1/G2; create/select wording G8. |
| D5b | Any paired PC opens real leader remotely; native local activities, same identity/data, no local proxy. | R11/R20/R21; `hl:2089`, `ca:52`, `ha:753`. | P: G1/G2/G4. |
| D5c | Failover follows leader; historical lead loses authority, new binding seeded from board/attention, preserve draft/no redirect. | R10.3/R22/R34; `hl:1341`, `ha:458`, `cs:198`. | P: G2 mounted history/failover/draft states. |
| D6a | Workspaces single-slot priority -100, keep native plugin/child slots, flag/offline/failure/unload behavior and full local parity. | R24; `src/client/override.ts`, `surfaces.ts`, `workspaces.tsx`; `co:39`, `co:55`, `cw:26`; both browser records. | G: G3. |
| D6b | Presentation-only PC roots, real all-session tree, composite identities, remote-first display order, no PC-root creation. | R21/R23; `src/client/tree.ts`, `workspaces.tsx`; `ct:75`, `ct:89`, `hm:101`. | P: G2 empty/order/render checks. |
| D6c | Authenticated fresh DSH probe, checking/online/offline/last contact, attention summaries, retained read-only snapshot, explicit retry. | R23/R26; `src/host/api.ts`; `ha:199`, `cx:22`, `cs:198`. | P: G1/G2. |
| D6d | Native local target vs composite remote keyed panel; active-panel highlight, stale-load guard, return expansion/focus, no relation redirects. | R21/R22; `ct:107`, `cs:223`, `cs:328`, `ha:458`; `src/client/selection.ts`. | P: G2 return/expansion/focus/relationship flow. |
| D6e | One keyed plugin main panel; shared tokens/icons, real Host data, per-address draft/cursor/scroll/commands/retry, capability-only controls, local New Session. | R25/R26; `ci:13`, `cs:180`, `cs:58`, `cx:22`; `src/client/styles.ts`, `session.tsx`. | P: G2; no mounted visual/scroll/capability acceptance. |
| D6f | Environment, remote native Subagents, then role sections 210/211; native local activity sources, user order/hide empty, attention/navigation, no helper catalog pollution. | R20/R21; `ca:42`, `ca:52`, `ca:158`; `src/client/activities.ts`, `session.tsx`. | G: G2/G4. |
| D6g | Owner action opens this PC's system-browser loopback page without moving layout; failures closed; local authority preserved; prototype simulation insufficient. | R27; `ha:347`, `ho:527`, `cb:17`; `src/client/session.tsx`. | P: G1/G2. |
| D7a | Read model separate from Raft/board: reachability/status, all permitted sessions/metadata/subagents/relations. | R29; `hm:101`, `hm:144`, `ha:199`; `src/host/read-model.ts`. | A at read-model boundary. |
| D7b | Paged stable history/live deltas, pending interactions/environment/capabilities, request-id prompt/follow-up/stop/decision outcomes. | R30; `hm:175`, `hm:218`, `hm:515`, `ha:404`. | A at Host boundary; visible outcomes G2. |
| D7c | Real DSH waterfall delivery, first valid decision, timeout/cancel, baseline-stream continuity, no proxy/status substitution, PC-named read error. | R28/R31/R26.3; `hi:29`, `hi:215`, `hi:185`, `hd:151`; `src/host/runtime.ts`. | P: G2 actual remote card/read-error flow. |
| D8a | Deterministic board statuses/tasks/edges/assignments/immutable attempts/resources/results/capacity/attention, stable IDs; no helper transcripts. | R12; `hb:21`, `hb:350`, `hb:384`, `hr:552`. | A. |
| D8b | DAG validation/idempotency, unfinished prerequisites block, completion permits but never auto-starts, running/done edge refusal, status reasons. | R13; `hb:158`, `hb:262`, `ht:723`. | A. |
| D8c | Bound lead tools; worker supervision; explicit PC/OS/workspace/resource/free-slot constraints and saturation/offline/revoke refusal. | R1/R15; `ht:560`, `ht:918`, `hw:612`, `hw:689`; `src/host/tools.ts`. | A. |
| D8d | Worker-local isolated pinned checkout/worktree; commit/branch/patch/artifact results, serial integration/no shared directory; budgets. | R16/R19; `hg:49`, `hw:736`, `hw:1941`, `hw:1974`. | A for worker isolation/results/budgets; serial integration is documented operator policy, no automatic integration implemented. |
| D8e | Stop named attempt; term/epoch stale-result fence; unknown not retried elsewhere; reconcile surviving helper after restart/failover. | R14/R18; `hw:495`, `hw:1004`, `hw:1110`, `ht:1374`. | A. |
| D9a | Narrow versioned adapter, allowed workspace/preset/session/history, persisted attempted/done records, stable create, request-deduped/flush prompt, turn-pinned stop. | M8/M11; `ma:189`, `ma:244`, `ma:282`, `ma:572`, `ma:730`; `src/host/session-host.ts`. | A. |
| D9b | Durable ack-only bounded queue, progress coalescing, one attention per task, reserved terminal/attention bytes, hard-cap admission/resume. | M9; `me:41`, `me:104`, `me:183`, `hw:1222`; `src/host/worker.ts`. | A. |
| D9c | Worker owns questions/approvals; local owner vs quorum-fresh remote proof; first decision, fail-closed expiry, model sees attention only; bound card/Host confirmation. | M10/R8/R9/R17/R28/R31; `mi:139`, `hw:1801`, `ht:560`, `hi:56`. | P: G1/G2/G7. |
| D10a | Disabled, enabled-unconfigured, configured lifecycle; no remote hooks until configured, stop/release on disable, offline does not disable. | R33/R24; `hc:413`, `ci:13`, `co:39`; setup defaults/DEL. | P: G2 installed absence case; flag required separately. |
| D10b | Settings admin with owner authority/failures, Client handles absent Host/version/reload without local breakage. | R32; `cs:139`, `cap:107`, `ci:13`; `src/client/state.ts`, `settings.tsx`. | G: G5; P: G1/G2. Explicit version-mismatch/reload browser check unverified (G2). |
| D11a | Separate owner-protected remote-agents state and ordinary local session logs; public-only owner keys; config roles/seeds/roots/resources/budgets/fixed origin; no tracked secrets. | `src/host/cluster.ts`, `runtime.ts`, `network.ts`; `hc:786`, `hr:850`, `mr:425`; recorded `node scripts/validate-repo.ts`. | P: G6 broad secret-boundary acceptance; format/path checks automated. |
| D11b | One cluster/Host, LAN/VPN no NAT; worker-enforced limits/allowlists and local model credentials; owner-authenticated history only, no Raft transcripts. | M11/R16/R19/R30; `hw:811`, `hr:499`, `hm:278`, `hb:350`; `src/host/network.ts`. | A at implementation boundary; physical VPN/network deployment unverified under G1. |
| D11c | Owner UI/authenticator required; no headless signing; all-owner loss requires local reset/rebootstrap or verified pre-loss restore. | R2/R5/M7; `ho:384`, `hc:1306`, `sr:78`; rollback docs in DEL. | P: G1/G6; no physical recovery drill claimed. |

### Risks/trade-offs and migration decisions

| Design risk (source order) | Mitigation evidence / remaining gap |
| --- | --- |
| Workspaces local regression | D6a/R24; G3 full parity gate still open. |
| Plugin view differs from native Conversation | D6e/R25; G2 mounted visual/theme/capability checks. |
| Browser step for owner verification | D2b/D6g; G1 physical authenticator gate. |
| Pending interactions and cross-PC read model | D7; API/bridge tests; G2 installed two-PC UI. |
| Prototype approvals mistaken for real authority | D6g/D9c; `hd:151`, `ha:347`; G1/G2 real request continuation. |
| Identity collisions/stale selection | D6b/D6d; `ct:89`, `cs:223`, `ha:458`; G2 mounted relation-change flow. |
| Worker load destabilizes quorum | D4d; `mm:642`, `hc:2028`. |
| Raft growth/restart | D4a/D4b; snapshot/restore tests M7. |
| Leader failure during dispatch/completion | D8e/M8; worker/lead fencing tests. |
| Split brain/stale leader | D4c; `tr:320`, `tr:388`, `hw:1110`. |
| Relay/model forges human decision | D3; proof tests; G6 model-tool boundary exercise and G7 real stale-trust timeline. |
| Remote helper mistaken for local subagent | D6f/R21.4; `ca:52`, `hl:2089`; G2 visual labels. |
| Wrong workspace/filesystem | D8d/M11; `ma:394`, `hw:811`, `ct:75`. |
| Pairing trust mistakes | D2d; invitation/revocation/discovery tests; G5 installed join ceremony. |
| Queue growth during outage | D9b; maximum-size queue test `me:183`. |
| Telegram extraction/state loss | D1b/D4b; `ts:52`, `ts:256`, recorded Telegram regression. |
| Secrets in logs/snapshots | D11a/M7; `mp:420`, `mr:425`; G6 broader behavioral boundary. |

| Migration / rollback step | Evidence and state |
| --- | --- |
| 1 — Fresh main, shared version, approved visual design, no platform prerequisite | Fetch recorded for this mapping; DEL/lane-5 shared version and vendoring; design screenshot references. This mapping did not rebase the requested baseline. |
| 2 — Shared migration and Host before new surfaces | lane-2/lane-3 records; M1–M12/R1–R19. |
| 3 — Read model and owner verification provider | lane-1; R3/R29–R31 and named Host tests. G1 physical acceptance remains. |
| 4 — Client foundation/flag/fallback/relations/explicit states | lane-4 and both smoke records; R20–R26/R32/R33. G2/G3/G4/G5 remain. |
| 5 — Real addressed actions and verification; defer remote creation/attachments/fork/archive/search/auxiliary panels | R27–R31/P11; G1/G2 real device/remote UI flow; G8 contradictory create wording. |
| 6 — Docs/generated delivery/full gate/conformance/integration/visible flow/PR | DEL/lane-5/full-gate; this draft maps 6.1 only. Final integration review/visual evidence/PR are not established by this document. |
| Rollback — disable/remove plugin, release Workspaces, preserve Telegram, verified backup restore before downgrade, local owner page without stored private key | R33/M7; `co:39`, `hc:413`, `sr:78`, `sp:39`; lane-5 rollback documentation. No live rollback performed here. |

## Gap register and handoff

All P/G scenario rows are listed by ID below. Parent requirement rows inherit those gaps; proposal/design rows point to the same register. An unverified item is not automatically a demonstrated implementation defect.

| Gap | Finding and action needed | Evidence boundary |
| --- | --- | --- |
| G1 — task 4.8, blocking acceptance | Obtain real platform/Windows Hello and hardware-key UV results on installed Web/Desktop, two physical PCs, worker-role owner enrollment, bind/replace, Allow/Deny and failure states. Keep 4.8 open. | `owner-acceptance-procedure.md` is a plan. `live-web-smoke.md` uses one PC and a virtual authenticator; `host-network.test.ts` uses real loopback sockets, not two physical PCs. |
| G2 — mounted/browser integration, partial | Exercise real remote PC tree and main panel, ordinary/lead/helper sections, empty/order/capability states, pending/unknown/error cards, counts, no-quorum/failover, reconnect/cursors/drafts/scroll, return-tree expansion/focus, relation changes, row-disable/absent Client/version mismatch/reload; include keyboard/accessibility, narrow/collapsed layouts and both themes. | Client tests predominantly exercise stores/helpers/slot registration. Neither smoke mounts a real remote session; lane-4 explicitly lacks mounted component/visual/accessibility acceptance. Each affected row states the narrower assertion that is available. |
| G3 — task 4.3, remaining parity gap | Do not repeat lane-4's outdated claim that menus/rename/keyboard/drag are absent. They exist at this baseline. Verify actual drag/drop, full focus/menu/action parity, search semantics, pin/archive/workspace CRUD/directory picking and collapsed/narrow behavior in installed DSH; reconcile missing native extras or explicitly narrow accepted requirements. | `workspaces.tsx` uses `insertBefore`/`insertSessionBefore`; `workspace-actions.test.ts` maps operations. Client smoke skips drag gesture and excludes native fork/copy-id/read-state/content-search extras. Keep experimental override off by default; full parity not proven. |
| G4 — section reorder, unverified conformance | Demonstrate user reorder survives activity refresh/remount and applies where required. `ca:42` verifies only default 210/211. Native activity registration may delegate ordering to DSH; the plugin remote panel is statically laid out in `session.tsx`. Clarify whether remote-view reorder is required and implement/check accordingly. | No user-reorder test or live check found. R20.5 cannot be marked covered by default-order test. |
| G5 — joining-PC configuration/owner enrollment, blocking evidence gap | Establish the installed second-PC configure/join path without a second owner genesis, then prove role assignment and existing-owner-authorized enrollment on that PC. | In `src/client/settings.tsx`, the unconfigured enrollment path always sends `bootstrapOwner`; Host `/admin` configure supports omission, but no corresponding UI path/test was found. Pairing alone is not owner enrollment. The acceptance procedure itself says to record a blocker if additional-member configuration is unavailable. Core/loopback pairing tests do not close this UI gap. |
| G6 — model-accessible authority/secret boundary, resolved structurally for R2.3 | The delta scenario requires no private key or silent signer in the Harness home/Host and no valid proof without authenticator user verification. `mo:343`, `ho:384`, `ht:560` establish public-only state, no owner service without an owner UI, and model tools limited to orchestration with admin/approval fields refused; the only proof path is the loopback WebAuthn page. Broad proposal/design model-tool and secret-boundary rows remain partial as noted below. | Structural/code-level proof only; no live model file/shell/computer exercise was run. No secrets or unrelated session data were inspected. |
| G7 — revoked owner before worker sync, resolved at the decision boundary | R9.1 is satisfied by refusing the revoked-key decision and leaving the pending interaction unapplied; quorum replication of the revocation itself is covered by the cluster tests. The decision test supplies the post-revocation trust revision rather than replaying the full network timeline. | `hd:116` supplies revoked revision-2 trust and proves refusal (`unknown-owner-device`, pending unchanged); `hw:1801` supplies stale/revoked/mismatched provider views. See the lead addendum. |
| G8 — proposal/design scope wording | Resolve P7b and D5 create/select language against proposal P11, design DN6 and R10/R25 excluding remote creation. Do not claim remote lead creation delivered merely because binding/existing-session access works. | Existing-session binding and remote read/prompt have tests; this is a document-scope inconsistency, not authorization to expand implementation. |
| G9 — review/gate freshness | Lead must review subsequent changes, rerun affected checks as needed, and obtain current independent Client/integration review and final delivery evidence. | Lane-4 remains BLOCKERS; full-gate is older/provisional. This draft neither changes tasks nor converts prior PASS records into a current-tree independent PASS. |

No issue, source fix, task checkbox or external record was changed: the author was authorized to write only this file. The lead can use this register to fix gaps or file/record follow-ups under the repository workflow.

### Every unverified scenario

| Scenario | Status | Missing evidence |
| --- | --- | --- |
| R1.3 — Human binds a lead session from another PC | P | G1: synthetic worker-owner bind covered; real two-PC ceremony absent. |
| R2.1 — Owner device is enrolled separately | P | G1: registration/bootstrap covered with simulated or virtual authenticator, not real hardware. |
| R2.2 — Worker PC with owner UI enrolls | P | G1/G5: worker-role trust update covered; installed second-device enrollment ceremony unverified. |
| R3.1 — Fixed loopback origin | P | G1: registration/bootstrap covered with simulated or virtual authenticator, not real hardware. |
| R3.3 — Owner page is unavailable | P | G1: busy port and simulated cancellation/browser errors covered; real OS/authenticator outcomes pending. |
| R4.1 — First owner device bootstrap | P | G1: registration/bootstrap covered with simulated or virtual authenticator, not real hardware. |
| R4.2 — Add a second owner device | P | G1/G5: worker-role trust update covered; installed second-device enrollment ceremony unverified. |
| R10.1 — Failover while the owner is on the former leader | P | G1/G2: Host follows leader; mounted former-leader Workspaces flow absent. |
| R10.2 — Replacing an existing lead session | P | G1/G2: Host replacement confirmation enforced; real replacement/cancel ceremony absent. |
| R11.1 — Owner opens the leader from another PC | P | G1/G2: Host remote session/prompt exercised; full live remote panel flow absent. |
| R11.2 — Remote view shows the lead relation section | P | G2: relation data/activity tested; remote lead panel not mounted in acceptance. |
| R11.3 — Reconnect preserves the view | P | G2: cursor/draft helpers tested; mounted reconnect and scroll preservation unverified. |
| R14.3 — Owner continues a helper | P | G1/G2: Host remote session/prompt exercised; full live remote panel flow absent. |
| R17.4 — Human approves inside the helper session | P | G1/G2: simulated proof/bridge chain; real current-PC browser UV/remote helper continuation absent. |
| R20.1 — Local lead session has remote helpers | P | G2: native activity data/order tested; mounted section/time layout absent. |
| R20.2 — Helper session shows its lead | P | G2: native navigation tested; remote helper section/browser route unverified. |
| R20.3 — Ordinary session | P | G2: test covers native source on read error, not ordinary remote panel rendering. |
| R20.5 — User reorders sections | G | G4: default order tested only; user reorder persistence has no test/check. |
| R20.6 — A helper awaits the human | P | G2: attention row asserted; section/panel count rendering unverified. |
| R21.2 — Return to the lead | P | G2: return stack/focus helpers exist; lead-tree expansion/focus round trip unverified. |
| R22.2 — Relation changes while a session is open | P | G2: historical address tested; relation change while mounted lacks integration assertion. |
| R23.1 — Remote PC shows real contents | P | G1/G2: real read-model fixtures; paired-PC tree browser flow absent. |
| R23.3 — Local workspaces remain | P | G3: local tree/open observed in live-web-smoke; full parity remains partial. |
| R23.5 — Empty PC or workspace | P | G2: matching empty workspace helper covered; empty-PC/no-create rendered state unverified. |
| R23.6 — Reference layout order | P | G2: composite identity covered; remote-first render/order change not checked. |
| R24.3 — Local Workspaces actions still work | G | G3: new browser smoke covers menus/rename/ArrowDown; full native action parity and real drag/drop remain incomplete. |
| R25.1 — Open a real remote session | P | G1/G2: Host remote session/prompt exercised; full live remote panel flow absent. |
| R25.2 — Unsupported operation is hidden | P | G2: capability/read-only helpers covered; stop/queue/attachment/fork/archive DOM controls unverified. |
| R26.1 — Offline session is read-only | P | G2: offline composer helper and cached state tested; snapshot label/stale running DOM unverified. |
| R26.2 — Reconnect preserves the draft | P | G2: draft/retry persistence unit coverage; mounted reconnect/no-autosend unverified. |
| R26.3 — Remote read error | P | G2: node error and cached tree covered; complete remote-error/local-tree browser flow absent. |
| R27.1 — Approve a remote action with owner verification | P | G1/G2: simulated proof/bridge chain; real current-PC browser UV/remote helper continuation absent. |
| R27.2 — Verification is unavailable | P | G1/G2: failure mechanisms covered; complete waiting-card browser failure flow unverified. |
| R28.2 — Decision is not confirmed | P | G2: unknown/refused API outcome covered; rendered pending/unknown card not checked. |
| R31.1 — Pending approval is bridged | P | G2: DSH-shaped waterfall and read projection tested; actual remote card not observed. |
| R32.1 — Enable cluster setup | P | G1: registration/bootstrap covered with simulated or virtual authenticator, not real hardware. |
| R32.2 — Enroll an owner device | P | G1/G5: worker-role trust update covered; installed second-device enrollment ceremony unverified. |
| R32.3 — Owner loopback service is unavailable | P | G2: service reports busy/unavailable; settings rendering not browser-checked. |
| R32.4 — Authenticator is unavailable | P | G1/G2: simulated cancel/unavailable; real UI retry/alternate authenticator acceptance absent. |
| R32.5 — Approve a joining PC | G | G1/G5: core/network pairing tested; installed UI second-member setup and selected-role roster flow not established. |
| R32.6 — Reject or lose a join request | P | G2: backend denial/expiry tested; named UI outcomes not mounted. |
| R32.7 — Change a node role | P | G1/G2: proof/roster propagation or real loopback revocation checked; physical-PC UI ceremony absent. |
| R32.8 — Revoke a node | P | G1/G2: proof/roster propagation or real loopback revocation checked; physical-PC UI ceremony absent. |
| R33.5 — Plugin disabled or absent while configured | P | G2: registration disposal covered; installed row-disable/absent Client while configured not exercised. |
| R34.1 — No quorum | P | G2: Host refuses no-quorum binding; actual controls/card no-quorum display unverified. |
| R34.2 — Disconnected former leader | P | G2: no-proxy and read-only helpers tested; combined disconnected view not exercised. |
| R34.3 — Connectivity returns | P | G2: leader update and stored drafts covered separately; mounted explicit-retry flow absent. |
| R34.4 — Remote PC goes offline with a draft open | P | G2: offline helper coverage only; actual remote decision disable/reconnect absent. |
| R34.5 — Helper view loses connection | P | G2: cursor/draft state covered; helper browser disconnect/retry unverified. |

### Evidence index supplement

| ID | Test file and exact test name |
| --- | --- |
| sp:24 | `scripts/test/standalone-mesh-core.test.ts:24` — resolves mesh-core from either vendored plugin without relying on a workspace link |
| ct:107 | `packages/plugin-remote-agents/test/client/tree.test.ts:107` — highlights remote rows only on the remote panel and local rows only on native conversation |
| mr:350 | `packages/mesh-core/test/raft-snapshot.test.ts:350` — fences an old leader after failover and catches it up |
| hr:927 | `packages/plugin-remote-agents/test/host/host-runtime.test.ts:927` — starts with default loopback owner origin and registers tools without DSH WebAuthn config |
| hn:233 | `packages/plugin-remote-agents/test/host/host-network.test.ts:233` — starts real loopback listener/discovery and stops them cleanly |
| ma:620 | `packages/mesh-core/test/adapter.test.ts:620` — applies configured request-size limits without inheriting a 4096-character prompt limit |
| tr:706 | `packages/plugin-telegram/test/mesh-raft.test.ts:706` — persists term/vote and log so a restart refuses a stale vote and replays only committed entries |
| tr:320 | `packages/plugin-telegram/test/mesh-raft.test.ts:320` — expires and reacquires the active lease by monotonic quorum contact, never overlapping an election |
| mm:550 | `packages/mesh-core/test/membership.test.ts:550` — keeps learner catch-up and joint consensus for added voters while preserving workers |
| hb:384 | `packages/plugin-remote-agents/test/host/board.test.ts:384` — replicates dispatch and reservations through snapshots and clears them on done |
| ma:730 | `packages/mesh-core/test/adapter.test.ts:730` — serves versioned methods through handle and rolls back a failed ledger write |
| cs:139 | `packages/plugin-remote-agents/test/client/state.test.ts:139` — reports Host unavailability and clears remote peers without breaking the store |
| hr:850 | `packages/plugin-remote-agents/test/host/host-runtime.test.ts:850` — resolves Host defaults and rejects invalid configuration |

## Mapping-only verification

- Compared every requirement/scenario heading with the pinned delta files: 46 requirements and 164 scenarios, no missing entries.
- Resolved 221 named test references against their exact source lines at `7e2909d3d`; no invented test names. This is citation validation, not test execution.
- `pnpm exec biome check --write openspec/changes/add-remote-agents/reviews/conformance.md` processed zero files because repository configuration ignores the review path (exit 1); no formatting PASS is claimed.
- Only this Markdown file is an authored deliverable; 6.1 and 4.8 remain open.

## Lead addendum after draft review (not author-mapped)

The draft above was authored against `7e2909d3d`; its matrix and counts are kept as the baseline map. Lead updates through `8a2dc9f16`:

- **G8 resolved by wording:** `proposal.md` now says bind or replace an existing lead session and explicitly excludes remote session creation; `design.md` D5 says select an existing session, bind or replace, with remote session creation outside this change. No implementation scope was expanded.
- **G5 UI path implemented:** unconfigured Settings now offers `Configure as an additional member`, which sends `configure` without `bootstrapOwner`; helper test asserts the payload has no bootstrap owner. This removes the UI blocker for configuring PC B, but the two-PC pairing/owner-trust/role/roster acceptance remains unverified under G1 and the rows stay P/G.
- **G5 user-experience gap recorded:** the owner rejected any console/script/IP/manual-config step as part of the user-facing flow. Creating a cluster on one PC and attaching a LAN-discovered PC must be available entirely from DSH Remote agents settings. rc80 only lists discovered candidates; it still requires pre-seeded `clusterId`, shared PSK and peer endpoints, exposed only through the throwaway `Start-TwoPc.cmd` acceptance harness. A future UI flow must create a cluster, let a discovered PC request to join, exchange cluster parameters only through the human-confirmed pairing channel, keep matching-code confirmation on both PCs and owner Windows Hello verification, and never let discovery enroll or grant trust by itself. This is an open UX/implementation gap; the harness is not a user feature and G5 is not closed.
- **Pairing/join UI flow repaired for two-PC acceptance (`51e1c46ff`):** the joining Settings form now has a two-step flow — with an empty matching code it calls `pair.join.begin`, sends the join request and displays the derived code returned from the Host; after the trusted PC confirms that code, clicking Join PC again sends confirmation and fetches the credential. The inviter auto-completes the pairing when the joiner confirmation arrives (RPC `pairingJoinConfirm`). `host-network.test.ts` asserts `pendingJoinCode` matches the inviter's pending code and that RPC confirmation completes pairing without an explicit complete call. Client/package tests pass (205/205). Installed-browser two-PC pairing evidence and independent review remain pending; G1/G5 stay open for real two-PC proof.
- **Pairing retry defects repaired (`3f93c51e8`, included in rc78):** independent review of `51e1c46ff` confirmed the main two-step flow and owner-authority checks, and found two P1 retry defects: an undelivered first join request was treated as sent, and a lost completion response prevented the joiner from fetching its saved credential. The repair re-sends the saved `JoinRequest` on retry (idempotent at `TrustRegistry`), and the Host admin `pair.join` action falls back to `finishPairingJoin` after a failed send/confirm so an already-completed pairing can return its credential only to the same authenticated joiner. `host-network.test.ts` now calls `joinPairingInvitation` twice and asserts the derived code and pending-join state; package tests 205/205 pass. A fresh independent review of the retry repair and real two-PC browser evidence remain pending.
- **G4 implemented and independently verified at code/test level:** the remote panel's relation section has localized up/down controls that move it across visible sections (hidden sections are skipped), persist the user-chosen order in localStorage and normalize stored order; `test/client/sections.test.ts` covers normalization, moving across visible sections and the boundary. Independent review at `d9e3ad73d` found CSS-only ordering left DOM/Tab order unchanged; the intermediate slot fix was reviewed at `336399abb`, which found that fixed slots diverged from stored order when hidden Waiting appeared and that the relation section lost focus on remount. Final implementation renders every visible section via `visibleSections.map` with stable keys and restores focus to the enabled move button after each reorder. Independent read-only verification at `002b1a2ff` returned **PASS for G4 code/logic** (Client 60/60; 24 orders × 4 visibility combinations, 384 visibility transitions and 96 directed moves enumerated in memory). Native activity default order remains 210/211 with reordering delegated to DSH. Mounted/browser/visual/Tab evidence is still required under G2.
- **G9 addressed for code review, open for delivery evidence:** `lane4-final-r3` reviewed `72ade292d` and found three Client defects, repaired in `8a2dc9f16` with tests: draft store subscriptions notify a remounted same-address view; local relation/activity opens update `localSelection`; Stop renders only when `capabilities.stop === true`. `lane4-final-r4` reviewed `8f9dd95be` (code `8a2dc9f16`), confirmed those repairs and the additional-member payload with 57/57 Client tests, and found no new defects. The section-reorder addition was independently verified at `002b1a2ff` (PASS for G4 code/logic). Final full-gate and integration review (6.2/6.3) remain open.
- **G7 resolved at the decision boundary (lead review):** R9.1's required outcome is that a decision signed by a revoked key, received while the worker's confirmed trust no longer contains that key, is refreshed/refused and not applied. `remote-decision.test.ts:116` proves the worker refuses with `unknown-owner-device` against confirmed trust revision 2 and leaves the pending interaction pending; `worker.test.ts:1801` proves stale/revoked/mismatched confirmations are rejected. Replication of the revocation itself belongs to the cluster tests. R9 and R9.1 are therefore upgraded from P to A and the counts were adjusted; no runtime test was rerun for this mapping-only correction.
- **G6 resolved structurally for delta R2.3 (lead review):** the scenario's required state is proven by `owner-policy.test.ts:343` (public keys only, no signer), `owner-verification.test.ts:384` (no owner service without owner UI), and `tools.test.ts:560` (registered model tools are orchestration-only, reject admin/approval fields, and refuse unknown tools); the only proof path is WebAuthn user verification through the loopback page. R2.3 is upgraded P→A in the delta matrix. The broader proposal/design traceability rows that still cite G6 refer to a live model file/shell/computer exercise, which was not run and is not claimed.
- **G1/G2/G3 remain open:** real Windows Hello/hardware-key Desktop/Web and two-PC acceptance; mounted remote-view/browser integration and visual/accessibility checks (including section reorder); real drag/drop gesture and full native parity limits. No row or count above is upgraded without that evidence.
- Task 6.1 remains open: the map is complete, but these gaps are not closed. `openspec validate "add-remote-agents" --strict` passes on the current tree.

## Console-free LAN onboarding follow-up (lead addendum, 2026-12-28)

- New acceptance criteria were added to proposal/design/delta specs in `63e937fe6` and independently reviewed as PASS in `reviews/spec-review.md`. The earlier 46-requirement/164-scenario counts and rows above predate these added requirements/scenarios; a full refreshed conformance map is still required for task 6.1.
- Implemented plugin-only console-free onboarding in `5e05bd533` with review fixes in `d9b867e3c` and `2a34c3d2a`: managed network material/join listener/discovery, scan-only unconfigured discovery, signed/X25519-encrypted provisioning, owner-proof worker admission, persisted idempotent admissions and unresolved reconciliation using applied Raft membership and proof-id correlation, revocation/expiry/denial/mismatch handling, and primary Settings flow with secondary manual invitation fallback for explicit static-network configurations. Independent implementation review returned PASS at `2a34c3d2a`; see `reviews/lan-onboarding-review.md` for review history and tests.
- Automated evidence: real-loopback Host tests cover discovery-target-only, no trust on request, deny/expiry/mismatch, code-confirmed approval with replicated trust/roles, trusted restart after expiry, revocation before fetch, conclusive-uncommitted release, delayed/unavailable-quorum unresolved handling, startup-failure recovery and syncing-after-joiner-restart; Client tests cover payload builders and waiting/syncing/success/denial/expiry/retry plus progress/retry helpers; mesh-core tests cover join-target discovery metadata. Mounted installed DSH Web evidence with two local throwaway hosts and a virtual authenticator is recorded in `reviews/owner-acceptance.md` and `reviews/ui/` as automated evidence only.
- Still open and not claimed: G1/4.8 real Windows Hello/hardware-key, DSH Desktop, physical second-PC and remaining real-authenticator failure states; G2/G3 mounted remote-panel/accessibility/visual-real-parity and live drag/drop acceptance under 4.10; final 6.1 refreshed conformance map, 6.2 final gate, 6.3 integration review, 6.4 GIF and 6.5 PR.

## Current-tree refresh (lead addendum, rc106)

`reviews/conformance-refresh.md` refreshes this baseline map for commit `7f9e5fbb5` (`v11.0.0-rc106`): it maps all **53 requirements and 206 scenarios** in the two current delta specs, with **40 requirements A (automated evidence)** and **13 requirements P (implemented with remaining owner/Desktop/physical acceptance)**. Proposal/design traceability remains the baseline above plus the current-tree additions listed in the refresh; owner-only 4.8/4.10 acceptance remains open.
