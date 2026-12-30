# Spec Review

- **Change**: `rework-hindsight-cluster-memory`
- **Plan author**: `lead`
- **Latest verdict**: FINDINGS (round 2); repairs awaiting fresh round 3
- **Current status**: Open — no PASS recorded

## Round 1 — reviewer `spec-reviewer-hindsight`, commit `f245ed554`

Fresh read-only `subagent_codex` session; scope: `proposal.md`, `design.md`, all delta specs, `tasks.md`, existing specs/contracts/source as needed. Verdict: FINDINGS.

### Blocking findings

1. **No executable first-initialization path.** `hindsight-memory` requires every writer to restore from remote before serving and allows export only after restore, while fresh standalone/cluster setups have no existing generation and "explicit initialization" has no operation, authorization, or task. Repair: define an owner-authorized first bootstrap that creates and publishes the first verified generation, defines standalone without remote, and forbids bootstrap during failover.
2. **Mandatory fast-forward blocks recovery after an expected divergence.** An offline writer may hold unpublished commits while another writer advances remote; activation must reconcile the histories before restore. Repair: fetch both histories, retain local generations, select the winner, and publish a full-snapshot descendant of the current remote head without force or snapshot rebase.
3. **Two-voter policy misses follower loss and cold start.** The timeout is defined only from absence of the capability owner's response. When the follower goes offline or no owner has been established after startup, it is undefined when the surviving voter gains emergency authority. Repair: define peer-contact timing for owner and non-owner, the current owner's transition after losing quorum, and cold-start behavior.
4. **Telegram assumptions conflict with existing requirements.** `cluster-mesh` requires existing Telegram mesh behavior unchanged while the plan allows two emergency Hubs, and `telegram-bridge` file sharing requires an active leader lease. Repair: add the limited capability-ownership exception to `cluster-mesh`, and define and test whether file sharing is supported or explicitly refused in emergency mode.
5. **Required independent review and delivery stages are missing.** `tasks.md` has no per-lane review tasks, conformance mapping, independent integration review, conditional GIF, or final PR task with branch refresh and mergeability check; sync/archive is assigned to workflow follow-up instead of remaining owner actions. Repair: add the required lanes/reviews and final serial delivery group.
6. **Tasks do not meet the executable task contract and gate ordering.** Behavioral tasks only say "verify with tests" without failing test first, expected RED, and concrete command/result; the cross-package suite is created after the full gate and docs follow it. Repair: name RED tests, commands and expected results in each behavior task, distribute lane tests into the owning lanes, and place integration-suite creation before conformance and the final gate.
7. **Required user settings and first-run path is undefined.** Removing installer prompts leaves no specified accessible surface for configuring remote/credentials, initializing memory, or recovering from errors; the plan also lacks the interface journey, chosen variant, and approved-reference evidence required by the delivery contract. Repair: define the user-facing settings flow, concrete config schema, owner decisions, and required references before re-review.

## Round 2 — reviewer `spec-reviewer-hindsight-r2`, commit `b7f0a8ace`

Fresh read-only `subagent_codex` session; scope: full current plan at `b7f0a8ace` including all changed inputs since round 1 and the tracked approved prototype. Verdict: FINDINGS. Round 1 findings were addressed by the prior repairs; the following four blockers remained.

### Blocking findings and repairs

1. **Executable owner-approval path was undefined.** The plan required owner authority for settings, credentials, and bootstrap but named only peer authentication and an owner-check hook; it lacked the owner-device ceremony, handoff, waiting, cancel, and expiry in the new journey. Repair: reuse the shipped `OwnerVerificationService`/WebAuthn system-browser ceremony through an allowlisted Remote Agents owner-approval broker; bind single-use proofs to action, target, cluster, payload hash, revision/nonce, expiry; consume proofs atomically; define waiting/cancel/deny/expiry/retry/unavailable behavior and secret exclusion in `design.md`, both delta specs, and tasks 1.5, 2.13–2.15. Revised owner-confirmation prototype revision `c-2026-12-30.3` was shown and approved by the owner at 2026-12-30T13:04:40+03:00.
2. **Approved prototype contradicted validation and Cancel requirements.** Prototype accepted `http://`/`file://`, did not validate branch or preserve empty input correctly, wrote edits directly to shared state, and did not restore saved values on Cancel. Repair: prototype now accepts only `https://`, `ssh://`, `git@host:path`, validates branch and empty inputs while preserving displayed values, and separates saved settings from the draft so Back retains and Cancel restores the last saved revision. Captures, 19/19 verification results, revision, and hash were refreshed; owner approved the changed journey.
3. **Final tasks lacked required visual evidence and delivery gates.** Conformance did not cover approved states/flows with final rendered evidence, integration review did not require reference comparison/whole-journey audit, GIF had no mandatory inspection/actual attachment, base updates did not force re-review, and bounded simplification/seam passes were absent. Repair: tasks 5.3–5.8 now add bounded seam/simplification, conformance with `reviews/ui/` captures and approved-reference matrix, full gate, reference-and-journey integration review with invalidation rules, final GIF inspection/actual PR attachment, and target-branch update with repeat gate/review.
4. **Real Hindsight acceptance had no executable task.** Live verification required real Windows runtime/full-archive round-trip but tasks supplied only fakes. Repair: task 5.2 adds `scripts/accept-hindsight.ts` with a fresh `%TEMP%` `DSH_HOME`, real latest stable compatible embed/API runtime and LLM key, standalone retain/recall, full remote generation/restore with counts/checksums, merge, owner-confirmed Settings flow, two-voter failover/return, sanitized report, and an explicit failed/blocked gate blocking conformance PASS, PR, tag, and publication.

## Round 3 — reviewer `spec-reviewer-hindsight-r3`, commit `ef8ee2d4b`

Fresh read-only `subagent_codex` session; scope: full current plan at `ef8ee2d4b`, changed inputs since round 2, and tracked approved prototype. Verdict: FINDINGS.

### Blocking findings and repairs

1. **Standalone persistence after restart was undefined.** Every writer used a fresh per-activation data directory, while standalone allowed no Git remote and restoration was defined only for cluster generations; restart could start empty standalone memory and fresh-session recall would not detect it. Repair: define a dedicated durable `standalone/home` + `standalone/data` store that survives process crash, Harness restart, and reboot, reopens and verifies the same store before gateway opening, refuses corrupt/locked stores without empty replacement, and is never opened, merged, or reused by cluster activation. Updated `design.md`, `Runtime activation and health supervision`, `Standalone and configured cluster modes`, live acceptance, and tasks 2.2, 2.8, 5.2.
2. **Credential-bearing repository URLs could reach owner confirmation.** The approved prototype accepted ssh passwords, https query tokens, and rendered the raw URL in the owner summary. Repair: Client and Host now accept only `https://host[:port]/path`, literal `ssh://git@host[:port]/path`, or `git@host:path`, reject passwords/other userinfo, query, fragment, whitespace/control, http/file/local paths before creating an owner request or storing/logging the value, and keep them out of approval payloads, settings, Raft, snapshots, and logs. Prototype revision `c-2026-12-30.4` was verified (19/19, including synthetic password and query-token rejection absent from rendered text and confirmation) and approved by the owner at 2026-12-30T13:13:08+03:00; design, delta specs, captures, verification, and tasks 2.12–2.15 were updated.

## Current status

Open — both round 3 repairs are in the working tree awaiting commit and a fresh round 4 read-only review. No PASS is recorded.
