---

## OpenSpec delivery guidance (dsh-studio)

This section is the single source for the generic OpenSpec execution flow. It applies to
`openspec-propose`, `openspec-update-change` and `openspec-apply-change`; project configuration
holds only repository facts and local checks.

### Scope and consent

- Explore and Propose clarify outcome, boundaries and non-goals. When scope or acceptance has real
  alternatives, ask one question with the recommended option first and each option's cost; otherwise
  verify facts.
- An approved `tasks.md` authorizes only its listed tasks, not new scope, destructive actions,
  external publication or a changed contract. Stop and update the plan instead of expanding scope.
- Before any code work — including research and worktree creation — fetch the latest `main` from
  `origin` and work only from that fresh `main`; create the change's worktree from it, never from a
  stale `main`.
- Enter the change's own worktree before the first edit. Keep code, generated output, checks and
  commits there; never edit the main checkout.
- The code is the only source of truth: write it short and clear, and add no prose docs or comments
  that restate it; comment only the why.

### Interface criteria and feasibility

For UI, CLI, API, tool or skill design, apply the first-time test: what this is, the next action,
what will happen, what happened, and how to recover. Cover first-run/empty, loading, success and
error states. Errors name the cause and next action, preserve input/state and offer retry or undo.
Reuse shipped components, tokens and patterns.

Before offering options or prototypes (including direct Propose/Update), verify each essential
mechanism in the pinned target's source/contracts and allowed repositories. Only implementable
options are selectable: missing capability, assumed/future API, unavailable source, critical
assumption or unapproved external change (e.g. upstream DSH) blocks. Prototypes show only verified
mechanisms, never impossible flows behind a label. Approval grants no out-of-scope work; in-scope
tasks need verified feasibility. `design.md` records base, boundaries, mechanisms, evidence,
dependencies, unresolved prerequisites and assumptions; reassess on base, scope or UX changes.

### Author and reviewer independence

- The lead authors and repairs proposal, design, delta specs and tasks unless the user names another
  author. The reviewer must be a fresh read-only session, never the plan's author; if Codex authored
  the plan, the lead or another fresh context reviews it. Codex may research and review.
- Before any Codex call and before every reviewer call, including Claude, Subagent, a fallback and a
  repeated round, replace credentials, tokens, keys and secret values with synthetic markers and
  name the redacted categories without exposing values.
- A reviewer never edits files or writes a PASS for unreviewed or failed work. Report a failed or
  unavailable review as not completed, never approval.

### Model spec review before the human

1. Complete proposal, design, every delta spec and `tasks.md`; commit the planning artifacts.
   For a change declaring `skip_specs: true`, review proposal, design and tasks as the complete
   plan without missing delta specs.
2. Start a fresh read-only reviewer using the reviewer tool and fallback order in the generated
   spec-review routing. It independently checks outcome/non-goals,
   requirements/failure paths, traceability, pinned interfaces/values, platform feasibility in the
   pinned target's source/contracts within allowed scope, lane shape, final conformance/review
   tasks, and data/security/compatibility/migration risks. It does not require runtime
   reproduction of not-yet-built behavior, but inspects existing contracts and blocks on missing
   capability, unresolved mandatory prerequisite or unapproved/unavailable external change even
   when recorded upstream.
3. Blocking findings name location, concrete failure and required repair.
   Conformance gaps, contradictions of approved results and risks to supported behavior block
   regardless of P0/P1 labels; style comments do not.
4. The author repairs the cause. The reviewer receives changed inputs and prior findings;
   reuse the reviewer context when supported, else a fresh non-author session. Do not
   review unchanged inputs again. After two rounds of the same blocker class, return to design or
   the user instead of resubmitting the same text. No review cap grants PASS.
5. Present the plan as ready only after PASS. Material edits to proposal, design, delta
   specs or task content invalidate the PASS; `update` must obtain a new review and `apply` must
   refuse code edits while the record is missing, stale or not PASS. Checkbox-only progress, review
   records and delivery evidence do not stale a spec PASS.
6. Record the result in `reviews/spec-review.md`: reviewer and session, reviewed commit, verdict,
   blocking findings and their closure. Spec review is a precondition, not a checkbox in `tasks.md`.

### Task shape and lanes

- Every implementation lane is a top-level `## N.` section with owned paths. Independent lanes name
  owned paths in their headings; otherwise state one constraint
  (shared hot file, generated output or serial gate). Keep shared files, generated output, full
  gates and contracts in the serial tail. Parallel lanes own disjoint paths, state and environment,
  use separate worktrees, and commit frozen shared contracts before workers start. Workers
  receive only the task, owned paths, interface, constraints and verification command, never the
  author's conversation.
- The last tracked task of every implementation lane is `N.x Lane review`, scoped to its
  implementation tasks. Check it only after an independent reviewer PASS covers all of them; a
  one-task lane's review is its task review. A lane review verifies the lane's tasks, tests that
  fail on revert, surrounding contracts, error paths and boundaries. The reviewer receives the
  lane tasks, diff from lane base, results and relevant specs/design, never its own checkbox.
- New code in a lane invalidates its PASS. Parallel lanes may be reviewed concurrently. A lane
  review is not merged until PASS.
- One checkbox is one independently verifiable deliverable with exact files/interfaces and
  verification. Behavior changes state the failing test, expected RED, minimal implementation and
  post-fix result. Bugs name a regression of the original trigger. Refactors keep tests green
  before and after; docs, config and generated output name a lint, build or schema check. Never add
  checkboxes for writing a test, running it or committing; TDD is not a ritual for non-behavioral
  work.

### Review records and validity

- Spec, lane and integration reviews commit Markdown records under
  `openspec/changes/<name>/reviews/`: `spec-review.md`, `lane-<N>.md` and
  `integration-review.md`. Each names reviewer and session, reviewed commit, verdict, blocking
  findings and their closure. A missing, non-PASS or stale record stops the next gate.
- Checkbox progress, review records and GIF evidence do not stale a record. Reviewed code,
  requirements, design, task content or test evidence changes invalidate the PASS. Use Git diffs
  against the reviewed commit; do not use an external review service, JSON
  approvals or portable approval records. A changed pinned/installed platform base, allowed scope
  or approved prototype/UX invalidates feasibility review.

### Final conformance, integration review, GIF and PR

The final serial group runs: conformance, full gate, integration review, conditional GIF
and PR. The PR task updates the working branch from the current target branch and verifies no
merge conflicts. No implementation work follows this group.

1. **Conformance.** Map every delta requirement and scenario, proposal goal and design decision to
   concrete code and test/check evidence; fix every gap before the full gate.
2. **Full gate.** Run the integrated build, generated-file check, affected tests, repository
   validation, typecheck, lint and configured release validators on the pinned tree. Fix failures and
   rerun affected checks; do not repeat the full gate between review rounds.
3. **Integration review.** Use the integration reviewer tool and fallback order named in the
   generated Reviewer routing block for an independent reviewer. It checks the combined tree after
   lane reviews pass, lanes merge and the full gate passes, returning `met` or `gap` evidence
   for every requirement and scenario; any gap, missing row or proposal/design contradiction blocks
   PASS. The first round is full; later rounds focus on changed inputs and prior findings. New code,
   merges, conflicts or base updates invalidate PASS. Record the conformance matrix and verdict in
   `reviews/integration-review.md`. No PR opens before PASS.
4. **GIF.** For visible behavior, record and inspect a sanitized GIF of the approved scenario on the
   final tree without secrets or unrelated sessions; attach it to the PR. For no visible
   behavior, state why a GIF is not applicable. A local path is not an attachment: leave the PR task
   open when no authorized upload mechanism is available. A defective demo requires
   repeating conformance, gate, integration review and GIF.
5. **PR.** Before opening or updating the PR, fetch the target branch (`origin/main` or the
   repository's default branch) and merge or rebase it into the working branch. Resolve every
   conflict, rerun the full gate and integration review if code or the base changed, push, and
   confirm the PR is mergeable with no merge conflicts before asking the user to merge. Every
   change's `tasks.md` final serial group MUST include this branch-update and mergeability task.
   Open the PR with the change link, review records, gate results, GIF and deferred findings. Keep
   the worktree. Opening the PR ends delivery; merging is the human owner's task.
   Agents MUST NOT merge the PR, enable auto-merge, or
   otherwise land it; report the PR link to the user and leave it open for the human to
   merge. Merge, spec sync and archive remain separate human-owned actions.
