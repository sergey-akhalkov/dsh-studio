---
name: backlog-monitor
description: >
  Backlog monitor job: process every open automation pull request. Use for the presentation head, the
  owner APPROVED review filter, the host-signing receipt, the proposal merge, the implementation
  H1/H2 approvals, the archive and unarchive path, the remark update, the conflict base merge, the
  check wait, and the one escalation per stall or repeated failure.
---

# Backlog monitor job

One monitor handles both automation pull-request types. It merges only after the owner's standard
GitHub review and green checks, never force-pushes, and never writes a review verdict.

## Inputs

- Registry: `.dsh/backlog.json`. The `monitor` job is the one entry of kind `monitor`.
- Tools: `backlog_monitor`, `backlog_lock`, `backlog_claim`, `backlog_board`.
- The GitHub reads and writes use the app installation token. The app never approves its own pull
  request; the owner's user account is the only approver.

Start with `backlog_config` and `backlog_monitor` `action: "scan"`. The scan reads every open
automation pull request, the reviews, comments, and checks, and reports one planned action per pull
request with the ignored-review lines. Then run each planned action once.

## Review filter

- Only an `APPROVED` review by the repository owner's account, on the presented head, submitted after
  the presentation comment counts. The app's own reviews and comments and a foreign account's review
  are ignored and reported.
- A `CHANGES_REQUESTED` review and an owner comment are remarks: they never merge, they update the
  branch or unarchive it.
- A review before the presentation and a review of an older head authorize nothing. A new head needs a
  new presentation, a new review, and a new approval.
- A review is processed once. The monitor record holds the processed review ids.
- Before `approve`, hold the checkout lock with `backlog_lock` and check out the presented head branch
  so the Host reads the current whole-spec `PASS` and strict validation from the approved plan.

## Proposal path

1. `action: "present"` posts the presentation comment and records the head and comment id.
2. When the owner approves the presented head, `action: "approve"` re-reads the review and checks,
   requires `openspec validate <name> --strict`, the current whole-spec `PASS`, and green checks, and
   lets the workflows Host sign the standard adoption receipt for the approved commit tree's plan
   digest. No prior receipt is required. The app's own and foreign reviews write nothing.
3. `action: "merge"` merges only when the approval names the presented head and every check is green.
   A red check, a later head, or an approval before the presentation merges nothing.

## Implementation path

1. H1: the owner's `APPROVED` review on the presented implementation head is the permission to arrange
   the archive. It never authorizes the H2 merge. When the receipt does not match the current
   whole-spec `PASS`, the monitor re-presents the plan B head; the owner approves it, `approve` signs
   the B receipt, and the archive resumes.
2. The job's `archive-prepare` checks H1 and the archive-time receipt digest. The agent session then
   runs the standard shell `openspec archive <name> --yes`; the workflows gate enforces the current
   integration `PASS`, all required steps, and the digest comparison. A green integration `PASS` with
   an open required step still refuses, and the branch and change directory stay unchanged. Report
   the refusal; never work around it.
3. `commit-archive` pushes the archive commit as H2 — one commit on the same branch. The merge waits
   for the owner's `APPROVED` review on H2 and every check on H2 to pass. `action: "merge"` refuses an
   implementation head that is not the recorded archive commit.
4. A remark after the archive commit but before the merge: `action: "unarchive"` restores the change
   under `openspec/changes/<name>/`, pushes a new head, and requires a new approval; the old approval
   applies to nothing.

## Remarks, conflicts, and escalation

- A remark updates the branch under the checkout lock: checkout the pull-request branch and merge the
  base into it with a merge commit, then push an ordinary update. Re-run the affected validation and
  reviews; the new head is presented for a new approval. Never amend or force-push.
- A conflicting branch takes the same base merge. If the merge conflicts, abort it, leave the branch
  unchanged, and escalate instead of forcing anything.
- Escalate a stall (no owner activity inside the configured window) or a repeated check failure once
  per pull request. A second scan reports the same condition without a second escalation.

## Boundaries

- The monitor does not implement code, does not edit a plan, and does not write a review verdict.
- The release pull request is planned and authored by the implementation job; this monitor does not
  merge it. The owner merges every release.
- Unknown automation branch prefixes are reported and never merged.
