# Spec Review

- **Change**: `bake-approved-design`
- **Reviewers**: fresh read-only `subagent_codex` sessions
  `spec-reviewer-baked-design` (initial), `spec-rereviewer-baked-design` (repair check) and
  `spec-checker-baked-design` (final); author is `lead`
- **Base**: `4cdfe0c64`
- **Reviewed commit**: `cf097be8ddf14ebbe8975a4431f1d5410c652c1c`
- **Verdict**: PASS

## Findings and closure

The initial review at `de75145bd` found two blockers: contradictory newly added comparison
evidence could preserve PASS while delivery evidence was broadly exempted; and the approved
reference threshold was inconsistent between `material` changes and all reference/UX changes. The
repair at `423daa7d8` addressed both in the delta, design and tasks.

The second review found two remaining occurrences: the design goal still limited reapproval to
material changes, and the main `Spec review precedes the human handoff` requirement kept a broad
delivery-evidence exception because the delta had not modified it. Commit `cf097be8d` removes the
material qualifier from the goal and adds a full MODIFIED block for that requirement, preserving
its scenarios and the active feasibility wording while distinguishing GIF-delivery bookkeeping,
consistent supplementary evidence and contradictory added or changed comparison evidence. Task 1.1
now names those assertions explicitly.

The final fresh read-only review returned PASS and found no remaining blocking contradiction or
traceability gap. The author ran `openspec validate bake-approved-design --strict --no-interactive`,
which reported the change valid before commit `cf097be8d`; the final reviewer did not rerun
write-producing or validation commands.

Spec review is a precondition for implementation and is not a checkbox in `tasks.md`.
