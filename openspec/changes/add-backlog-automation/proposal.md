# Proposal

## Why

Issues are the owner's source of truth for work, but the nightly backlog work is manual. Issue triage runs
only in an interactive session, the retrospective runs weekly, and exploratory testing and refactoring file
no issues at all. Nothing turns an issue the owner marked `approved for work` into an OpenSpec change. The
existing `add-autobatch` change designs the downstream implementation of merged changes but is unimplemented;
running it as a separate schedule would leave two configurations, two boards, and two monitors. The owner
wants one configurable loop: approved issues become reviewable change pull requests, merged changes are
implemented in batches, and one registry, checkout, board, and monitor own both stages. A GitHub App authors
the automation writes and the owner approves with the standard GitHub review, so the approval is a
distinct-account action rather than a comment under the owner's shared account.

## What Changes

- Add the `backlog-automation` capability, delivered by a new `@dsh-studio/plugin-backlog` bundle shipped
  disabled: a machine-local job registry, Host state and board, an issue publisher, one skill per job, a
  bootstrap that creates the Harness tasks, and one monitor.
- Add the GitHub App identity: the app authors the issues, pull requests, comments, labels, and branches; the
  app's private key stays in a profile secret and a short-lived installation token is minted for each run; the
  automation never uses the owner's credentials and cannot approve its own pull request.
- Use the owner's standard GitHub APPROVED review as the approval, bound to the head SHA the monitor presented;
  a new head invalidates the approval, the app's own and foreign reviews are ignored, and the `/approve` comment
  is removed. The implementation needs the owner's H1 approval to archive and a separate H2 approval of the
  archive commit to merge.
- Run the proposal, implementation, and monitor sessions in one dedicated clean automation checkout with one
  checkout lock over HEAD and index work; the bootstrap creates the checkout on the first install from the main
  checkout; the retro job reads evidence and keeps its progress in the main checkout; the main checkout stays
  untouched.
- Add four nightly discovery jobs, each a fresh session with `target: new`: triage (approved issues to one
  change pull request per change), retrospective (daily issue create or update with the bundled retro
  publisher), exploratory discovery (read-only, bug issues with a priority label), and refactoring discovery
  (read-only, one issue per ranked candidate).
- Add the implementation job: the folded `add-autobatch` behavior. It selects eligible changes from the fetched
  remote target branch's tree whose receipt digest matches the current `PASS`, composes batches, runs lanes in
  worktrees, starts the task reviews explicitly, opens one app-authored implementation pull request per change,
  requires the owner's H1 review as the archive permission and the H2 review of the archive commit as the merge
  permission, passes the archive-through-the-gate and archive-time digest checks, merges on green, and opens a
  batched release pull request with new-merge, patch/minor, major-stop, and open-release recompute rules.
- Add the change-proposal pull request protocol: one app-authored PR per change, plan artifacts plus
  `.openspec.yaml`, `Refs #<n>` in the body, one `Fixes #<n>` line per issue in `proposal.md`, and a current
  whole-spec review `PASS`.
- Extend the `workflows` host with the automation approval receipt, the archive-gate digest comparison, and the
  read-only receipt verification: the receipt is signed for the plan digest computed from the approved commit
  tree, the gate refuses a receipt whose digest differs from the current `PASS`, and the selection verifies an
  existing receipt without writing.
- Add one monitor job for both pull-request types and one read-only owner board: proposal approvals sign and
  merge; implementation approvals require the H1 review, the integration review, the archive through the shell
  gate, the H2 archive-commit approval, the check wait, and the merge; remarks, conflicts (resolved by a base
  merge, never a force-push), failed checks, and stalls are handled once per pull request; a remark after the
  archive restores the change; the board lists both pull requests, the state, and the next owner action.
- Exclude the app's own and foreign reviews from approval and remark handling.
- Add deterministic issue publication with hidden markers, fingerprints, caps, a sanitizer, and the active-
  change and archived-unreleased issue exclusions.
- Reuse `plugin-worktrees` unchanged: its existing sweep schedule and safe removal already cover the disk
  cleanup job. The change documents the configuration and changes no code there.
- Modify `session-retro`: configured cadence; publication targets the checkout's repository; the checked
  publisher ships in the bundle and no longer depends on a repository-local `scripts/` file; the progress stays
  in the main checkout's `.dsh/session-retro`; the old weekly task is disabled and a completed or pending
  window resumes; an enabled retro job checks the `session-retro` row.
- Supersede `add-autobatch`: its requirements are folded into the implementation job here. After this change is
  approved, the old change is retired as history only — archived or removed without syncing its deltas — and its
  artifacts stay as history; the new `backlog-automation` main spec is the single source.

## Capabilities

### New Capabilities

- `backlog-automation`: the universal job registry, the GitHub App identity, one dedicated automation checkout
  and lock, scheduled jobs, approved-only change proposals, one proposal pull request per change, the owner
  review and host receipt, one implementation pull request per change, the archive and unarchive path, the
  batched release pull request, one monitor, issue publication, configuration, and install-time safety.

### Modified Capabilities

- `session-retro`: configured scheduling cadence, the checkout-derived publication target, the bundled
  publisher, and the preserved main-checkout progress.
- `workflows`: the host-authenticated automation approval receipt and the archive-gate receipt-digest
  comparison.

## Impact

- New package `packages/plugin-backlog` with Host and skill halves, tests, and a patch fragment; the setup
  dependency and a disabled row in `packages/setup`.
- Host change in `packages/plugin-workflows` for the approval receipt action, the archive-gate digest
  comparison, and their write guard.
- Change in `packages/plugin-session-retro` to ship the checked publisher with the skill; the repository
  `scripts/session-retro.ts` becomes a thin wrapper or is retired, and its tests move with the publisher.
- The GitHub App setup: app installation, a profile secret for the private key, and the per-run installation
  token; no secret in the repository.
- One dedicated automation checkout provisioned by the bootstrap; the main owner checkout is never written.
- No change to `packages/plugin-worktrees`; its schedule and policy are reused.
- The `add-autobatch` change is superseded: its implementation, archive, and release behavior is delivered by
  the implementation job in this change, not by a second automation package.
- Prerequisites: an installed GitHub App with contents, issues, and pull-request write access, the OpenSpec CLI
  with a root, the configured labels, and the `session-retro` row for an enabled retro job.
