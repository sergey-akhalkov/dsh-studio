---
name: backlog-implementation
description: >
  Backlog implementation job: select the merged changes whose receipt matches the current whole-spec
  PASS, compose the uncapped conflict-aware batch, run one tagged worker and one worktree per lane,
  start the task reviews explicitly, open one app-authored implementation pull request per change,
  run the owner H1 approval, the shell archive, merge the verified archive-only H2 under that
  standing approval without a second owner approval, and open or update the batched release pull
  request. Also supports
  direct `openspec-apply`
  entry. Use for the implementation, archive, unarchive, and release boundaries; it writes no review
  verdict and never force-pushes.
---

# Backlog implementation job

This job implements the merged change plans whose owner-approved receipt is still current. It runs in
the dedicated automation checkout. The monitor owns every review and merge decision; this job starts
the work and stops at the owner's review.

## Inputs

- Registry: `.dsh/backlog.json` in the automation checkout. Read it fresh each run.
- Job: the `implementation` entry (legacy `cap` values do not limit the number of changes; the lane
  cap is fixed at four).
- Tools: `backlog_implementation`, `backlog_claim`, `backlog_lock`, `backlog_config`, plus the
  `workflows` tool for review starts.

## Preflight

Run `backlog_config` and confirm the `implementation` job is enabled, the tracker is `github`, and the
repository resolves. Mint the app installation token through the Host tool paths; never print the app
private key or a token. If the workflows review-status or automation-receipt service is unavailable,
stop and name the `dsh-studio-workflows` row as the remedy.

## The tick

1. Acquire the checkout lock with `backlog_lock` for job `implementation` and the run id. Everything
   below that moves HEAD, the index, or the implementation branches happens under that lock; lane
   worktrees never take it. Waiting for an owner or reviewer response never retains the checkout lock:
   release it before waiting on an independent review, and keep each change's task-review and
   integration-review evidence in its own change worktree, never shared between independent changes.
2. `backlog_implementation` with `action: "select"` reads the fetched remote target branch SHA and its
   exact tree. It reports every skipped change with its reason: an incomplete plan, no unchecked
   task, a failed `openspec validate <name> --strict`, a receipt that does not match the current
   whole-spec `PASS`, an open implementation pull request, or a live claim. Select nothing else, and
   start no worker for a skipped change.
3. `action: "plan"` composes the tick's conflict-aware groups with no change-count cap: no two changes
   sharing a package or a capability, and the oldest plan by `.openspec.yaml` created date first. A
   wide change proceeds in successive groups of at most four concurrent lanes; remaining eligible
   work stays queued for the next group or tick. Label-driven issues awaiting an explicit
   `openspec-apply` request are deferred while nightly-only eligible plans proceed.
4. Claim each change of the batch with `backlog_claim` (`action: "create"`, the full 40-character
   target SHA, the run id). A live claim refuses the change; never replace it. Release the claim with
   `action: "release"` only after the implementation pull request is open.
5. For each change: `action: "dispatch"` creates `automation/impl/<name>` at the target SHA the
   selection verified. Pass that `sha` with the change and its lane titles: a target branch that moved
   since the selection, a claim that names another commit, or an existing implementation branch that
   does not descend from the selected commit refuses the dispatch and the change is re-selected. One
   worktree per lane. Start exactly one tagged worker per lane from the returned list: name it
   `lane-<change>-<n>` and put `lane-tag: <change>#<n>` in its description; `<n>` is the tasks.md
   level-2 heading position (not the list index), and the worker works only in its returned worktree.
   From that worker's session in its own worktree, after the work and its checks pass, tick that
   section's tasks, then start the due task review with `workflows` `action: "start"`, `definitionId`
   as returned (`task-review`), and `change` plus `section`. Never enable review autostart and never
   write a verdict. Dispatch records the dispatched lane identities in the shared workflows lane
   handoff; dispatch creates or selects the dedicated implementation worktree for
   `automation/impl/<name>` before handing out lane assignments, and every assembled-branch check and
   publication uses it. The automation root keeps the lock, claims, receipts, presentations, owner
   approvals, and monitor records.
6. `action: "status"` reads the current `task-review` verdict of each started lane from that lane's own
   worktree and maps it to the lane wait. Only a current `PASS` over a fully checked section completes
   a lane; a section whose assigned task is still unchecked reports pending even when an earlier PASS
   covered its older tasks. A `FINDINGS` or `ERROR` stops the run and is reported as the engine's
   verdict; a lane whose review never settled, and a lane whose worktree was never created, stays
   pending. Do not implement around a failed lane.
7. Integrate the lane branches onto `automation/impl/<name>` with ordinary commits, run the
   repository's build and generation for every changed package, and commit the review records under
   `openspec/changes/<name>/reviews/`. A checked task needs its current task-review `PASS`; the review
   covers the checked set, so the tasks are ticked before their review starts.
8. `action: "open"` verifies the committed branch and opens the one app-authored implementation pull
   request: the code, the refreshed generated files, the checked tasks, and the review records; the
   change stays under `openspec/changes/<name>/` and the shared version does not move. The body uses
   `Refs #<n>` only and never a GitHub issue-closing keyword (`Fixes`, `Closes`, `Resolves`). The
   assembled handoff carries each lane's delivered head; the change worktree runs the host-owned
   readiness/review checks, never the automation root's missing local evidence. The monitor presents
   the head; the owner approves it with the standard GitHub review.

## Archive path

The owner's `APPROVED` review on the implementation head H1 authorizes archiving H1 and merging
its verified archive-only successor H2 while the H1 approval remains valid. The monitor retains
the H1 presentation and accepted review identity throughout the archive cycle and merges H2 after
its checks are green without requesting a second owner approval of H2.

1. The monitor presents the implementation head. Once the owner approves it, the monitor checks
   shared readiness (tasks, committed approvals, settled task reviews, current whole-spec PASS,
   merged lanes, clean index, no unresolved conflict), then starts the integration review on the
   final branch only when eligible and waits for its current `PASS`. A live task review, missing
   approval, stale spec PASS, unmerged lane, or conflict keeps it waiting with a remedy. Then `action:
   "archive-prepare"` checks the live `APPROVED` owner review on H1 against the presented head, the
   local branch head, the live GitHub pull-request head, and the receipt digest against the current
   whole-spec `PASS` in the dedicated change worktree (where the H1 adoption receipt is issued and
   verified, never in the automation root), then checks out the implementation branch.
2. Run `openspec archive <name> --yes` in the dedicated change worktree, not the automation root. The
   workflows pre-execute gate is the authority: a missing current integration `PASS`, an open required
   step, or a receipt for another plan refuses the command and nothing moves. Never work around a
   refusal.
3. `action: "archive-commit"` reads the same H1 binding again immediately before the commit — including
   the live `APPROVED` owner review on H1 — verifies the change moved under
   `openspec/changes/archive/`, commits the archive and the synced specs as one commit, and pushes it
   as H2. A moved branch, a dismissed review, or a replaced receipt refuses the commit and pushes
   nothing. The monitor waits for green checks on the verified archive-only H2, re-reads the H1
   approval, adoption receipt, owner discussion, and exact H1-to-H2 relationship, and merges only
   after `workflowsMergeGate.authorize` for the live pair. It never presents or asks for approval of
   H2. Only after the merge does it add and confirm `openspec-apply-done` on every covered issue and
   remove the consumed apply labels.

A remark after the archive commit cancels the pending merge; a base merge or implementation edit
after H1 also invalidates the archive authorization. The monitor's `unarchive` step restores the
change under `openspec/changes/<name>/`, reverses the archive commit's main-spec synchronization,
the affected reviews re-run, the conflict obligation and intervening base changes are preserved,
and a new owner approval and new archive of the resulting head are required. A verified clean chain
of the standard archive, exact automatic base merge, and verified unarchive preserves the existing
integration `PASS` with zero additional integration rounds; any implementation or plan edit, or
resolved conflict, still requires a fresh covering integration `PASS`. Never amend or force-push;
every update is an ordinary commit, and the monitor
obtains `workflowsMergeGate.authorize` for the live source/base pair immediately before merging
the implementation pull request.

## Release

After an implementation pull request merges, `action: "release"` reports the batched release plan
through the shared daily release planner (`planReleaseWindow`): the same published release tag,
pinned `origin/main` window, classification, completed-issue attribution, and version decision the
daily release job uses. The window includes direct commits, ordinary merged pull requests,
automation implementations, archived proposals, documentation, and internal tests. Patch covers
   compatible fixes, maintenance, documentation, and internal tests; a minor covers either a
   substantive new capability/ADDED requirement or an explicit compatible `feat:`/`feature:`
   declaration; a removed capability or requirement (including in an archived delta spec), an explicit
breaking declaration, or an unresolved compatibility concern stops the run and asks the owner for
the major version. An empty window returns `none`; an open implementation pull request is excluded
and does not block the release.

Open one release pull request only when the plan asks to open one. While the daily `release` job is
enabled in the registry, `action: "open-release"` is rejected before any branch, commit, lock write,
or pull request: daily releases run only through `backlog_release` prepare and publish. When daily
releases are disabled, the owner-controlled release pull request path remains usable; if an
app-owned release pull request is already open, recompute the merged set and update that same branch
and pull request in place.

Prepare the release on its branch with the repository's `pnpm release:prepare --version X.Y.Z`, then
`pnpm build` and `pnpm gen`, commit, and run `action: "open-release"` with the version. The app authors
the release pull request and the owner merges it; the app never merges a release pull request.

## Direct application

An authenticated owner `openspec-apply` label event for an issue without an adopted proposal starts
direct entry through `action: "direct-apply"`: record the authorization against the event, covered
issues, change, and fetched target revision, reconcile any existing work first, and prepare the
complete dated plan and implementation together on one implementation branch. No prior receipt or
proposal pull request is required, no artificial earlier stage is recorded, and the request grants
no archive or merge authority; the owner still approves the implementation head H1.
