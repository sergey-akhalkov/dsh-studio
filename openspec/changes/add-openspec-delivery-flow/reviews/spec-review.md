# Spec review

- Reviewer: Codex, fresh read-only session
- Reviewed commit: `523c82f8c89470e90f29499e2927b4eeb851c40e`
- Verdict: PASS
- Date: 2026-12-27
- Rounds: 5

## Findings and closure

1. Review invalidation was too broad. Checkbox-only progress, review records and delivery evidence
   are now excluded; material artifact, content and code changes invalidate the matching PASS.
2. Live Workflows consumers were missing: dev host, session-retro, issue-triage, weekly cleanup,
   goal-continuity and release/CI paths are now covered by tasks and delta specs.
3. Delta specs missed affected capabilities. Added deltas for `dev-loop`, `issue-triage`,
   `daily-release`, `goal-continuity` and `session-retro`.
4. `openspec/config.yaml` retained a second copy of generic apply policy. The task now removes both
   the Explore block and `operations.apply.guidance`.
5. The final task group lacked a separate conformance task before integration review. Added it.
6. Implementation lanes overlapped on shared docs/setup/generated files. Shared work now sits in a
   serial implementation lane with its own lane review, followed by the delivery group.
7. Behavioral tasks lacked explicit test-first RED steps. They now name the failing assertion and
   expected failure before implementation.
8. The final gate omitted setup validators. It now includes `validate:composition` and
   `validate:installer`.
9. The repository guard conflicted with negative test fixtures. Bounded negative fixtures and
   absence assertions are explicitly allowed.
10. `daily-release` retained deleted Backlog planner/preparation and Host closeout duties. Those
    requirements were removed or reduced to remaining CI/release-script behavior.
11. `goal-continuity` still referenced a Workflows close in `Evidence stops automatic continuation`.
    The Workflows dependency is removed while the supervisor's checks are preserved.
12. `Completed issue attribution` required finding completed implementations without canonical
    `Fixes` after the source planner was removed. That unsupported obligation and scenario were
    removed; CI collects the canonical directives that exist in archived proposals.

The final review round returned PASS with no blocking findings.
