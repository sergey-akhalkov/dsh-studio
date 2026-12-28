# Console-free LAN onboarding implementation review

- Baseline criteria: commit `63e937fe6` (OpenSpec spec review PASS in `reviews/spec-review.md`).
- Implementation commits reviewed: `5e05bd533` (initial vertical slice), `d9b867e3c` (review fixes), `2a34c3d2a` (committed-membership and revocation-ownership fixes).
- Reviewer route: preferred Codex, fresh independent read-only sessions; no credentials were provided.

## Review rounds

1. `lan-onboarding-review` at `5e05bd533`: **BLOCKED** with four findings — revocation did not invalidate approved provisioning; unresolved admissions lacked durable Raft operation correlation and could block conclusively uncommitted admissions; transient provisioning/startup failure deleted the local join session recovery material; syncing progress was hidden once the Host became configured. Repaired in `d9b867e3c`, including persisted proofId correlation, local session `error` persistence, revocation checks, independent progress rendering and regression tests.
2. `lan-onboarding-review-2` at `d9b867e3c`: **BLOCKED** with two findings — `membershipOperationState`/`hasCommittedMembership` used uncommitted `clusterConfig` instead of applied/committed configuration; revocation cleanup in the join completion handler could delete an admission by invitation id before validating joiner ownership. Repaired in `2a34c3d2a` with `RaftNode.committedRoleOf` / applied-configuration checking, ownership validation before deletion, a real pending-Raft-entry regression test and a cross-session revocation attack test. The reviewer confirmed the other four findings closed.
3. `lan-onboarding-review-3` at `2a34c3d2a`: **PASS** — no blocking findings; pending membership is checked against applied Raft configuration; revocation cleanup validates both node id and public key; affected suites passed (18 tests including both new regression cases); no regressions or additional security issues; no DSH core, dependency, configuration or installer changes.

## Implemented boundary

- Plugin-only managed network material and listener/join target/discovery when the explicit static `network` block is omitted; explicit static TLS/PSK/peer deployments keep their existing path.
- Fresh PC opt-in scan-only UDP discovery and outbound signed prepare/request/confirm/complete handshake; trusted PC runs the inbound plugin-owned join listener. Discovery carries only public join-target fields.
- Owner-proof `worker.add` admission, persisted idempotent approved admissions, X25519/AES-256-GCM provisioning of cluster id/PSK/endpoints/roster/credential, Raft replication of owner trust and roles, joiner success only after replicated state is observed, and revocation-before-fetch refusal.
- Pending deny/expiry/mismatch commit no trust or membership; uncertain outcomes preserve an unresolved admission correlated by proof id and reconcile committed/pending/conclusively-uncommitted operations across restart; local join sessions survive provisioning startup failure.
- Settings primary flow: Create a cluster on this PC, Find clusters on this LAN, Request to join, matching-code confirmation, waiting/syncing/success/denied/expired/retry states rendered independently of configured activation, trusted-side pending Approve PC (owner verification) / Deny. Manual invitation UI remains only in the configured advanced section for explicit static-network deployments. Strings are localized (EN/RU), status/alert roles and progress visibility are tested, and existing focus restoration covers async actions.

## Verification evidence

- Real-loopback Host tests (`packages/plugin-remote-agents/test/host/lan-onboarding.test.ts`): discovery lists target only; request creates no trust; pending deny/expiry/mismatch commits nothing; matching-code approval joins and replicates owner trust/roles; approved admission survives expiry and trusted restart; retry does not duplicate; delayed/unavailable-quorum unresolved handling; conclusive-uncommitted release; revocation-before-fetch including cross-session deletion attempt; provisioning startup failure recovery; joiner restart during syncing.
- Client tests (`test/client/onboarding.test.ts`): primary payload builders need no pasted JSON/node id/endpoint/PSK; waiting/syncing/success/denial/expiry/retry presentation, polling/retry helpers and progress visibility.
- mesh-core tests: join-target discovery metadata has no secrets; Raft pending membership entry reports `pending` until applied and `committed` afterwards.
- Affected check on `2a34c3d2a`: `tsc` exit 0; Biome check exit 0 (125 warnings, 33 infos); build exit 0; generate exit 0 (890 files match); affected Vitest 40 files / 313 tests passed; `validate-repo` 2082 files/26 plugins no problems; composition/installer validators exit 0; `openspec validate "add-remote-agents" --strict` valid.
- Mounted installed DSH Web `0.4.0-rc.1` evidence with two isolated throwaway hosts and a virtual WebAuthn authenticator was captured on the built tree at `d9b867e3c` (the later `2a34c3d2a` refinement changes committed-membership checks covered by Host/Raft tests): Create cluster → LAN discovery → Request to join → matching code confirmed on both → owner-approved join with loopback owner page → B configured/syncing progress visible → `This PC joined the cluster.` with replicated owner device, worker role and leader. Screenshots: [`reviews/ui/lan-onboarding-a-configured.png`](ui/lan-onboarding-a-configured.png), [`reviews/ui/lan-onboarding-b-joined.png`](ui/lan-onboarding-b-joined.png). Details and limits are in `reviews/owner-acceptance.md`.

## Limits

- This is automated two-local-host/loopback and virtual-authenticator evidence, not real two-PC, real Windows Hello/hardware-key or DSH Desktop acceptance. On the shared local machine host B's loopback owner page reports `busy-port` because host A owns `localhost:47823`; separate physical PCs have separate loopback ports.
- Tasks 4.8 (real authenticator/Desktop/second physical PC failure states), 4.10 (mounted remote Workspaces/remote panel/Tab/focus/theme/narrow-layout and live drag/drop gaps), 6.1 refreshed conformance map, 6.2 final full gate, 6.3 integrated review, 6.4 GIF and 6.5 PR remain open and are not claimed by this review.
- Post-PASS test-harness stabilization in `3729d086a` only makes the startup-failure test's blocking TCP server destroy accepted sockets (preventing a teardown wait under concurrent Raft client connections); product code is unchanged from the reviewed `2a34c3d2a` tree, and the affected suite rerun passed 313/313 in 4.94s.
