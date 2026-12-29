# Spec Review — add-remote-agents

- Change: `add-remote-agents`
- Worktree: repository worktree `add-remote-agents`
- Branch: `add-remote-agents`
- Reviewed commit: `292db2c64e747d3cf9a74ba1a7d0db42ad10d196`
- Reviewer: `spec-reviewer` (independent read-only subagent; the plan author is `lead`)
- Review date: 2026-12-28
- Scope: `proposal.md`, `design.md`, `specs/cluster-mesh/spec.md`, `specs/remote-agents/spec.md`, and `tasks.md`, reviewed against repository context and the agreed design.
- Validation: `openspec validate "add-remote-agents" --strict` — passed.

## Verdict

**PASS**

No blocking findings remain. The reviewer made no file changes.

## Review history

- `fb5f4e6bb` — BLOCKED with 8 blockers; repaired in `f6f4b772e`.
- `f6f4b772e` — BLOCKED on owner signing key readability, proof semantics across replicated membership and Telegram, and revocation; repaired in `2ebf853c8`.
- `2ebf853c8` — BLOCKED on node role versus owner authority, enrollment bootstrap, deterministic freshness verification, attention-record headroom, and the local approval exception; repaired in `fcc612599`.
- `fcc612599` — BLOCKED because the installed restore entry point was assigned outside the `mesh-core` lane; repaired in `292db2c64`.
- `292db2c64` — **PASS**, no blocking findings.

## Closed findings

- Owner authority uses opt-in, non-exportable platform or hardware authenticators with human user verification, separate from node pairing and node role. Any paired PC with an owner UI may enroll; headless, unattended, or helper-only nodes have no owner signing authority. No owner private key or silent Host signer exists.
- The first owner key is established only by explicit local confirmation during initial cluster setup and replicated as initial trust. Later owner-device addition or removal requires proof from an already-trusted owner device, verified by every voter; pairing, node role, or local admin UI alone cannot self-enroll. Losing all trusted owner devices is a documented local-reset first-version limit.
- Authorization is pluggable, so Telegram's existing enrollment behavior is preserved. Remote-agents replicated decisions carry proof and authorization context, a replicated monotonic owner-trust revision, and consumed proof ids across failover and restart. Freshness and owner trust are checked at ingress while voters verify deterministically without rejecting committed commands for wall-clock expiry. Worker relayed decisions require current quorum-confirmed owner trust within the configured staleness bound and fail closed while partitioned.
- Revoked nodes lose trust, receive no further roster updates or work, and get only terminal rejection on their next contact. Role changes propagate to trusted nodes.
- Remotely relayed approvals require owner-device proof; local worker owner UI approvals use local OS/user authority without a remote proof.
- The event queue reserves headroom for one attention and one terminal record per in-flight task and limits each task to one unacknowledged attention record. Backpressure tests cover sequential attention requests and all in-flight tasks finishing while the leader is offline.
- Snapshots preserve complete reduced state with bounded Telegram Hub payloads and exclude full session or helper transcripts, attachments, private keys, and credentials. Legacy backup, older-binary fail-closed behavior, and installed restore paths are planned. The `mesh-core` restore entry point source, manifest/bin declarations, published files, and unit tests are owned by group 2; the root wrapper, vendoring, and compatibility integration are owned by group 5.
- Dependency edges cannot be added to running or done tasks; offline/no-quorum drafts are preserved; queue and restore requirements are covered by scenarios and tests.
- Upstream DSH platform prerequisites include a stable owner-authority WebAuthn relying-party ID and origin shared across desktop, web dev, and installed hosts. Task 4.8 requires real-host acceptance or explicit unsupported-host gating.

## Non-blocking observations for implementation

These did not block PASS and are recorded as implementation follow-ups; the reviewed plan was not modified after the PASS.

- Add or rename a scenario for an owner key revoked after the worker's last confirmed trust sync; the current scenario covers revocation before the last sync.
- Add an explicit negative test in task 3.2 for zero trusted owner devices: remote enrollment and administration must remain impossible until the local reset and re-bootstrap path is followed.
- Task 4.8 should name the isolated throwaway profile or DSH home and the owner-run procedure for Desktop acceptance, consistent with the repository session-safety rule, and record where sanitized evidence lives.

## Design clarification re-review

- Reviewed commit: `c7578a472c1a47cfa4ded8def64da2b12e510782`
- Reviewer: `spec-reviewer` (independent, read-only)
- Verdict: **PASS** — the prior spec-review PASS remains valid.
- Change: `design.md` line 36 now distinguishes npm `bundleDependencies`, used only as tarball-packing metadata so the setup tarball contains the already-vendored `@dsh-studio/mesh-core` files, from a DSH bundle row, profile bundle selection or Cordis service. No requirement changed; tasks 5.1, 5.3 and 5.6 remain consistent with this clarification.

## Console-free LAN onboarding criteria review

- Added criteria for U.1–U.6 in commits `baf45bce4` (initial), `e21e72168`, `af0586921` and `63e937fe6` (final).
- Reviewer route: preferred Codex, fresh read-only subagent sessions; no credentials were included.
- `spec-reviewer-lan` at `baf45bce4`: **BLOCKED** — (1) pending expiry/retry semantics conflicted between approval and provisioning; (2) the unconfigured listener contract conflicted with scan-only discovery; (3) provisioning completion did not require replicated trust/roles before success. Repaired in `e21e72168`.
- `spec-reviewer-lan-2` at `e21e72168`: **BLOCKED** — uncertain admission commits needed durable correlation and reconciliation, and an existing lost-request scenario contradicted approved-admission recovery. Repaired in `af0586921`.
- `spec-reviewer-lan-3` at `af0586921`: **BLOCKED** — absence from committed membership did not prove an outstanding proposal could not commit later; unresolved admissions needed durable operation correlation and deferred rollback/re-enrollment. Repaired in `63e937fe6`.
- `spec-reviewer-lan-4` at `63e937fe6`: **PASS** — no blocking findings; durable admission correlation, pending/unresolved handling, delayed-commit/unavailable-quorum tests, scan-only/outbound boundary and success-after-replication criteria are coherent, plugin-only and testable.

## Native remote sessions and Workspaces plan revision

- Reviewed artifacts: `proposal.md`, `design.md`, `specs/remote-agents/spec.md`, `specs/cluster-mesh/spec.md`, `tasks.md`, `reviews/owner-acceptance.md` revised for the owner-approved native remote-session scope (commit `895e5f0ad`, repaired at `b86747b9b` and `e19b77ed2`). Prior spec-review PASS is stale for the revised scope.
- Reviewer route: preferred Codex, fresh independent read-only `subagent_codex` sessions; no credentials, tokens or private keys were included. The tool does not accept follow-up messages, so each repair round used a fresh read-only Codex reviewer with the prior findings and changed inputs.
- `spec-reviewer-native` at `895e5f0ad`: **BLOCKED** — (1) lease fencing covered ordinary remote sessions while a scenario allowed them without a leader; (2) the layout requirement fixed local workspaces below remote groups while DnD required placement between them; (3) the pinned Workspaces adapter had no concrete interception/wrapper and presentation-vs-Host reorder split.
- `spec-reviewer-native-2` at `b86747b9b`: **BLOCKED** — lease/layout/adapter accepted after repair, but the single local-tree sentinel in the presentation order could not represent a PC group between two local workspaces.
- `spec-reviewer-native-3` at `e19b77ed2`: **PASS** — anchored gap overlay (`afterWorkspaceId`/`beforeWorkspaceId`/`index`) represents `local-A → remote-PC → local-B`, survives profile reopen, preserves stock Host order and native local DnD, and never moves a workspace between PCs; no blocking contradictions with the pinned DSH `0.4.0-rc.1` adapter mechanism or the rest of the plan.
- OpenSpec strict validation passed before each review; implementation and real Desktop acceptance remain open and are tracked in tasks 4, 6 and 7.
