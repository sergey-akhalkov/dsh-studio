---

## OpenSpec delivery guidance (dsh-studio)

Single source for generic OpenSpec flow in `openspec-propose`, `openspec-update-change` and
`openspec-apply-change`; config holds only repo facts/local checks.

### Scope and consent

- Explore and Propose clarify outcome, boundaries and non-goals. On real alternatives ask one
  question with the recommended option first and each option's cost; otherwise
  verify facts.
- Approved `tasks.md` authorizes only its tasks, not new scope, destructive actions, external
  publication or a changed contract. Stop and update the plan instead of expanding.
- Before any code work, including research/worktree creation, fetch the latest `main` from
  `origin` and work only from that fresh `main`; create the worktree from it, never from a stale
  `main`.
- Enter the change worktree before first edit; keep code, generated output, checks and commits there,
  never in main checkout.
- The code is the only source of truth: concise clear code; no prose docs/comments restating it;
  comment only why.

### Interface criteria and feasibility

For UI, CLI, API, tool or skill design, apply first-time test: what this is, next action, what
will happen, what happened, how to recover. Cover first-run/empty/loading/success/error states.
Errors name cause/next action, preserve input/state, offer retry or undo. Reuse shipped components,
tokens, patterns.

Before offering options or prototypes (including direct Propose/Update), verify each essential
mechanism in the pinned target's source/contracts and allowed repositories. Only implementable
options are selectable: missing capability, assumed/future API, unavailable source, critical
assumption or unapproved external change (e.g. upstream DSH) blocks. Prototypes show only verified
mechanisms, never impossible flows behind a label. Approval grants no out-of-scope work; in-scope
tasks need verified feasibility. `design.md` records base, boundaries, mechanisms, evidence,
dependencies, unresolved prerequisites and assumptions; reassess on base, scope or UX changes.

Before spec review, copy the approved prototype original, required local assets and state captures
to tracked `openspec/changes/<name>/design/approved/` (`index.html`); link it in `design.md` with
approved states/flows, revision and approval. Scratch/ignored paths never suffice. Direction choice
approves neither plan nor elaboration. Reference/UX changes need renewed user approval and
stale spec PASS; keep reference intact for a user-approved deviation.

### Author and reviewer independence

- Lead authors/repairs proposal, design, delta specs and tasks unless user names another author.
  Reviewers are fresh read-only sessions, never the plan's author; if Codex authored it, lead or
  another fresh context reviews. Codex may research and review.
- Before any Codex call and before every reviewer call, including Claude, Subagent, a fallback and
  a repeated round, replace credentials, tokens, keys and secret values with synthetic markers and
  name the redacted categories without exposing values.
- A reviewer never edits files or writes PASS for unreviewed/failed work; failed/unavailable review
  is not completed, never approval.

### Model spec review before the human

1. Commit complete proposal, design, every delta spec and `tasks.md`. With `skip_specs: true`,
   review proposal, design and tasks without missing delta specs.
2. A fresh read-only reviewer using generated spec-review routing checks outcome/non-goals,
   requirements/failure paths, traceability, pinned interfaces/values, platform feasibility in the
   pinned target's source/contracts within allowed scope, lane shape, final conformance/review tasks,
   data/security/compatibility/migration risks, and approved prototype references (present,
   self-contained, matching approval). It does not require runtime reproduction of not-yet-built
   behavior, but inspects existing contracts and blocks on missing capability, unresolved mandatory
   prerequisite or unapproved/unavailable external change even when recorded upstream.
3. Blocking findings name location, concrete failure and required repair. Conformance gaps,
   contradictions of approved results and supported-behavior risks block regardless of P0/P1; style
   comments do not.
4. The author repairs the cause. Reviewers get changed inputs and prior findings; reuse context if
   supported, else fresh non-author session; never re-review unchanged inputs. Two same-class
   blocker rounds return to design or user; no cap grants PASS.
5. Present the plan only after PASS. Material edits to proposal, design, delta specs, tasks or
   approved reference stale PASS; `update` re-reviews; `apply` refuses code edits while record is
   missing/stale/not PASS. Checkbox progress, review records and GIF-delivery evidence do not
   stale spec PASS; consistent supplementary comparison evidence leaving inputs unchanged does not;
   contradictory added/changed comparison evidence reopens.
6. Record in `reviews/spec-review.md`: reviewer/session, commit, verdict, blocking findings,
   closure; spec review is a precondition, not checkbox.

### Task shape and lanes

- Every lane is top-level `## N.` with owned paths; independent lanes name them in headings, else
  one constraint (shared hot file, generated output or serial gate). Shared files, generated
  output, full gates and contracts stay in serial tail. Parallel lanes own disjoint paths,
  state/environment, separate worktrees, and commit frozen shared contracts before workers start.
  Workers get only task, owned paths, interface, constraints, verification command, never author's
  conversation.
- Each lane's last tracked task is `N.x Lane review`, scoped to its implementation tasks; check
  only after independent PASS covers all. A one-task lane's review is its task review. It
  verifies tasks, revert-failing tests, surrounding contracts, error paths and boundaries.
  Reviewer gets lane tasks, lane-base diff, results, relevant specs/design, never its own
  checkbox.
- New code invalidates lane PASS; parallel reviews may run concurrently; PASS precedes merge.
- One checkbox is one independently verifiable deliverable with exact files/interfaces, verification.
  Behavior changes name failing test first, expected RED, minimal implementation, post-fix result;
  bugs name original-trigger regression. Refactors green before/after; docs/config/generated
  output name lint/build/schema check. No checkboxes for writing/running tests or committing;
  TDD isn't ritual for non-behavioral work.

### Review records and validity

- Spec, lane and integration review records commit as Markdown under
  `openspec/changes/<name>/reviews/`: `spec-review.md`, `lane-<N>.md`, `integration-review.md`,
  naming reviewer/session, commit, verdict, findings and closure; missing, non-PASS or stale records
  stop the next gate.
- Checkbox, review-record and GIF-evidence changes do not stale a record. Reviewed
  code/requirements/design/tasks/tests/visual evidence changes invalidate PASS; consistent
  supplementary evidence leaving inputs unchanged does not. Use Git diffs against reviewed commit,
  not external services/JSON/portable approvals. A changed pinned/installed
  platform base, allowed scope or
  approved prototype/UX invalidates feasibility review.

### Final conformance, integration review, GIF and PR

Final serial group: conformance, full gate, integration review, conditional GIF and PR; its PR task
updates working branch from current target branch and verifies no merge conflicts. Nothing follows.

1. **Conformance.** Map every delta requirement/scenario, proposal goal, design decision and
   approved prototype state/flow to code/test evidence; fix gaps before gate. Before
   integration review, capture final rendered/interaction evidence for approved states from the
   reviewed tree under `reviews/ui/` with commit, viewport/theme and scenario; missing evidence or
   unavailable visual inspection blocks visual PASS, not source-inferred.
2. **Full gate.** Run integrated build, generated-file check, affected tests, repo validation,
   typecheck, lint and configured release validators on pinned tree. Fix failures and rerun checks;
   do not repeat gate between review rounds.
3. **Integration review.** Use generated integration-review routing for an independent reviewer. It
   checks combined tree after lane reviews, merges and full gate pass, returning `met`/`gap`
   evidence for every requirement/scenario; any gap, missing row or proposal/design contradiction
   blocks PASS. It compares final visual/interaction evidence with the approved reference; missing
   evidence or unexplained differences block PASS unless the user approved the deviation in
   `design.md` and current spec review covers it. First round full; later rounds check changed
   inputs and prior findings. New code, merges, conflicts, base updates or changed/contradictory
   comparison evidence invalidate PASS. Record conformance matrix, comparison and verdict in
   `reviews/integration-review.md`. No PR before PASS.
4. **GIF.** For visible behavior, record and inspect a sanitized GIF of the approved scenario on
   final tree without secrets or unrelated sessions; attach it to the PR. With none, state why GIF
   is not applicable. A local path is not an attachment: leave PR task open without authorized
   upload. A defect repeats conformance, gate, integration review, GIF.
5. **PR.** Before open/update, fetch the target branch (`origin/main` or default) and merge
   or rebase it into the working branch. Resolve conflicts, rerun full gate and integration review
   if code or base changed, push, and confirm the PR is mergeable with no merge conflicts before
   user merge. Every change's `tasks.md` final serial group MUST include this
   branch-update and mergeability task. Open with change link, review records, gate results, GIF
   and deferred findings; keep worktree. Opening ends delivery; merging is the human owner's
   task. Agents MUST NOT merge the PR, enable auto-merge or otherwise land it; report the PR link
   to the user and leave it open for human merge. Merge, spec sync and archive stay
   separate human-owned actions.
