# Spec Review — add-remote-agents

- Change: `add-remote-agents`
- Worktree: `D:\sa-gh\dsh-setup\.agents\worktrees\add-remote-agents`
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
