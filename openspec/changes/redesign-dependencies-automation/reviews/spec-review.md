# Spec review record

- Change: `redesign-dependencies-automation`
- Branch: `redesign-dependencies-automation` (worktree based on `origin/main` `4959b05e0ccadb0bb2cca0c9795ef6036413d018`)
- Scope: planning artifacts only; this PASS does not approve an implementation.
- Reviewers: independent read-only Codex subagents `codex-spec-review` (round 1), `codex-spec-rereview` (round 2), and `codex-spec-rereview-2` (round 3), none of which authored the change.
- Commits reviewed: `e551788e5` (round 1), `a0a86f3a2` (round 2), `dc38514e9` (round 3, final PASS).
- Redaction: review requests contained only repository paths and planning text; no secrets, tokens, keys, or credentials were supplied.

## Round 1 — BLOCKED at `e551788e5`

Blocking findings required repairs:

1. Cluster configured/unconfigured was undeterminable while Remote agents was disabled or unloaded; needed a durable source independent of the service, `unknown` handling, and transitions.
2. Late-run rejection point was undefined because Schedule creates a session before placement; needed admission before maintenance for leader and standalone, occurrence identity, and restart/missed-week handling.
3. Missed observations needed replay/retention, start/finish, cross-machine boundaries and unknown cases, escalation reachable without a later maintenance run, and best-effort guarantees.
4. The approved prototype contradicted the contract (old Renovate copy, remote/PC labels, missing timing/frequency fields) and had to align with design D6 and the approval record.
5. Design D5 allowed project policy to "narrow or allow"; project policy may only narrow the version policy.
6. Tasks had overlapping write ownership (manifests/Host wiring, locale/removal, generation); needed disjoint lanes, a serial tail for shared manifests/generated files, composition/installer validators in the final gate, and a full-lifecycle placement scenario task.
7. The mandatory multi-session full-lifecycle scenario for the pre-step change was missing as a task, and final tasks lacked rendered/interaction UI evidence with a mandatory GIF.
8. Rollback was insufficient because Schedule tasks persist across downgrade; needed pause/removal of owned tasks and handling of pending deliveries while preserving user tasks and data.

## Round 2 — BLOCKED at `a0a86f3a2`

Findings 1, 2, 5, 6, 7, 8 were closed. Remaining blockers:

- Prior finding 3 still open: cluster-local observations (no quorum/leader, a leader's missing local start) could occur while another PC executes; they must be local suppression/`unknown` or have sufficient global confirmation. Needed partition, leader-change, and quorum-restored-inside-window scenarios.
- Prior finding 4 still open: prototype HTML/PNG promised a local task copy "on every PC" instead of explicitly stating per-PC configuration on each candidate leader; D6/approval record needed alignment.
- New: standalone misses received no escalation despite standalone having a single executor; needed a proven local standalone miss rule and escalation reachable without later maintenance.
- New: single-start refusal was stated unconditionally although journals are local and placement cannot stop an already started step or revoke a losing leader; needed per-PC guarantee scope and cross-PC best-effort alignment in D4 and tests.

## Round 3 — PASS at `dc38514e9`

Final reviewer verdict: **PASS** for the specification (not the unimplemented code).

- Prior finding 3 closed: cluster observations are local suppression/`unknown`, partition/leader-change/quorum-restore scenarios added, and global-miss escalation requires owner confirmation.
- Prior finding 4 closed: prototype HTML/PNG explicitly state separate per-PC setup, aligned with D1, D6, and the approval record.
- Standalone blocker closed: standalone has a proven local miss rule, host-offline is distinguished from cluster all-offline `unknown`, and tasks 2.4–2.5 require durable escalation reachable without the next maintenance run.
- Single-start blocker closed: single-start refusal is scoped to one PC journal, cross-PC starts are best-effort with publication reconciliation, consistent across D4, delta spec, and task 2.3.
- New blocking findings: none.

Checks performed by the reviewer:

- Traced `proposal.md` → three delta specs → `design.md` → `tasks.md`, user constraints, error scenarios, prototype HTML/PNG, and changes since `a0a86f3a2`.
- Checked feasibility against DSH `0.4.0-rc.1` Schedule sources and `origin/main` `4959b05e0` contracts for `automationPlacement` and `mesh-core`.
- `openspec validate "redesign-dependencies-automation" --strict` passed; `git diff --check` clean; worktree clean.

## Lead validation

- `openspec validate "redesign-dependencies-automation" --strict` passed after every repair commit.
- No implementation code, tasks, installs, builds, or tests were run in this proposal turn.
