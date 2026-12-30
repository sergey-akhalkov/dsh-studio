# Lane 1 Review

- **Change**: `rework-hindsight-cluster-memory`
- **Lane**: 1 — cluster plugin services and capability failover
- **Tasks covered**: 1.1–1.5
- **Reviewer/session**: `lane-1-reviewer-hindsight-r6` (fresh read-only `subagent_codex`)
- **Reviewed commit**: `8bd6c80d1`
- **Base**: `02d7b8542`
- **Verdict**: PASS

## Scope and evidence

The reviewer inspected tasks 1.1–1.5 in `tasks.md`, the Lane 1 source and tests,
`packages/plugin-remote-agents/README.md`, generated `lib/*`, and the commits since the approved
plan. The review was static and read-only; the reviewer did not run build or tests and did not
independently re-run the author's 63 passing tests.

Author verification at the reviewed commit: `node scripts/build.ts` passed and
`pnpm exec vitest run packages/plugin-remote-agents/test/plugin-service.test.ts
packages/plugin-remote-agents/test/plugin-settings.test.ts
packages/plugin-remote-agents/test/secret-provisioning.test.ts
packages/plugin-remote-agents/test/capability-failover.test.ts
packages/plugin-remote-agents/test/owner-approval-broker.test.ts
packages/plugin-remote-agents/test/host/host-runtime.test.ts
packages/plugin-remote-agents/test/host-scaffold.test.ts` passed 63 tests in 7 files.

## Closed findings

1. Settings proof ingress now validates timestamps and the owner signature before proposing, and
   concurrent settings proposals require the winning revision plus `proofId`.
2. Secret descriptors enforce a strict allowlist, ignore extra fields, and merge revisions
   deterministically; delayed fetches recheck the descriptor under a per-secret lock before
   overwriting a newer local rotation.
3. Capability failover is wired to live Raft leader observations, voters plus joint-consensus
   members, authenticated peer exchange, persisted last-seen state, and durable readiness; returning
   voters share `emergencyEligible` to prevent mutual yield, and reconciliation clears temporary
   yield.
4. The owner-approval broker binds settings approvals to the current cluster identity, rejects
   `authorizeProof` for settings, validates cancel/revoke state, and rejects replay.
5. Direct `setPluginSettings` and broker `authorize` share in-flight and consumed tracking through
   `setSettingsProofLifecycle`. Active proposals block cancellation and browser-unavailable state
   changes; committed or indeterminate proposals consume the proof durably, and committed approvals
   report `{ state: 'approved', consumed: true }`.
6. The broker links a direct settings proof to its originating approval through the verification
   service without relying on prior `getApproval` polling. Consumed/in-flight checks run before
   expiry clears the proof, and request-level keys consistently use `request:<requestId>`.

The final review verified the complete closure of the fifth-review blocker: cancellation remains
blocked after expiry while a proposal is in flight, returns `proof-replayed` after commit, and the
approval status remains consumed. No blocking findings remained.

## Coverage confirmation

- **1.1**: cluster plugin service, status/subscription, writer resolution, allowlisted peer RPC,
  authenticated/trusted peer checks — met.
- **1.2**: replicated versioned non-secret settings, validation, secret/machine-local rejection,
  proof consumption and new-node catch-up — met.
- **1.3**: protected secret delivery over the authenticated mesh into DSH credential records,
  value-free descriptors, readiness, offline catch-up, tamper rejection and serialized rotations —
  met.
- **1.4**: shared capability failover policy for one, two and three-or-more voters, quorum-absence
  timer, priority selection/yield, returning-node check, partition disclosure, joint membership and
  unchanged Raft fencing — met.
- **1.5**: allowlisted owner-approval broker over the existing WebAuthn ceremony, secret-free
  status/binding, expiry/deny/cancel/browser errors, durable single-use consumption and shared
  settings lifecycle — met.

## Bounded simplification outcome

No further safe simplification was required for acceptance. The reviewer confirmed the lane code,
tests, README and generated `lib` are consistent with tasks 1.1–1.5.

## Boundaries

This record covers implementation tasks 1.1–1.5 and the reviewed Lane 1 commit only. It is written
by the lead after the fresh reviewer returned PASS and does not review or mark its own task 1.6
checkbox.

## Refresh review after Lane 2 contract repairs

- **Reviewer/session**: `lane-1-reviewer-refresh` (fresh read-only `subagent_codex`)
- **Reviewed commit**: `1012dcc49`
- **Verdict**: PASS
- **Findings**: none.

Because Lane 2 repairs later touched the shared Lane 1 sources in `packages/plugin-remote-agents` and
`packages/mesh-core`, a fresh reviewer re-inspected tasks 1.1–1.5, the diff
`3e6c2fa89..1012dcc49` and the current implementations. The reviewer confirmed that the Lane 2
changes preserve all Lane 1 contracts, including namespace/schema constraints and hash alignment for
the initialization proof, rejection of mismatched proofs, and single-use consumption during settings
writes. The reviewer independently ran 54 tests across five files, all passing, and found no
redundant mechanisms requiring removal. The reviewer observed another session advancing HEAD during
its run and verified that Lane 1 source and `lib` files were unchanged from `1012dcc49`. The later
Lane 4 merge (`8f6f670f0`) did not modify Lane 1 source or `lib` files.
