# Proposal

## Why

The owner wants to drive OpenSpec work from GitHub issues, choosing when to explore, propose, and implement
each change. The existing nightly jobs cover backlog discovery, approved issues, and merged plans, but they
do not preserve one conversation per issue across those stages or let the owner request a stage directly.
The owner also wants to review the implementation once, with the automation responsible for archiving the
approved change before merging it.

The label-driven flow and the nightly jobs need one registry, checkout, board, and monitor so they can share
work without duplicating changes or pull requests. The outstanding approval, review freshness, release, and
app identity defects must be resolved before the automation can be enabled safely.

Fixes #55

## What Changes

- Deliver the `backlog-automation` capability through `@dsh-studio/plugin-backlog`, shipped disabled, with
  a machine-local job registry, Host state, a read-only owner board, an issue publisher, job skills, an
  explicit Harness task bootstrap, and one monitor.
- Run the label-driven flow alongside the existing nightly proposal, exploratory discovery, refactoring
  discovery, retrospective, and implementation jobs. Retain the `approved for work` selection for nightly
  proposals. An explicit stage request takes precedence for its issue, and the nightly jobs respect the
  owner's decision to defer implementation.
- Poll GitHub at a configurable interval without webhooks or external services. On each relevant run,
  reconcile issue labels, linked changes and pull requests, comments, reviews, checks, and merge state
  before acting. Resume interrupted work without repeating publications or starting duplicate work.
- Maintain exactly one persistent DSH session per participating issue. Run independent issues in parallel
  and deliver every stage, follow-up, and review discussion to the original issue session. A dedicated
  `new_once` task per issue is supported. The issue description may carry its `sessionId` as public
  routing metadata. Preserve the owner's issue text and keep session content private.
- Allow the owner to enter at any requested stage. Related issues may share one change and its pull
  requests while retaining separate issue sessions and status updates. Remove per-run limits on the
  number of changes, preserving safe lane concurrency, conflict exclusions, and discovery publication caps.
- On `openspec-explore`, run `openspec-explore` with the GitHub issue URL, publish the preliminary analysis
  as an issue comment mentioning the repository owner, and replace the request label with
  `openspec-explore-done` after confirming publication.
- On `openspec-propose`, run `openspec-propose` with the issue URL, reading the issue and all its comments,
  including any exploration report. Open one review-ready, plan-only pull request per change with the
  `openspec-change-proposal` label. Link every covered issue in the pull request body, verify the links,
  and replace each proposal request label with `openspec-propose-done`.
- Preserve the proposal protocol: include the OpenSpec plan artifacts and `.openspec.yaml`, one standalone
  `Fixes #<n>` line per resolved issue in `proposal.md`, and `Refs #<n>` links in the pull request body.
  Require strict validation and a current whole-spec review `PASS` before publication.
- On both proposal and implementation pull requests, address any open questions to the repository owner in
  the description or relevant inline comments. Monitor the owner's conversation comments, inline review
  threads, and submitted reviews, respond to each remark in context, and update the pull request in the
  original issue session until the owner approves.
- Use the owner's standard GitHub APPROVED review bound to the presented head. Ignore approvals from the
  app and other accounts. After proposal approval, verify the current plan and checks, obtain the signed
  adoption receipt, merge the proposal automatically, and add `openspec-apply-ready` to each linked issue.
  Wait for the owner's explicit `openspec-apply` label before implementing a label-driven proposal.
- On `openspec-apply`, run `openspec-apply` for the selected change. Support exceptional direct entry
  without an earlier exploration or proposal pull request: prepare the OpenSpec change and its
  implementation together, retain the required OpenSpec reviews, and present both in the implementation
  pull request for owner approval.
- Retain the nightly implementation job for eligible merged changes selected from the fetched target
  branch with a verified receipt matching the current plan. Share change claims, conflict-aware batches,
  lane worktrees, and explicit `workflows` reviews across both entry paths. Open one linked implementation
  pull request per change with the `openspec-change-applying` label, the implementation and review
  evidence, and no archive or version bump.
- Require one owner approval of the implementation head. Only after that approval, complete the integration
  review and archive checks, then add a separate archive commit to the same pull request. Merge
  automatically when the archive commit passes the required checks, without a second owner approval for
  that commit. After confirming the merge, replace the apply request and readiness labels with
  the configured completion label (`openspec-apply-done` by default) on every covered issue. Issue closure
  remains part of release closeout.
- Bind the single approval to the reviewed implementation and its subsequent archive-only commit.
  Recheck that approval before publishing the archive and before merging. A revoked approval or a changed
  implementation blocks further action. Restore the active change on a late remark and obtain fresh
  approval for revised work.
- Keep `workflows` responsible for every review verdict, authenticated plan receipt, read-only receipt
  verification, and archive-gate digest comparison. Support adoption of a directly proposed and implemented
  plan from the approved implementation head. Reject stale section reviews whose `PASS` covers earlier
  work.
- Use the GitHub App for every automation write, with its private key in a profile secret and short-lived
  installation credentials. Recognize the installed app's own pull requests reliably and exclude foreign
  pull requests from automation. The owner's account remains the reviewer.
- Retain the dedicated clean automation checkout and its lock for shared branch and index operations.
  Resolve conflicts by merging the base without force-pushing, handle failed checks and stalls once per
  incident, and show each issue's stage, linked pull requests, and next owner action on the board.
- Retain the owner-merged batched release pull request, created only for new implementation merges and
  recomputed as further changes merge. Preserve patch and minor classification and stop for owner review
  on a major change, including a removed requirement.
- Retain deterministic issue publication with deduplication, confirmed writes, public-content sanitization,
  and exclusions for active and archived-unreleased changes. Exploratory and refactoring discovery remain
  read-only in the working tree and publish their findings through the issue publisher.
- Modify `session-retro` to use the configured cadence, the checkout's repository, and the bundled checked
  publisher. Preserve the main checkout's existing progress and resume completed or pending windows when
  migrating from the disabled weekly task. Exclude open issues awaiting backlog release closeout from
  automatic quiet close, recognizing pending release from the configured completion label or a confirmed
  implementation merge whose label update was interrupted, and ending the exclusion once release closeout
  completes so a released issue reopened by a recurrence returns to quiet-window accounting.
- Reuse the existing `plugin-worktrees` cleanup schedule and safe removal policy unchanged. Keep
  `add-autobatch` retired as history without syncing its deltas. Its implementation, archive, and release
  responsibilities belong to this capability.

## Capabilities

### New Capabilities

- `backlog-automation`: the shared job registry, GitHub App identity, automation checkout and lock,
  scheduled discovery and implementation, label-driven OpenSpec stages, persistent issue sessions,
  proposal and implementation pull requests, owner review and discussion, approval-bound archive and
  merge, batched release, polling monitor, owner board, issue publication, and install-time safety.

### Modified Capabilities

- `session-retro`: configured scheduling cadence, checkout-derived publication target, bundled publisher,
  preserved main-checkout progress, and quiet-close exclusion for issues awaiting backlog release closeout.
- `workflows`: host-authenticated automation approval receipts for proposal and direct implementation
  entry, read-only receipt verification, current section review evidence, and archive-gate receipt-digest
  comparison.

## Impact

- `packages/plugin-backlog` and `packages/setup` deliver the disabled bundle, Host services, job skills,
  configuration, scheduling, and tests. Existing nightly jobs and the label-driven flow share the same
  installation and operational state.
- `packages/plugin-workflows` owns the approval evidence, review freshness, and archive safeguards.
  Backlog automation starts reviews and consumes their verdicts.
- `packages/plugin-session-retro` ships the checked publisher with the skill and preserves existing
  publisher progress. The retrospective no longer depends on a repository-local script.
- GitHub requires an installed App with the necessary repository permissions and the configured labels.
  The nine OpenSpec workflow labels already exist in this repository. An issue's optional `sessionId` is
  publicly visible and grants no authority to approve work or redirect an unrelated session.
- The bootstrap provisions the dedicated automation checkout and schedules. The owner's main working
  tree and index remain untouched. No additional service or worktree cleanup package is required.
- Update the operator documentation and acceptance coverage for both entry paths, session continuity,
  review conversations, label transitions, single-approval archiving, and the regressions in #55.
- Installation creates no schedules. Keep `dsh-studio-backlog` disabled until #55 is closed.
