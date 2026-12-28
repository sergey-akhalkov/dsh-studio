# Spec Review

- **Reviewer**: Codex, fresh read-only subagent session `spec-final3`
- **Reviewed commit**: `c39f66921` (plan adaptation after upstream merge `7ddbc1e4e`)
- **Verdict**: PASS
- **Scope**: `proposal.md`, `design.md`, `specs/openspec-skills/spec.md` and `tasks.md` for
  `add-openspec-reviewers`, checked against the accepted `openspec-skills` spec, conformance matrix,
  prior review records, and relevant source/tests/guidance after upstream removed `docs/` and added
  the code-first convention.

## Result

The reviewer found no blocking contradiction or weakened requirement. The adaptation preserves the
change's goals and requirements: task 2.2 now carries reviewer preferences, tool mapping, defaults,
fallback, availability limits, saved-unavailable behavior, next-load application, prompt-level limit
and Subagent tool-route semantics through the schema, settings copy, rulebook, generated guidance
and tests instead of standalone prose docs. The settings copy explicitly labels Subagent as a tool
route, not a fixed model, and a test covers it. Prior findings remain closed: `spawn` counts only
for native Subagent; saved preferences are not overwritten by fallback; Host availability is
separate from session callability; secret redaction, reviewer independence and byte limits remain.
The plan retains mandatory re-checks after code or base changes.

## Prior findings and closure

The review at `921bc0ce8` found that the no-reviewer scenario conflicted with native `spawn`
availability and that provider fallback applied to all backends. It remains closed:

1. Separate delta scenarios cover native Subagent available through its `spawn` provider and no
   reviewer backend registered at all. Codex and Claude are not made available by a provider alone.
2. `rulebookReviewerView` restricts the provider signal to native Subagent; task 1.4, tests and the
   conformance matrix reflect this and cover both negative cases.
3. The settings guidance note explicitly states routing is prompt-level, not technical enforcement,
   and does not enforce a read-only reviewer boundary.

Earlier findings from the first review at `e1e0793c7` (published module entries, redaction for every
reviewer/fallback/repeat, Host-effective versus session-callable separation, 2,048-byte routing-block
bound) remain closed. This PASS covers planning artifacts; implementation, final gate, GIF and
integration review are re-established on the merged tree before PR delivery.
