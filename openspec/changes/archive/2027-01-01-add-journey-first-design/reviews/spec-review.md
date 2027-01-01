# Spec Review

- **Change**: `add-journey-first-design`
- **Reviewer**: fresh read-only Codex sessions `spec-reviewer-journey-design`,
  `spec-reviewer-journey-design-2` and `spec-reviewer-journey-design-3`; plan author is `lead`
- **Reviewed commit**: `66bc5e8f7203282c6d433b7f892f3e0b5461d379`
- **Prior reviewed commit**: `26a76836be24707aa453b796cb41868ac4d288f5`
- **Verdict**: PASS
- **Scope**: `proposal.md`, `design.md`, `specs/packaged-skills/spec.md`,
  `specs/session-guidance/spec.md`, `specs/openspec-explore/spec.md`,
  `specs/openspec-delivery-flow/spec.md`, `specs/openspec-skills/spec.md`, `tasks.md`,
  current guidance assets, relevant specifications and active-change deltas, huashu and
  answer-page source/manifests/tests, installed prompt/skill registry contracts, and OpenSpec
  delivery/rulebook tests.
- **Approval for plan amendment**: the owner explicitly approved raising the delivery-guidance
  ceiling from 10,240 to 11,264 UTF-8 bytes after Apply found that lossy compression was removing
  required existing policy clauses.

## Findings and closure

The first review at `9b216dca6597` returned FINDINGS with two blocking gaps:

1. Parallel lane ownership conflicted with the prescribed repository-wide build, lane
   worktrees/environments were unspecified, and generated `packages/plugin-huashu-design/lib/**`
   ownership overlapped. Closed: the plan defines isolated lane worktrees/environments, exclusive
   lockfile ownership for lane 1, package-local TypeScript compilation for lane-1 verification
   with temporary generated `lib/**` restored before handoff, and a single serial-tail dependency
   install, build and generated-output task.
2. The required bounded post-GREEN simplification pass was absent inside tasks 1.1, 1.2, 2.1 and
   2.2. Closed: each applicable task requires the bounded pass before lane review, allows
   "no safe simplification", preserves behavior/contracts/tests, and reruns affected checks.

The second review at `26a76836be24` returned PASS with no blocking findings.

After implementation discovered that the 10,240-byte ceiling forced loss of required existing
delivery policy, the plan was amended with owner approval: an `openspec-skills` delta raises the
ceiling to 11,264 bytes, the design/tasks/tests record the new ceiling, and task 2.2 was reopened
to restore the complete policy. The third review at `66bc5e8f7203` returned PASS with no blocking
findings. It verified consistency of the new ceiling across proposal, design, tasks and the new
delta, preserved loading/separation/manifest/branch-freshness requirements, and confirmed no
conflicting installed platform limit.

## Review conclusion

The plan covers observable requirements, failure paths, traceability, review gates, compatibility
and rollback. The installed DSH `0.4.0-rc.1` registry supports the proposed named prompt
section, and the huashu adapter preserves upstream content, resource resolution and local skill
override precedence. The 800-byte/200-token prompt budget is feasible. The delivery guidance
measured 10,225 bytes at baseline; the raised 11,264-byte ceiling leaves 1,039 bytes for the new
rules and restored policy, with final compliance remaining an implementation check. The plan
preserves `bake-approved-design` and `require-design-feasibility`: three variants must remain
feasible, selected references remain tracked, and material UX changes require renewed approval and
review. No approved prototype reference is required for this prompt/guidance-only change.

This is a read-only plan review, not implementation approval evidence. No implementation tests
were run and no not-yet-built behavior was verified.
