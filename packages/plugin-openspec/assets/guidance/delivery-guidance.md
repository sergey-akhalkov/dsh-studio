---

## OpenSpec delivery guidance (dsh-studio)

### Scope and consent

- Explore/Propose clarify outcome and scope; on real alternatives ask one question with the
  recommended option first and each option's cost.
- `tasks.md` authorizes only its tasks, not new scope, destructive actions, external
  publication or changed contract; update the plan.
- Before any code work, including research/worktree creation, fetch the latest `main` from
  `origin` and work only from that fresh `main`, never from a stale `main`.
- Enter change worktree before first edit; keep code, generated output, checks and commits
  there, never main.
- The code is the only source of truth: concise, clear; no restating docs/comments;
  comment only why.

### Interface criteria and feasibility

For UI/CLI/API/tool/skill design, apply Don't Make Me Think: make what this is, next action, what will
happen, result and recovery self-evident; cover first-run/empty/loading/success/error states; errors
name cause/next action, preserve input/state, retry/undo; reuse shipped components/tokens/patterns
and product-consistent pixel-perfect UI.

For any UX-affecting change, show the user at least three complete, structurally different journey
variants and get one choice before spec review and implementation (direct Propose/Update cannot
bypass this). `design.md` records the journey outcome, entry, steps, actors, handoffs, waits,
recovery, boundaries, selected variant and evidence of three shown variants and one user choice;
missing or contradictory records block spec PASS. Polish without new variants; material journey/UX
changes need renewed approval and spec review.

Before offering options or prototypes (including direct Propose/Update), verify each essential
mechanism in the pinned target's source/contracts and allowed repositories. Only implementable
options are selectable: missing capability, assumed/future API, unavailable source, critical
assumption or unapproved external change (e.g. upstream DSH) blocks. Prototypes show only verified
mechanisms, never impossible flows behind a label. Approval grants no out-of-scope work; in-scope
tasks need verified feasibility. `design.md` records base, boundaries, mechanisms, evidence,
dependencies, unresolved prerequisites and assumptions; reassess on base, scope or UX changes.

Before spec review, copy the approved prototype, required local assets and state captures
to tracked `openspec/changes/<name>/design/approved/` (`index.html`); link in `design.md` with
approved states/flows, revision and approval. Scratch/ignored paths never suffice. Direction choice
approves neither plan nor elaboration. Reference/UX changes need renewed user approval and
  stale spec PASS; keep it intact for a user-approved deviation.

### Author and reviewer independence

- Lead authors/repairs plan unless user names another author; a fresh read-only non-author reviews
  it (a Codex plan gets another fresh context review). Codex may research/review.
- Before any Codex call and before every reviewer call, including Claude, Subagent, a fallback and
  a repeated round, replace credentials, tokens, keys and secret values with synthetic markers and
  name the redacted categories without exposing values.
- Reviewers never edit or write PASS for unreviewed/failed work; failed/unavailable review isn't
  approval.

### Model spec review before the human

1. Commit proposal, design, delta specs and `tasks.md`; with `skip_specs: true`, review proposal,
   design and tasks.
2. A fresh read-only reviewer checks outcome/non-goals,
   requirements/failure paths, traceability, pinned interfaces/values, platform feasibility in the
   pinned target's source/contracts within allowed scope, lane shape, final conformance/review tasks,
   data/security/compatibility/migration risks, the recorded journey with variant-selection
   evidence, and approved prototype references (present, self-contained, matching approval). It
   does not require runtime reproduction of not-yet-built
   behavior, but inspects existing contracts and blocks on missing capability, unresolved mandatory
   prerequisite or unapproved/unavailable external change even when recorded upstream.
3. Blocking findings name location, concrete failure and required repair; style comments never
   block. Conformance gaps, approved-result contradictions and supported-behavior risks block
   regardless of P0/P1.
4. Author repairs cause; reviewers check changed inputs/prior findings, never unchanged ones; two
   same-class blocker rounds return to design or user; no cap grants PASS.
5. Present plan only after PASS. Material edits to proposal/design/delta specs/tasks stale
   PASS; any reference/states/flows/UX change needs renewed user approval and new spec review and
   stales PASS; `apply` refuses code edits while record is missing/stale/not PASS. Checkbox
   progress, review records and GIF-delivery bookkeeping do not stale spec PASS;
   consistent supplementary comparison evidence leaving inputs unchanged does not; contradictory
   added/changed comparison evidence reopens.
6. Record in `reviews/spec-review.md`: reviewer/session, commit, verdict, blocking findings,
   closure; precondition, not checkbox.

### Task shape and lanes

- Lanes are top-level `## N.` with owned paths; independent lanes name paths in headings, else
  one constraint (hot file, generated output, serial gate). Shared files, generated
  output, full gates and contracts stay in serial tail. Parallel lanes use separate worktrees
  with disjoint paths, state and environment; commit frozen shared contracts first. Workers get
  task, paths, interface, constraints, verification command; never author conversation.
- Each lane ends with tracked `N.x Lane review` for its implementation tasks; check it after
  independent PASS covers all (one-task lane: same). It verifies tasks, revert-failing
  tests, contracts, error paths and boundaries. Reviewer gets tasks, diff, results,
  specs, never checkbox.
- New code invalidates lane PASS; parallel reviews may run concurrently; PASS precedes merge.
- One checkbox is one verifiable deliverable with exact files/interfaces.
  Behavior changes name failing test first, expected RED, minimal implementation, verification
  command with expected result, bounded simplification after GREEN before lane review, post-fix
  result; bugs name original-trigger regression. The pass removes removable paths/state/duplicate
  rules within the task and direct
  dependencies, keeps behavior/contracts/tests, may report "no safe simplification", and adds no
  separate artifact, checkbox or review. Refactors green before/after; docs/config/generated
  name lint/build/schema check. No checkboxes for test/commit work; TDD isn't
  ritual for non-behavioral work.

### Review records and validity

- Commit records under `openspec/changes/<name>/reviews/`: `spec-review.md`, `lane-<N>.md`,
  `integration-review.md`, naming reviewer/session, commit, verdict, findings, closure; missing,
  non-PASS or stale records stop the next gate.
- Checkbox, review-record and GIF-delivery bookkeeping changes do not stale a record. Reviewed
  code/requirements/design/tasks/tests or comparison evidence changes, or newly added contradictory
  evidence, invalidate PASS and reopen the review; consistent supplementary evidence leaving inputs
  unchanged does not. Use Git diffs against reviewed commit, not external services/JSON/portable
  approvals. A changed pinned/installed platform
  base, allowed scope or approved prototype/UX invalidates feasibility review.

### Final conformance, integration review, GIF and PR

Final serial group: seam pass, conformance, full gate, integration review, conditional GIF and PR;
its PR task updates the working branch from the target branch and verifies no merge conflicts.

Before conformance, run a bounded seam pass over the merged diff: remove duplicate
mechanisms, state/rules and unnecessary adapters; keep behavior/contracts/tests; if code changes,
refresh affected lane reviews and checks; allow "no safe simplification"; no artifact or gate.
Neither pass starts repo-wide or architectural restructuring; use a separate change.

1. **Conformance.** Map every delta requirement/scenario, proposal goal, design decision, and every
   approved prototype state and flow to implementation and final rendered/interaction evidence; fix
   gaps. Capture that evidence for approved states from reviewed tree under `reviews/ui/` with
   commit, viewport/theme, scenario; missing evidence or unavailable visual inspection blocks
   visual PASS.
2. **Full gate.** Run integrated build, generated-file check, affected tests, repo validation,
   typecheck, lint and release validators on pinned tree; fix failures and rerun, not between
   unchanged review rounds.
3. **Integration review.** An independent reviewer checks the combined tree after lane reviews,
   merges and full gate pass, returning `met`/`gap`
   evidence for every requirement/scenario; any gap, missing row or proposal/design contradiction
   blocks PASS. It compares final visual/interaction evidence with the approved reference; missing
   evidence or unexplained differences block PASS unless the user approved the deviation in
   `design.md` and current spec review covers it. It also audits final rendered UI and whole user
   journey against Don't Make Me Think and product consistency; concrete visible defects and
   justified in-scope simplifications block PASS; author repairs, and any code change invalidates
   PASS and requires re-review. First round full; later rounds check changes
   and prior findings. New code, merges, conflicts, base updates or changed/contradictory
   comparison evidence invalidate PASS. Record conformance matrix, comparison and verdict in
   `reviews/integration-review.md`. No PR before PASS.
4. **GIF.** For visible behavior, the GIF pass is a final first-time-user audit: inspect the live
   path and saved GIF for alignment, spacing, typography, control states, copy, feedback, steps,
   waits, handoffs and recovery; fix concrete visible defects and justified in-scope
   simplifications, rerun checks, repeat integration review after code changes, and re-record the
   final GIF before PR. Never hide rough steps or attach a stale GIF; apply the same rule to PR
   updates. Attach a sanitized approved-scenario GIF from final tree without secrets/unrelated
   sessions; for none, state why GIF is not applicable. A local path is not an attachment: leave PR
   task open until authorized upload.
5. **PR.** Before open/update, fetch the target branch (`origin/main` or default): merge or rebase
   it into the working branch. Resolve conflicts, rerun full gate and integration review
   if code/base changed, push, and confirm the PR is mergeable with no merge conflicts before
   user merge. Every change's `tasks.md` final serial group MUST include this
   branch-update and mergeability task. Open with change link, review records, gate results, GIF,
   deferred findings; keep worktree. Opening ends delivery; merging is the human owner's
   task. Agents MUST NOT merge the PR, enable auto-merge or otherwise land it; report the PR link
   to the user. Spec sync and archive stay human-owned.
