# Spec Review

- **Change**: `require-design-feasibility`
- **Reviewer**: fresh read-only `subagent_codex` sessions `spec-reviewer-feasibility` and
  `spec-reviewer-feasibility-2`; plan author is `lead`
- **Reviewed commit**: `42045419c6eb0f716031a820a55df5fb37107399`
- **Prior reviewed commit**: `750125a9d7810dba3ef997cc9cdd42da1716e736`
- **Verdict**: PASS
- **Scope**: `proposal.md`, `design.md`, `specs/openspec-explore/spec.md`,
  `specs/openspec-delivery-flow/spec.md`, `tasks.md`, current guidance assets, specs, rulebook,
  tests and DSH contracts/source as needed.

## Findings and closure

The first review at `750125a9d781` returned BLOCKED with three findings:

1. Direct Propose/Update could show a prototype before establishing feasibility, and an in-scope
   task did not have to have verified feasibility. Closed: delivery requirements now require lead
   verification before options or prototypes, including direct Propose/Update without Explore;
   unresolved critical assumptions are excluded from selectable or demonstrated interactions; an
   in-scope task itself has verified feasibility; scenarios and task 1.1 assertions cover them.
2. Unconditional lead-and-Codex verification conflicted with existing collaboration controls and
   fallback. Closed: lead verification is unconditional; Codex verification is required when
   collaboration is active and Codex is available; suspended or unavailable collaboration keeps
   the lead-only evidence threshold and discloses the limitation, with a scenario and test
   assertion.
3. PR task omitted mandatory review renewal and mergeability verification. Closed: task 2.6 now
   requires conflict resolution, the full gate and renewed integration review when code or base
   changes, and explicit confirmation that the PR has no merge conflicts.

Non-blocking corrections were also verified: guidance is read at `OpenSpecSkills` provider
construction, the 10,240-byte assertion applies to delivery guidance (currently 9,712 bytes), and
the planned wording compression must keep it within that limit. The reviewer noted that
`proposal.md` summarizes lead-and-Codex verification without repeating the active/available Codex
qualification; the explicit delta requirements and design decision D1 establish the fallback
without ambiguity.

No blocking findings remain. This is a plan review, not implementation approval evidence.
