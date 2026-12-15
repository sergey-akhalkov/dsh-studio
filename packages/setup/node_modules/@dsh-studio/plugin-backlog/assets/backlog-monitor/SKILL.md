---
name: backlog-monitor
description: >
  Backlog monitor job: process every open automation pull request and owner issue label events. Use
  for the presentation head, the owner APPROVED review filter, the host-signing receipt, the proposal
  merge, the single-approval H1 archive flow, the archive and unarchive path, event-identity remark
  replies, the conflict base merge, the check-attempt wait, and the one escalation per stall or
  repeated failure.
---

# Backlog monitor job

One monitor handles both automation pull-request types. It merges only after the owner's standard
GitHub review and green checks, never force-pushes, and never writes a review verdict.

## Inputs

- Registry: `.dsh/backlog.json`. The `monitor` job is the one entry of kind `monitor`.
- Tools: `backlog_monitor`, `backlog_lock`, `backlog_claim`, `backlog_board`, and the `workflows` tool
  for the explicit integration-review start.
- The GitHub reads and writes use the app installation token. The app never approves its own pull
  request; the owner's user account is the only approver.

Start with `backlog_config` and `backlog_monitor` `action: "scan"`. The scan reads every open
automation pull request and every page of its reviews, comments, and checks, and reports one planned
action per pull request with the ignored-review lines. An incomplete read (a declared total larger
than the pages read, or a failed page) refuses the decision instead of trusting the first page. Then
run each planned action once.

## Review filter

- Only an `APPROVED` review by the repository owner's account, on the presented head, submitted after
  the presentation comment counts. The app's own reviews and comments and a foreign account's review
  are ignored and reported. The app is recognised in both GitHub forms (`<slug>[bot]` and the CLI's
  `app/<slug>`); do not compare the login literally.
- A `CHANGES_REQUESTED` review, a substantive `COMMENTED` review, an owner issue comment, an owner code
  review comment, and a `DISMISSED` review are remarks or revoked approvals: they never merge, they
  update the branch or unarchive it. A bare `COMMENTED` review with an empty body is not a remark; its
  inline code review comments are. A remark already handled before the approval or the archive commit
  never decides a later action again.
- A review before the presentation and a review of an older head authorize nothing. A new head needs a
  new presentation, a new review, and a new approval.
- A review is processed once. The monitor record holds the processed review ids and the processed-remark
  boundary.
- Owner remarks are tracked by GitHub event identity and revision, never by one newest timestamp:
  two comments with equal timestamps are both routed, an edited remark is a new revision, and an app
  reply carrying the matching reply marker must be confirmed before the remark is recorded handled.
- `scan` also enumerates every page of issue label events and accepts `openspec-explore`,
  `openspec-propose`, or `openspec-apply` only from an authenticated owner event, delivering the
  request to the issue's persistent session. An incomplete page stops the affected decision.
- Installation credentials are renewed at operation boundaries; there is no owner-credential fallback.
  Distinct failed CI attempts are counted by head, workflow run identity, and run attempt, not by
  polling frequency or the number of failed jobs.
- The approval record names the review's own commit, which is the presented and current head. Every
  write re-reads the head, the reviews, the remarks, the checks, and the receipt first: `present`,
  `approve`, `merge`, `update`, `unarchive`, and `archive` run only while the current decision names
  that same action. A write refused for a different planned action is not retried until the state
  changes.
- Before `approve`, hold the checkout lock with `backlog_lock` and check out the presented head branch
  so the Host reads the current whole-spec `PASS` and strict validation from the approved plan.

## Proposal path

1. `action: "present"` posts the presentation comment and records the head and comment id.
2. When the owner approves the presented head, `action: "approve"` re-reads the review and checks,
   requires `openspec validate <name> --strict`, the current whole-spec `PASS`, and a complete green
   check set, and lets the workflows Host sign the standard adoption receipt for the approved commit
   tree's plan digest. No prior receipt is required, and an empty check-run set is still waiting. The
   app's own and foreign reviews write nothing.
3. `action: "merge"` merges only while the receipt still verifies on the current head and every
   expected check is green. A red check, a later head, an approval before the presentation, a later
   remark, or a replaced signature merges nothing.

## Implementation path

1. H1: the owner's `APPROVED` review on the presented implementation head is the one approval; it
   authorizes the archive and the verified archive-only H2 merge while it remains valid. When the
   receipt does not match the current
   whole-spec `PASS`, the monitor re-presents the plan B head; the owner approves it, `approve` signs
   the B receipt, and the archive resumes.
2. After H1 is recorded, `action: "review"` returns the explicit `workflows` start for
   `integration-review` on the final branch. Check out `automation/impl/<name>` under the checkout lock,
   run that start, and wait for a current integration `PASS`; the monitor keeps refusing the archive
   until it exists. Then `archive-prepare` checks H1 against the presented head, the live GitHub
   pull-request head, and the live `APPROVED` owner review on H1, plus the local branch head and the
   archive-time receipt digest. The agent session then runs the standard shell
   `openspec archive <name> --yes`; the workflows gate enforces the current integration `PASS`, all
   required steps, and the digest comparison. A green integration `PASS` with an open required step
   still refuses, and the branch and change directory stay unchanged. Report the refusal; never work
   around it.
3. `commit-archive` reads the same H1 binding again immediately before the commit — including a live
   `APPROVED` owner review on H1 — and pushes the archive commit as H2 — one commit on the same branch.
   A branch that moved, a dismissed review, or a replaced receipt refuses the commit and pushes
   nothing. The monitor retains the H1 presentation and approval, waits for every required check on
   the verified archive-only H2 to pass, and merges against the expected H2 without asking for a
   second approval. If the H1 approval is revoked or superseded before merge, the merge is cancelled.
   After a confirmed merge it confirms the target plan and adds/removes the owner stage labels on
   every covered issue. Repository protection that would dismiss H1 is reported, never bypassed.
4. A remark after the archive commit but before the merge: `action: "unarchive"` restores the change
   under `openspec/changes/<name>/`, pushes a new head, and requires a new approval; the old approval
   applies to nothing. A remark the owner approved afterwards still restores first: the order is the
   restore, the re-run reviews, and a new approval cycle.

## Remarks, conflicts, and escalation

- A remark updates the branch under the checkout lock: checkout the pull-request branch, **fetch the
  live base**, and merge it into the branch with a merge commit, then push an ordinary update. Re-run
  the affected validation and reviews; the new head is presented for a new approval. Never amend or
  force-push. When the update answers a remark, apply the change the remark asks for on the branch,
  commit and push it, and re-run the checks and reviews; a returned `fixRequired` names the remark
  content and is never ignored. An update that changes no head pushes nothing and re-runs nothing.
- A conflicting branch takes the same base merge. If the merge conflicts, abort it, leave the branch
  unchanged, and escalate instead of forcing anything. An archived branch that gains a new head records
  it as the head awaiting the owner's approval beside the immutable archive commit, and then needs its
  own approval. A later unarchive reverses only the archive commit's spec sync, never the base merge's
  changes.
- Escalate a stall (no owner activity inside the configured window) or a repeated check failure once
  per pull request. A second scan reports the same condition without a second escalation.

## Boundaries

- The monitor does not implement code, does not edit a plan, and does not write a review verdict.
- The release pull request is planned and authored by the implementation job; this monitor does not
  merge it. The owner merges every release.
- Daily release observation is read-only. When a durable release state exists, `scan` includes its
  reconciled `releases` observation and monitor decision without preparing, building, pushing,
  initiating a release, or merging a release pull request. For each unfinished release (or when the
  plan is blocked or failed), call `backlog_release(action: "status")` to reconcile the remote
  history, tag, Release, workflow run, and issue closure; the Host records at most one escalation per
  unresolved incident using its stable marker.
- A release publication that stays pending (`push_pending`, `ci_pending`, `published`, or
  `closing_issues`) for two hours becomes an incident; an explicit failure, inconsistent remote
  state, or blocked compatibility decision escalates at once. Repeated checks reuse the same
  incident and do not post repetitive comments; an uncertain create checks the stable marker before
  creating again. Disabling the release job stops new initiation but reconciliation of an already
  accepted release continues.
- Only the automation app's own pull requests in the target repository are automated. A pull request
  another account authored, or one whose head repository is a fork, is reported and never comments,
  approves, updates, archives, or merges.
- Unknown automation branch prefixes are reported and never merged.
