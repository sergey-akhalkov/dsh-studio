---

## OpenSpec delivery guidance (dsh-studio)

This plugin-owned section is the single source for the generic OpenSpec execution flow. It applies
to `openspec-propose`, `openspec-update-change` and `openspec-apply-change`; project configuration
holds only repository facts and local checks.

### Scope and consent

- Explore and Propose clarify the outcome, boundaries and non-goals. When a scope or acceptance
  decision has real alternatives, ask one question with the recommended option first and the cost of
  each option. Ask only about material ambiguity; verify facts yourself.
- An approved `tasks.md` authorizes its listed tasks. It does not authorize new scope, destructive
  actions, external publication or a changed contract. Stop and update the plan instead of
  expanding scope silently.
- Enter the change's own worktree before the first code edit. Keep code, generated output, checks
  and commits there; never edit the main checkout.

### Author and reviewer independence

- The lead authors and repairs proposal, design, delta specs and tasks unless the user names another
  author. Codex may research facts and review, but the reviewer must be a fresh read-only session and
  never the plan's author. If Codex authored the plan, the lead or another fresh context reviews it.
- Before any Codex call, replace credentials, tokens, keys and secret values with synthetic markers
  and name the redacted categories without repeating values.
- A reviewer never edits files or writes a PASS for unreviewed or failed work. A failed or unavailable
  review is reported as not completed, never treated as approval.

### Model spec review before the human

1. Complete proposal, design, every delta spec and `tasks.md`; commit the planning artifacts.
   For a change declaring `skip_specs: true`, review proposal, design and tasks as the complete
   plan without creating missing delta specs.
2. Start a fresh read-only reviewer. It checks outcome and non-goals, observable requirements and
   failure paths, requirement-to-task traceability, pinned interfaces and values, lane shape, final
   conformance/review tasks, and relevant data, security, compatibility and migration risks. It does
   not require runtime reproduction of behavior that does not exist yet.
3. Blocking findings name the artifact or code location, the concrete contradiction or failure, and
   the required repair. Conformance gaps, contradictions of approved results and risks to supported
   behavior block regardless of P0/P1 labels. Style and optional simplification comments do not
   block.
4. The author repairs the cause. The reviewer receives the changed inputs and the prior finding
   inventory; reusing the same reviewer context is preferred when supported, otherwise a fresh
   non-author session is acceptable. Do not review unchanged inputs again. After two rounds of the
   same blocker class, return to design or the user instead of resubmitting the same text. No review
   cap grants PASS.
5. Present the plan as ready to the user only after PASS. Material edits to proposal, design, delta
   specs or task content invalidate the PASS; `update` must obtain a new review and `apply` must
   refuse code edits while the record is missing, stale or not PASS. Checkbox-only progress, review
   records and delivery evidence do not stale a spec PASS.
6. Record the result in `reviews/spec-review.md`: reviewer and session, reviewed commit, verdict,
   blocking findings and their closure. Spec review is a precondition, not a checkbox in `tasks.md`.

### Task shape and lanes

- Every implementation lane is a top-level `## N.` section with owned paths. For two or more
  independent lanes, name the owned paths in each heading; otherwise state one work constraint
  (shared hot file, generated output or serial gate) that makes the change a single lane. Keep shared
  files, generated output, full gates and shared contracts in the serial tail. Parallel lanes own
  disjoint paths, state and environment and use separate worktrees; freeze shared contracts and
  commit them before dispatching workers. Workers receive only the task, owned paths, interface,
  constraints and verification command, not the author's conversation.
- The last tracked task of every implementation lane is `N.x Lane review`, scoped to that lane's
  implementation tasks. It is checked only after an independent reviewer returns PASS covering all
  of them. A one-task lane's review is its task review; a separate review of every task is not
  required. A lane review verifies the lane's tasks, tests that would fail on revert, surrounding
  contracts, error paths and boundaries. The reviewer receives the lane tasks, diff from the lane
  base, verification results and relevant specs/design. A lane review never reviews its own
  checkbox.
- New code in a lane invalidates its PASS. Parallel lanes may be reviewed concurrently. A lane
  review is not merged until PASS.
- One checkbox is one independently verifiable deliverable, with its exact files/interfaces and
  verification. For behavior changes, state the failing test first, the expected RED, the minimal
  implementation and the post-fix command and result. Bugs name a regression of the original
  trigger. Refactors keep existing tests green before and after; docs, config and generated output
  name a lint, build or schema check. Do not add separate tracked checkboxes for writing a test,
  running it or committing. TDD is not a ritual for non-behavioral work.

### Review records and validity

- Spec, lane and integration reviews produce committed Markdown records under
  `openspec/changes/<name>/reviews/`: `spec-review.md`, `lane-<N>.md` and
  `integration-review.md`. Each names reviewer and session, reviewed commit, verdict, blocking
  findings and their closure. A missing, non-PASS or stale record stops the next gate.
- Checkbox-only task progress, review records and GIF evidence do not stale a record. Changes to
  reviewed code, requirements, design, task content or the test evidence invalidate the affected
  PASS. Use Git diffs against the reviewed commit; do not use an external review service, JSON
  approvals or portable approval records.

### Final conformance, integration review, GIF and PR

The final serial group contains, in order, conformance, full gate, integration review, conditional
GIF and PR tasks. No implementation work follows this group.

1. **Conformance.** Map every delta requirement and scenario, proposal goal and design decision to
   concrete code and test/check evidence; fix every gap before the full gate.
2. **Full gate.** Run the integrated build, generated-file check, affected tests, repository
   validation, typecheck, lint and configured release validators on the pinned tree. Fix failures and
   rerun only affected checks; no full gate is repeated between review rounds.
3. **Integration review.** An independent reviewer checks the combined tree after all lane reviews
   pass, lanes merge and the full gate passes. It returns `met` or `gap` evidence for every
   requirement and scenario; any gap, missing row or proposal/design contradiction blocks PASS.
   The first round is full; later rounds focus on changed inputs and prior findings. New code,
   merges, conflicts or base updates invalidate PASS. Record the conformance matrix and verdict in
   `reviews/integration-review.md`. No PR opens before PASS.
4. **GIF.** For visible behavior, record a sanitized GIF of the approved scenario on the final tree,
   inspect that it shows the expected behavior without secrets or unrelated sessions, and attach it
   to the PR. For no visible behavior, state why a GIF is not applicable. A local path is not an
   attachment: the PR task remains open if no authorized upload mechanism is available. If the demo
   exposes a defect, fix it and repeat conformance, the full gate, integration review and GIF.
5. **PR.** Open the PR with the change link, review records, gate results, GIF when applicable and
   deferred non-blocking findings. Keep the worktree for review. Merge, spec sync and archive remain
   separate actions; do not merge automatically.
