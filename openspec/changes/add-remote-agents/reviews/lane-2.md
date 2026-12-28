# Lane 2 Review — shared mesh library and Telegram migration

- Change: `add-remote-agents`
- Worktree: `D:\sa-gh\dsh-setup\.agents\worktrees\add-remote-agents`
- Branch: `add-remote-agents`
- Reviewed commit: `c7578a472c1a47cfa4ded8def64da2b12e510782`
- Reviewer: `lane2-reviewer` (fresh independent read-only subagent; the lane author is `lead`)
- Review date: 2026-12-28
- Scope: group 2 tasks 2.1–2.7 in `packages/mesh-core/**`, `packages/plugin-telegram/**`, root workspace/TypeScript/lock wiring, and the mesh-core restore-entry packaging support in the setup generator.
- Verification environment note: Node `v26.15.1` emitted the repository's unsupported-engine warning, which was environmental and did not affect command results.

## Verdict

**PASS**

No blocking findings remain on the reviewed code commit. The reviewer made no edits and did not write this record.

## Prior review round and closure

The first review of commit `429acb057` (with setup-default commit `86ad0a8fb` also checked) returned **BLOCKED** on six findings. All six were repaired in `c7578a472` and re-verified:

1. **Biome formatting in a lane test** — `packages/mesh-core/test/raft-snapshot.test.ts` was formatted; the required check exits 0.
2. **Raft membership proof not bound to replicated config delta** — `packages/mesh-core/src/raft.ts` now derives the expected config transition from the applied config and membership context, validates it at leader ingress and deterministic apply time, and fails closed on a tampered config. Two negative tests in `membership.test.ts` cover apply-time and ingress rejection of a valid proof paired with a tampered config entry.
3. **NodeAdapter cold-session workspace scope bypass** — `packages/mesh-core/src/adapter.ts` now resolves and verifies cold-session cwd before title reads and prompts, refuses unverifiable scope, and filters cold rows. New adapter tests prove out-of-scope cold title and prompt calls are refused before `readTitle` or controller access.
4. **Snapshot guard too narrow** — `packages/mesh-core/src/snapshot.ts` now rejects credential, token, secret, key, transcript, attachment and Bearer patterns. New tests cover the previously accepted shapes, and Telegram Hub snapshot tests remain green.
5. **Event-queue byte headroom not guaranteed** — `reserveBytesPerEvent` now bounds serialized record size; oversized enqueue returns `event-too-large`. New tests admit all in-flight tasks and enqueue maximum-size attention and terminal records at the exact byte cap without drops, plus `queue-full` and `event-too-large` cases.
6. **Design contradiction on `bundleDependencies`** — `design.md` now distinguishes npm tarball-packing `bundleDependencies` from a DSH bundle row/selection or Cordis service; a separate design re-review PASS is recorded in `reviews/spec-review.md`.

## Verification on the reviewed commit

- `pnpm exec vitest run packages/mesh-core/test` — PASS (11 files, 91 tests)
- `pnpm exec vitest run packages/plugin-remote-agents/test` — PASS (2 files, 5 tests)
- `pnpm exec vitest run packages/plugin-telegram/test` — PASS (22 files, 175 tests)
- `pnpm exec tsc -p tsconfig.check.json` — PASS
- `pnpm gen:check` — PASS (`847 generated files match (26 plugin(s), 1 library(ies))`)
- `pnpm validate:repo` — PASS (`1944 file(s) scanned, 26 plugin package(s), no problems`)
- `pnpm validate:composition` — PASS
- `pnpm validate:installer` — PASS
- `pnpm exec biome check packages/mesh-core packages/plugin-telegram packages/plugin-remote-agents` — PASS (exit 0; one existing warning and one info remain)
- Extra verification: restore wrapper, standalone packaging, generator, release-version and DSH-update tests — PASS (45 tests)

## Covered lane outcomes

- `packages/mesh-core` is a direct-import library with no DSH row or Cordis service and no Telegram dependency.
- Authenticated TLS/PSK transport binds sender identity to the authenticated peer; plaintext LAN mode is absent.
- Pairing uses independent per-PC identities, expiring single-use invitations, human confirmation on both sides and revocation.
- Owner-device authority is opt-in, separate from pairing and node role, requires human user verification, stores no private key or silent signer, and supports local-only first-owner bootstrap, trusted-owner proof for later owner changes, stable origin checks and deterministic apply-time verification.
- Raft provides persisted state, lease fencing, snapshots/compaction, snapshot catch-up, legacy Telegram state compatibility, verified pre-compaction backup, older-binary fail-closed behavior, and the installed restore entry point.
- Replicated membership supports voter/worker/both roles, worker changes without quorum changes, voter removal through joint consensus, removed-node/worker-only leadership refusal, and policy-bound membership transitions.
- `NodeAdapter` provides capacity/workspace advertisement, caller/workspace authorization, idempotent create/prompt/stop, and configurable request-size limits without a Telegram 4096 leak.
- The durable event queue enforces acknowledgement, per-task attention limits and reserved attention/terminal headroom; `InteractionAuthority` enforces local worker UI authority, relayed owner-device proof, trust freshness, first-answer arbitration and fail-closed expiry.
- Telegram now uses the shared transport/Raft/discovery/adapter primitives with no duplicated Raft/transport/UDP/adapter implementation; its Hub, Telegram state, enrollment policy, media/interaction behavior and legacy state migration are preserved, with compacted/restored Hub state and legacy-state migration tests.

## Non-blocking observations for later lanes

These did not block PASS and remain follow-ups for Host/final integration work:

- Removed-node endpoints and both-role removal are not pruned from transport authorization yet.
- `NodeAdapter` does not itself compose `NodeEventQueue` and `InteractionAuthority`; the Host lane must wire all session work and approvals through them.
- `InteractionAuthority` receives trust confirmation as an input; the Host must source it from local quorum sync, never from the relayed peer.
- The restore CLI main guard does not resolve symlinked bin paths; realpath comparison would make Unix symlink invocation robust.
- Live-session workspace checks still allow a missing or relative `header.cwd` under workspace scope, and `listSessions` may read a cold title before the final scope filter; consider aligning those paths with the new cold-session fail-closed behavior.
- Existing non-blocking Biome output remains: `useTemplate` info in `raft-snapshot.test.ts` and existing warning in `plugin-telegram/src/host/mesh/auto-runtime.ts`.
