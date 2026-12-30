## OpenSpec delivery guidance (dsh-studio)

### Scope and consent

- Explore/Propose clarify outcome/boundaries/non-goals; for alternatives ask one question with the
  recommended option first and each option's cost.
- Approved `tasks.md` authorizes only its tasks; update the plan otherwise.
- Before any code work, including research/worktree creation, fetch the latest `main` from
  `origin` and work only from that fresh `main`, never from a stale `main`.
- Create and enter the change worktree (`enter_worktree`; verify session cwd/branch: creating it is
  not entering) before the first edit.
- The code is the only source of truth.

### Interface criteria and feasibility

Apply Don't Make Me Think and product-consistent pixel-perfect UI to interface design.

For UX-affecting changes, show at least three complete, structurally different journey variants and
get choice before spec review and implementation (direct Propose/Update cannot bypass this).
`design.md` records the journey outcome, entry, steps, actors, handoffs, waits, recovery, boundaries,
selected variant and evidence of three shown variants and one choice; missing/contradictory
records block spec PASS. Polish without new variants; material changes need approval/spec review.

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

- Lead authors/repairs plan unless user names another author; reviewer is a fresh read-only
  non-author (a Codex plan gets lead or another fresh context review), and may research.
- Before any Codex call and before every reviewer call, including Claude, Subagent, a fallback and
  a repeated round, replace credentials, tokens, keys and secret values with synthetic markers and
  name the redacted categories without exposing values.
- A reviewer never edits files or writes PASS for failed/unreviewed work; failed/unavailable review
  is not approval.

### Model spec review before the human

1. Commit planning artifacts.
2. A fresh read-only reviewer checks outcome/non-goals,
   requirements/failure paths, traceability, pinned interfaces/values, platform feasibility in the
   pinned target's source/contracts within allowed scope, lane shape, final conformance/review tasks,
   data/security/compatibility/migration risks, recorded journey and user-choice evidence, and
   approved prototype references (present, self-contained, matching approval). It
   does not require runtime reproduction of not-yet-built
   behavior, but inspects existing contracts and blocks on missing capability, unresolved mandatory
   prerequisite or unapproved/unavailable external change even when recorded upstream.
3. Blocking findings name location, concrete failure and required repair; style never blocks;
   conformance gaps, approved-result contradictions and supported-behavior risks block.
4. Author repairs. Reviewers get changed inputs/prior findings, reusing context when supported or a
   fresh non-author session; never re-review unchanged inputs. Two same-class blocker rounds return
   to design/user.
5. Present plan only after PASS. Material proposal/design/delta spec/task edits stale
   PASS; any reference/states/flows/UX change needs renewed user approval and new spec review and
   stales PASS; `apply` refuses code edits while record is missing/stale/not PASS. Checkbox
   progress, review records and GIF-delivery bookkeeping do not stale spec PASS;
   consistent supplementary comparison evidence leaving inputs unchanged does not; contradictory
   added/changed comparison evidence reopens.
6. `reviews/spec-review.md`: fields `Reviewer`, `Session`, one-SHA `Reviewed Commit`,
   `Verdict`; closure below; not a checkbox.
7. Complete plan: proposal, design, delta specs and tasks (`skip_specs: true` reviews
   proposal/design/tasks). No handoff or implementation without current independent spec-review
   PASS; Apply and `openspec-apply-change` MUST refuse without it.
8. Reviewer-neutral routing: use the configured route and fallback order. If the preferred route
   is unavailable or fails before a verdict, use the next callable candidate and record preferred,
   actual reviewer and reason; a valid verdict, including FINDINGS, keeps the same reviewer; if
   none is callable or all fail before a verdict, report review-incomplete, never self-review or
   PASS.
9. Unavailable or cancelled review: keep handoff and Apply closed. Explicit draft discussion
   carries the leading «Ревью не завершено» notice, is never an approved plan/handoff, and
   draft/cancelled persist until explicit retry starts a fresh review; only a valid current verdict
   makes PASS.

### Task shape and lanes

- Lanes are top-level `## N.` with owned paths (heading paths for independent, else one
  hot-file/generated/serial constraint); shared/generated files, full gates and contracts stay in
  serial tail. Parallel lanes use separate worktrees with disjoint paths, state and environment
  and commit frozen shared contracts first; workers get only task, owned paths, interface,
  constraints and verification.
- Each lane ends with tracked `N.x Lane review`; check it only after independent PASS covers all
  (one-task lane reuses it). It verifies tasks, revert-failing tests, contracts, error paths and
  boundaries. Reviewer gets lane tasks, diff, results and specs/design, never the checkbox.
- New code invalidates lane PASS; reviews may run concurrently; PASS before merge.
- Each checkbox: one verifiable deliverable with exact files/interfaces and verification.
  Behavior changes name failing test first, expected RED, minimal implementation, verification
  command with expected result, bounded simplification after GREEN before lane review; bugs name
  original-trigger regression. The pass removes removable paths/state/duplicate
  rules within the task and direct
  dependencies, keeps behavior/contracts/tests, may report "no safe simplification", and adds no
  separate artifact, checkbox or review. Refactors green before/after; docs/config/generated:
  lint/build/schema checks. No test/commit checkboxes; skip TDD ritual for non-behavioral work.

### Review records and validity

- Spec/lane/integration reviews commit `spec-review.md`, `lane-<N>.md` and
  `integration-review.md` under `openspec/changes/<name>/reviews/`, with reviewer/session,
  commit, verdict, findings and closure; missing, non-PASS or stale records stop the next gate.
- Checkbox, review-record and GIF-delivery bookkeeping changes do not stale a record. Reviewed
  code/requirements/design/tasks/tests or comparison evidence changes, or newly added contradictory
  evidence, invalidate PASS and reopen the review; consistent supplementary evidence leaving inputs
  unchanged does not. Use Git diffs against reviewed commit, not external services/JSON/portable
  approvals. A changed pinned/installed platform
  base, allowed scope or approved prototype/UX invalidates feasibility review.

### Final conformance, integration review, GIF and PR

Final serial group: seam pass, conformance, full gate, integration review, GIF and PR.

Before conformance, run a bounded seam pass over the merged diff: remove duplicate
mechanisms, state/rules and unnecessary adapters; keep behavior/contracts/tests; if code changes,
refresh affected lane reviews and checks; allow "no safe simplification"; no artifact or gate.
Neither pass starts repo-wide or architectural restructuring.

1. **Conformance.** Map every delta requirement/scenario, proposal goal, design decision, and every
   approved prototype state and flow to implementation, code/test and final rendered/interaction
   evidence; fix gaps. Capture approved-state evidence from the reviewed tree under
   `reviews/ui/` with commit, viewport/theme, scenario; missing evidence or unavailable visual
   inspection blocks visual PASS, not source-inferred.
2. **Full gate.** Run integrated build, generated-file check, affected tests, repo validation,
   typecheck, lint and release validators on the pinned tree; rerun only affected checks after a
   fix.
3. **Integration review.** An independent reviewer checks the combined tree after lane reviews,
   merges and full-gate PASS for `met`/`gap` evidence per requirement/scenario; any gap, missing row
   or proposal/design contradiction blocks PASS. It compares final visual/interaction evidence with the approved
   reference; missing evidence or unexplained differences block PASS unless the user approved the
   deviation in `design.md` and current spec review covers it. It also audits final rendered UI and
   whole user journey for Don't Make Me Think and product consistency; concrete visible defects and
   justified in-scope simplifications block PASS and need repair/re-review after code changes.
   Code, merge, conflict, base or comparison-evidence changes invalidate PASS. Record comparison matrix and
   verdict in `reviews/integration-review.md`. No PR before PASS.
4. **GIF.** For visible behavior, the GIF pass is a final first-time-user audit: inspect live path
   and saved GIF for alignment, spacing, typography, control states, copy, feedback, steps, waits,
   handoffs and recovery; fix findings, rerun checks, repeat integration review after code changes,
   and re-record the final GIF before PR. Never hide rough steps or attach a stale GIF; apply the
   same rule to PR updates. Attach a sanitized approved-scenario GIF from final tree without
   secrets/unrelated sessions; for none, state why GIF is not applicable.
5. **PR.** Before open/update, fetch the target branch (`origin/main` or default): merge or rebase
   it into the working branch. Resolve conflicts, rerun full gate and integration review
   if code/base changed, push, and confirm the PR is mergeable with no merge conflicts before
   user merge. Every change's `tasks.md` final serial group MUST include this
   branch-update and mergeability task. Open with change link, review records, gate results, GIF,
   deferred findings; keep worktree. Opening ends delivery; merging is the human owner's
   task. Agents MUST NOT merge the PR, enable auto-merge or otherwise land it; report the PR link
   to the user. Spec sync and archive stay human-owned.
