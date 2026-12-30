## OpenSpec delivery guidance (dsh-studio)

### Scope and consent

- Explore/Propose clarify outcome/boundaries/non-goals; for alternatives ask one question with the recommended option first and each option's cost.
- Approved `tasks.md` authorizes only its tasks, not new scope or destructive/publication/contract change; update the plan.
- Before any code work, fetch the latest `main` from `origin` and work from it, never from a stale `main`.
- Enter the change worktree (`enter_worktree`; verify session cwd/branch: creating it is not entering) before editing; keep work there, never main checkout.
- The code is the only source of truth: concise; comment only why.

### Interface

Interface design: Don't Make Me Think; clear next action/recovery; cover first-run/empty/loading/success/error states; errors name cause/next action, preserve input/state, retry/undo; reuse shipped components/tokens/patterns and product-consistent pixel-perfect UI.

UX changes: show at least three complete, structurally different journey variants and get choice before spec review and implementation (direct Propose/Update cannot bypass this).
`design.md` records the journey outcome, entry, steps, actors, handoffs, waits, recovery, boundaries, selected variant and evidence of three shown variants and one choice; missing/contradictory records block spec PASS. Polish without new variants; material changes need approval/spec review.

Before options or prototypes (including direct Propose/Update), verify mechanisms in pinned target's source/contracts and allowed repositories. Only implementable options are selectable: missing capability/API/source, critical assumption or unapproved external change (e.g. upstream DSH) records an unresolved prerequisite. Prototypes show only verified mechanisms, never impossible flows. Approval grants no out-of-scope work; verify in-scope feasibility. `design.md` records base, boundaries, mechanisms, evidence, dependencies, unresolved prerequisites and assumptions; reassess on base, scope or UX changes.

Copy approved prototype, required local assets and state captures to tracked `openspec/changes/<name>/design/approved/` (`index.html`); `design.md` links approved states/flows, revision and approval. Scratch/ignored paths never suffice. Direction choice approves neither plan nor elaboration. Reference/UX changes need renewed user approval and stale spec PASS; retain it for a user-approved deviation.

### Author/reviewer

- Lead authors/repairs plan unless user names one; reviewer fresh read-only non-author (Codex plan: lead or another fresh context review); Codex may research/review.
- Before any Codex call and before every reviewer call, including Claude, Subagent, a fallback and a repeated round, replace credentials, tokens, keys and secret values with synthetic markers and name the redacted categories without exposing values.
- Reviewers never edit or write PASS for failed/unreviewed work.
- Reviewers return PASS or FINDINGS; classify each finding as must-fix or optional. A finding is called a blocker only when the defect itself is a user-only dependency.

### Spec review

1. Commit planning artifacts; `skip_specs: true` reviews proposal, design and tasks.
2. Reviewer checks outcome/non-goals, requirement/failure-path traceability, pinned interfaces/values, platform feasibility in the pinned target's source/contracts, lane shape, conformance/review tasks, data/security/compatibility/migration risks, recorded journey and user-choice evidence, and approved prototype references (present, self-contained, matching approval). It does not require runtime reproduction of not-yet-built behavior, but inspects existing contracts and returns FINDINGS for missing capability, unresolved mandatory prerequisite or unapproved/unavailable external change even when recorded upstream.
3. Must-fix findings name location, concrete failure and required repair; style and optional simplification comments are never must-fix and never block PASS. Conformance gaps, approved contradictions, behavior risks are must-fix regardless of P0/P1.
4. Author repairs; reviewers get changed inputs/prior findings, reusing context or a fresh non-author session; never re-review unchanged inputs. Two same-class finding rounds return to design, involving the user only for a user-only decision.
5. Present plan only after PASS; edits stale PASS; any reference/states/flows/UX change needs renewed user approval and new spec review and stales PASS; `apply` refuses code edits without a current PASS. Checkbox progress, review records and GIF-delivery bookkeeping do not stale spec PASS; consistent supplementary comparison evidence leaving inputs unchanged does not; contradictory added/changed comparison evidence reopens.
6. Record in `reviews/spec-review.md`: reviewer/session, commit, verdict, must-fix findings, closure; fields `Reviewer`, `Session`, one-SHA `Reviewed Commit`, `Verdict`; precondition, not checkbox.
7. Complete plan: proposal, design, delta specs and tasks. No handoff or implementation without current independent spec-review PASS; Apply and `openspec-apply-change` MUST refuse without it.
8. Reviewer-neutral routing: use the configured route and fallback order. If the route is unavailable/fails before verdict, use the next callable candidate and record preferred, actual reviewer and reason; any valid verdict (incl. FINDINGS) keeps that reviewer; else report review-incomplete, never self-review or PASS.
9. Unavailable/cancelled: keep handoff/Apply closed. Explicit draft discussion carries the leading «Ревью не завершено» notice, never approval/handoff; draft/cancelled persist until explicit retry starts a fresh review.

### Tasks and lanes

- `## N.` lanes own paths (heading paths for independent, else one hot-file/generated/serial-gate constraint). Shared/generated files, full gates and contracts stay serial. Parallel lanes: separate worktrees, disjoint paths, state and environment; commit shared contracts first. Workers get only task, owned paths, interface, constraints, verification command; no author conversation.
- Each lane ends with tracked `N.x Lane review`, checked only after independent PASS covers all (one-task lanes reuse it), verifying tasks, revert-failing tests, contracts, error paths and boundaries. Reviewer gets lane tasks, diff, results and specs/design, never the checkbox.
- New code invalidates lane PASS; PASS precedes merge.
- Each checkbox: one verifiable deliverable. Behavior changes name failing test first, expected RED, minimal implementation, verification command with expected result, bounded simplification after GREEN before lane review; bugs name original-trigger regression. The pass removes removable paths/state/duplicate rules within the task and direct dependencies, keeps behavior/contracts/tests, may report "no safe simplification", and adds no separate artifact, checkbox or review. Refactors green before/after; docs/config/generated: lint/build/schema. No test/commit checkboxes; skip TDD ritual for non-behavioral work.

### Review records

- Review records under `openspec/changes/<name>/reviews/` (`spec-review.md`, `lane-<N>.md`, `integration-review.md`) commit with reviewer/session, commit, verdict, findings, closure; missing/non-PASS/stale records stop the next gate.
- GIF-delivery bookkeeping changes do not stale a record. Reviewed code/requirements/design/tasks/tests or comparison evidence changes, or newly added contradictory evidence, invalidate PASS and reopen the review. Use Git diffs against reviewed commit, not external services/JSON/portable approvals. A changed pinned/installed platform base, allowed scope or approved prototype/UX invalidates feasibility review.

### PR delivery

After Propose spec-review PASS, open plan-only PR (planning artifacts, references, review records; no code) linking the change and `reviews/spec-review.md`. The human owner merges it before Apply; Apply starts from refreshed target in a new branch. Agents MUST NOT merge either PR or enable auto-merge; report PR links. Plan edits stale PASS; need fresh review and merged updated/new plan PR.

Final serial group: seam pass, conformance, full gate, integration review, conditional GIF and implementation PR. Both PRs fetch the target branch, merge or rebase it into the working branch, resolve conflicts, rerun required checks if code/base changed, push, and confirm the PR is mergeable with no merge conflicts; every change's `tasks.md` final serial group MUST include this branch-update and mergeability task.

Before conformance, run a bounded seam pass over the merged diff: remove duplicate mechanisms, state/rules and unnecessary adapters; if code changes, refresh affected lane reviews and checks; no artifact or gate. Neither pass starts repo-wide or architectural restructuring.

1. **Conformance.** Map every delta requirement/scenario, proposal goal, design decision, and every approved prototype state and flow to implementation, code/test and final rendered/interaction evidence; fix gaps. Capture approved-state evidence under `reviews/ui/` with commit, viewport/theme, scenario; missing evidence or unavailable visual inspection blocks visual PASS, not source-inferred.
2. **Full gate.** Run build, generated-file check, affected tests, repo validation, typecheck, lint and release validators on pinned tree; fix failures and rerun.
3. **Integration review.** An independent reviewer checks the combined tree after lane reviews, merges and full-gate PASS for `met`/`gap` evidence per requirement/scenario; any gap, missing row or proposal/design contradiction blocks PASS. It compares final visual/interaction evidence with the approved reference; missing evidence or unexplained differences block PASS unless the user approved the deviation in `design.md` and current spec review covers it. It audits final rendered UI and whole user journey for Don't Make Me Think and product consistency; concrete visible defects and in-scope simplifications required to fix a defect or requirement violation block PASS and need repair/re-review after code changes. Code, merge, conflict, base or comparison-evidence changes invalidate PASS. Record matrix and verdict in `reviews/integration-review.md`; no implementation PR before PASS.
4. **GIF.** Visible behavior: the GIF pass is a final first-time-user audit: inspect live path and saved GIF for alignment, spacing, typography, control states, copy, feedback, steps, waits, handoffs and recovery; fix findings, rerun checks, repeat integration review after code changes, re-record the final GIF before PR. Never hide rough steps or attach a stale GIF; apply the same rule to PR updates. Attach a sanitized final-tree GIF of the approved scenario; for none, state why GIF is not applicable. A local path is not an attachment: leave PR task open until authorized upload.
5. **Implementation PR.** After Apply, Verify, integration PASS and GIF, open a separate implementation PR (implementation, tests, generated outputs, task progress, review records; no unmerged plan). Include change link, review records, gate results, GIF, deferred findings; keep worktree; merging is the human owner's task. Spec sync and archive stay human-owned; archive after merge.
