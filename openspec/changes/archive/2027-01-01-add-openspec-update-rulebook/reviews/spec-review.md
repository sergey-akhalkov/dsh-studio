# Spec Review

- **Change**: `add-openspec-update-rulebook`
- **Reviewers**: fresh read-only `subagent_codex` sessions `spec-reviewer-rulebook` (initial) and
  `spec-rereview-rulebook` (repair check); author is `lead`
- **Base**: `53dfb32e0f0aa78ac320cd8751cd9c63c3106490`
- **Reviewed commit**: `281a4b22b07457fe7cbf7a0e644eabc6c8a8e803`
- **Prior reviewed commit**: `f3525340f775efdfbe2187d165fa2604dbed2be1`
- **Verdict**: PASS
- **Scope**: `proposal.md`, `design.md`, `specs/openspec-skills/spec.md` delta, `tasks.md`, and the
  current rulebook host/client sources, tests, specs and release rules used by the plan.

## Findings and closure

The initial review at `f3525340f775` returned one blocking finding: visual evidence was scheduled
after conformance and integration review, although conformance must capture final rendered
evidence and integration review must verify it; the GIF task also allowed a single frame instead
of a genuine GIF for a visible change. Closed: task 2.3 now captures and inspects real rendered
settings evidence of the Update card before integration review, task 2.6 requires a genuine GIF
or remains open with a concrete reason or explicit owner exception, and design decision D4
records both rules. Non-blocking observations were addressed too: the panel tests assert the
`view: 'summary'` row summary names Update, the full-gate wording no longer promises an unrelated
setup suite, and the migration plan uses in-process `plugin_manager` installation without a
manual reload.

The fresh re-review at `281a4b22b074` confirmed the blocker is closed and found no remaining
blocking issue. The MODIFIED delta targets the current main-spec requirement
`Plugin settings rulebook with plugin-managed workflows`, preserves its existing scenarios and
adds the Update command, rules and scope. The plan is feasible against the current host rulebook,
client rendering, type unions and tests; the release path matches the repository's direct release
flow and the owner's follow-up request. This is a plan review, not implementation approval
evidence.
