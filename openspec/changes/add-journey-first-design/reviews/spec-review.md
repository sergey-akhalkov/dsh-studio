# Spec Review

- **Change**: `add-journey-first-design`
- **Reviewer**: fresh read-only Codex sessions `spec-reviewer-journey-design` and
  `spec-reviewer-journey-design-2`; plan author is `lead`
- **Reviewed commit**: `26a76836be24707aa453b796cb41868ac4d288f5`
- **Prior reviewed commit**: `9b216dca659748763e404cf2618cfa2eb0a47937`
- **Verdict**: PASS
- **Scope**: `proposal.md`, `design.md`, `specs/packaged-skills/spec.md`,
  `specs/session-guidance/spec.md`, `specs/openspec-explore/spec.md`,
  `specs/openspec-delivery-flow/spec.md`, `tasks.md`, current guidance assets, relevant
  specifications and active-change deltas, huashu and answer-page source/manifests/tests,
  installed prompt/skill registry contracts, and OpenSpec delivery/rulebook tests.

## Findings and closure

The first review at `9b216dca6597` returned FINDINGS with two blocking gaps:

1. Parallel lane ownership conflicted with the prescribed repository-wide build, lane
   worktrees/environments were unspecified, and generated `packages/plugin-huashu-design/lib/**`
   ownership overlapped. Closed: the plan now defines isolated lane worktrees/environments,
   exclusive lockfile ownership for lane 1, package-local TypeScript compilation for lane-1
   verification with temporary generated `lib/**` restored before handoff, and a single
   serial-tail dependency install, build and generated-output task. Design D5 records the same
   boundary.
2. The required bounded post-GREEN simplification pass was absent inside tasks 1.1, 1.2, 2.1 and
   2.2. Closed: each applicable task now requires the bounded pass before lane review, allows
   "no safe simplification", preserves behavior/contracts/tests, and reruns affected checks.

No blocking findings remain on the second review.

## Review conclusion

The plan covers observable requirements, failure paths, traceability, review gates, compatibility
and rollback. The installed DSH `0.4.0-rc.1` registry supports the proposed named prompt
section, and the huashu adapter preserves upstream content, resource resolution and local skill
override precedence. The 800-byte/200-token prompt budget is feasible. Delivery guidance currently
measures 10,225 bytes; fitting the additions within 10,240 requires the planned compression while
preserving existing obligations, and remains an implementation check. The plan preserves
`bake-approved-design` and `require-design-feasibility`: three variants must remain feasible,
selected references remain tracked, and material UX changes require renewed approval and review.
No approved prototype reference is required for this prompt/guidance-only change.

This is a read-only plan review, not implementation approval evidence. No implementation tests
were run and no not-yet-built behavior was verified.
