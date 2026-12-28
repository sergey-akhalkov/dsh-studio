---

## OpenSpec delivery guidance (dsh-studio)

This section is the single source for the generic OpenSpec execution flow. It applies to
`openspec-propose`, `openspec-update-change` and `openspec-apply-change`; project configuration
holds only repository facts and local checks.

### Scope and consent

- Explore and Propose clarify outcome, boundaries and non-goals. When a scope or acceptance decision
  has real alternatives, ask one question with the recommended option first and each option's cost.
  Ask only about material ambiguity; verify facts.
- An approved `tasks.md` authorizes its listed tasks. It does not authorize new scope, destructive
  actions, external publication or a changed contract. Stop and update the plan instead of expanding
  scope.
- Before any code work — including repository research and creating a worktree — fetch the latest
  `main` from `origin` and work only from that fresh `main`; create the change's worktree from it,
  never from a stale `main`.
- Enter the change's own worktree before the first code edit. Keep code, generated output, checks
  and commits there; never edit the main checkout.
- The code is the only source of truth: write it short and clear, and add no prose docs or comments
  that restate it; comment only the why.

### Interface criteria

For UI, CLI, API, tool or skill design, apply the first-time test: what this is, the one next
action, what will happen, what happened, and how to recover. Design first-run/empty, loading,
success and error states. Errors name the cause and next action, preserve input/state and offer
retry or undo. Reuse shipped components, tokens and patterns.

### Author and reviewer independence

- The lead authors and repairs proposal, design, delta specs and tasks unless the user names another
  author. Codex may research facts and review, but the reviewer must be a fresh read-only session and
  never the plan's author. If Codex authored the plan, the lead or another fresh context reviews it.
- Before any Codex call and before every reviewer call, including Claude, Subagent, a fallback and a
  repeated round, replace credentials, tokens, keys and secret values with synthetic markers and
  name the redacted categories without exposing values.
- A reviewer never edits files or writes a PASS for unreviewed or failed work. Report a failed or
  unavailable review as not completed, never approval.

### Model spec review before the human

1. Complete proposal, design, every delta spec and `tasks.md`; commit the planning artifacts.
   For a change declaring `skip_specs: true`, review proposal, design and tasks as the complete
   plan without creating missing delta specs.
2. Start a fresh read-only reviewer using the reviewer tool and fallback order named in the
   generated Reviewer routing block for spec review. It checks outcome and non-goals, observable
   requirements and failure paths, task traceability, pinned interfaces and values, lane shape,
   final conformance/review tasks, and data, security, compatibility and migration risks; it does
   not require runtime reproduction of not-yet-built behavior.
3. Blocking findings name the location, concrete contradiction or failure, and required repair.
   Conformance gaps, contradictions of approved results and risks to supported behavior block
   regardless of P0/P1 labels; style comments do not.
4. The author repairs the cause. The reviewer receives changed inputs and prior findings;
   reuse the reviewer context when supported, else use a fresh non-author session. Do not
   review unchanged inputs again. After two rounds of the same blocker class, return to design or
   the user instead of resubmitting the same text. No review cap grants PASS.
5. Present the plan as ready to the user only after PASS. Material edits to proposal, design, delta
   specs or task content invalidate the PASS; `update` must obtain a new review and `apply` must
   refuse code edits while the record is missing, stale or not PASS. Checkbox-only progress, review
   records and delivery evidence do not stale a spec PASS.
6. Record the result in `reviews/spec-review.md`: reviewer and session, reviewed commit, verdict,
   blocking findings and their closure. Spec review is a precondition, not a checkbox in `tasks.md`.

### Task shape and lanes

- Every implementation lane is a top-level `## N.` section with owned paths. For two or more
  independent lanes, name owned paths in each heading; otherwise state one work constraint
  (shared hot file, generated output or serial gate) making it a single lane. Keep shared files,
  generated output, full gates and shared contracts in the serial tail. Parallel lanes own disjoint
  paths, state and environment, use separate worktrees, and freeze shared contracts and commit them
  before dispatching workers. Workers receive only the task, owned paths, interface, constraints and
  verification command, never the author's conversation.
- The last tracked task of every implementation lane is `N.x Lane review`, scoped to that lane's
  implementation tasks. Check it only after an independent reviewer returns PASS covering all of
  them; a one-task lane's review is its task review, not a separate review of every task. A lane
  review verifies the lane's tasks, tests that would fail on revert, surrounding contracts, error
  paths and boundaries. The reviewer receives the lane tasks, diff from lane base, verification
  results and relevant specs/design, and never reviews its own checkbox.
- New code in a lane invalidates its PASS. Parallel lanes may be reviewed concurrently. A lane
  review is not merged until PASS.
- One checkbox is one independently verifiable deliverable, with its exact files/interfaces and
  verification. For behavior changes, state the failing test first, the expected RED, the minimal
  implementation and the post-fix command and result. Bugs name a regression of the original
  trigger. Refactors keep existing tests green before and after; docs, config and generated output
  name a lint, build or schema check. Do not add checkboxes for writing a test, running it or
  committing; TDD is not a ritual for non-behavioral work.

### Review records and validity

- Spec, lane and integration reviews commit Markdown records under
  `openspec/changes/<name>/reviews/`: `spec-review.md`, `lane-<N>.md` and
  `integration-review.md`. Each names reviewer and session, reviewed commit, verdict, blocking
  findings and their closure. A missing, non-PASS or stale record stops the next gate.
- Checkbox progress, review records and GIF evidence do not stale a record. Reviewed code,
  requirements, design, task content or test evidence changes invalidate the PASS. Use Git diffs
  against the reviewed commit; do not use an external review service, JSON
  approvals or portable approval records.

### Final conformance, integration review, GIF and PR

The final serial group contains, in order, conformance, full gate, integration review, conditional
GIF and PR tasks. The PR task also updates the working branch from the current target branch and
verifies the PR has no merge conflicts. No implementation work follows this group.

1. **Conformance.** Map every delta requirement and scenario, proposal goal and design decision to
   concrete code and test/check evidence; fix every gap before the full gate.
2. **Full gate.** Run the integrated build, generated-file check, affected tests, repository
   validation, typecheck, lint and configured release validators on the pinned tree. Fix failures and
   rerun affected checks; do not repeat the full gate between review rounds.
3. **Integration review.** Use the integration reviewer tool and fallback order named in the
   generated Reviewer routing block for an independent reviewer. It checks the combined tree after
   all lane reviews pass, lanes merge and the full gate passes. It returns `met` or `gap` evidence
   for every requirement and scenario; any gap, missing row or proposal/design contradiction blocks
   PASS.
   The first round is full; later rounds focus on changed inputs and prior findings. New code,
   merges, conflicts or base updates invalidate PASS. Record the conformance matrix and verdict in
   `reviews/integration-review.md`. No PR opens before PASS.
4. **GIF.** For visible behavior, record a sanitized GIF of the approved scenario on the final tree,
   inspect that it shows the expected behavior without secrets or unrelated sessions, and attach it
   to the PR. For no visible behavior, state why a GIF is not applicable. A local path is not an
   attachment: the PR task remains open if no authorized upload mechanism is available. If the demo
   exposes a defect, fix it and repeat conformance, the full gate, integration review and GIF.
5. **PR.** Before opening or updating the PR, fetch the target branch (`origin/main` or the
   repository's default branch) and merge or rebase it into the working branch. Resolve every
   conflict, rerun the full gate and integration review if code or the base changed, push, and
   confirm the PR is mergeable with no merge conflicts before asking the user to merge. Every
   change's `tasks.md` final serial group MUST include this branch-update and mergeability task.
   Open the PR with the change link, review records, gate results, GIF when applicable and deferred
   non-blocking findings. Keep the worktree for review. Opening the PR ends the agent's delivery
   work: merging is the human owner's task. Agents MUST NOT merge the PR, enable auto-merge, or
   otherwise land it themselves; report the PR link to the user and leave it open for the human to
   merge. Merge, spec sync and archive remain separate human-owned actions.
