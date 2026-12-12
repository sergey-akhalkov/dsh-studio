# Design

## Context

See `proposal.md` for motivation. The current state that shapes the approach:

- `openspec/changes/add-autobatch/` designs the downstream implementation of merged changes. It is not
  implemented; this design folds its requirements into the implementation job of the new registry.
- `plugin-worktrees` already runs a safe daily sweep: a local-clock schedule (`sweepAt`, default 04:00), a
  startup catch-up, `staleDays`, `minIdleMinutes`, `autoRemove: managed`, a report, and no force removal.
- `plugin-session-retro` already runs in a fresh session, builds a bounded evidence digest, and publishes at
  most three issues with `retro`, `retro:repeat`, and `retro:hot`; its publisher is a repository script, its
  progress lives in the main checkout's `.dsh/session-retro`, and its skill hardcodes
  `sergey-akhalkov/dsh-studio`.
- `plugin-issue-triage` is explicitly interactive, writes drafts only, and never creates a change.
- `plugin-exploratory-testing` and `plugin-refactoring` are opt-in methods with user gates; they file no issues
  and end in a change.
- The intake gate refuses `openspec new change` until an authenticated intake run completes, and the archive
  gate requires a host-signed adoption receipt plus a current whole-spec `PASS`. The installed gate selects a
  receipt by change name and checks the current `PASS` separately, so a receipt for one plan can coexist with a
  `PASS` for another plan of the same name; the gate itself must compare the plan digests.
- The owner and the automation must have distinct GitHub identities. A GitHub App authors the automation
  writes while the owner's account submits the standard review; the app cannot approve its own pull request.
- A Harness schedule task supports one rrule, `target: new`, and captures the creating session's checkout and
  preset; the setup precedents create no tasks at install.
- The previous plan revisions received `FINDINGS` from the spec review. This revision adds the GitHub App
  identity and the owner review approval, the archive-gate digest comparison, the implementation presented
  head, the shared checkout lock for the implementation, the active-change `Fixes` exclusion, the retro
  migration and publisher progress, the Create Reference claim, and the corrected acceptance.

## Goals / Non-Goals

**Goals:** one configurable job registry; a GitHub App identity for every automation write; the owner's
standard GitHub review as the approval; one dedicated automation checkout with a shared checkout lock; one
proposal pull request per change; a host-signed receipt whose digest the archive gate checks; one implementation
pull request per change with explicit reviews, an archive commit, and a green merge; a batched release pull
request; one monitor and one board for both pull-request types; deterministic issue publication; read-only
discovery jobs; a portable retro publisher and a defined retro migration; reuse of the existing worktree
behavior.

**Non-Goals:** a second automation package or a second board/monitor; the owner's credentials for automation
writes; a native approval on the app's own pull request; a OneDev adapter in this change; changing the
interactive methods' user gates; changing `plugin-worktrees` code; a release workflow change; any review
verdict written by the automation; more than one scheduling machine per repository.

## Decisions

### D1. One Harness task per job, created from one registry

Each enabled job becomes one Harness task with `target: new` and an rrule derived from `.dsh/backlog.json`; the
monitor is one registry entry of kind `monitor` and gets exactly one task when enabled. A bootstrap command
creates or updates the tasks, and a sync command applies a cadence edit and removes or disables the task of a
disabled job. Alternatives: one dispatcher task (rejected: it wakes at the smallest cadence and serializes the
jobs), a plugin timer (rejected: a timer cannot start an agent turn).

### D2. One plugin owns the whole loop

`@dsh-studio/plugin-backlog` ships the Host state and board, the issue publisher, the job skills, the
bootstrap, and the monitor; its row ships disabled. It owns the proposal and implementation pull-request
protocols. Alternatives: a repository script (rejected: not portable), keeping `add-autobatch` as a second
automation (rejected: two configurations, boards, and monitors; the owner asked for one universal solution).

### D3. One dedicated automation checkout, one lock, and the owner's state

The proposal, implementation, and monitor sessions run in one clean automation checkout separate from the main
working checkout; the bootstrap creates or reuses it and creates the tasks from it. Its `.dsh` holds the
whole-spec `PASS` records, the signed receipts, and the backlog state, so the implementation job reads the same
records the proposal job wrote. The main checkout stays untouched and is never a linked worktree, so the
worktree sweep never removes the automation checkout. The first install has no checkout: the bootstrap creates
it and switches the creating session to it only to create the tasks, then returns. The retro job reads
completed sessions and owner records from the main checkout and keeps the publisher progress in the main
checkout's `.dsh/session-retro`; only the backlog state lives in the automation checkout. One checkout lock
serializes the HEAD and index operations of the proposal, implementation, and monitor sessions; a waiting job
checks the expected branch after it acquires the lock, and the lane worktrees stay independent. Alternatives: a
proposal worktree (rejected: the `PASS` and receipt are workspace-local), the main checkout (rejected:
concurrent sessions and an untouchable working tree), a host re-verification in the target workspace (possible
but more moving parts).

### D4. Jobs are a registry, not hardcoded branches

The configuration defines each job by kind (`proposal`, `discovery`, `implementation`, `monitor`), enabled
flag, cadence, and caps. The scheduler, publisher, monitor, receipt, and board are shared. Adding a job is one
configuration entry and one skill. The worktree cleanup stays outside the registry because `plugin-worktrees`
owns its Host timer and safe-removal policy. Alternatives: one skill with a hardcoded `if` per job (rejected:
each job would touch the shared code), one plugin per job (rejected: the same scheduling, publisher, and
monitor would be copied).

### D5. The approval label is the selection gate

The triage job selects only open issues carrying `approved for work`; it never sets the label, never drafts an
unapproved issue, and refuses an issue owned by an open proposal, an active change's `Fixes #<n>` on the target
branch, or an archived change whose release has not closed it. The existing triage verdict vocabulary still
closes duplicates and fixed issues with evidence. Alternatives: draft the top three valid issues without a
label (rejected: the owner asked for an explicit gate), a separate approval command (rejected: the label is the
owner's existing workflow).

### D6. Change artifacts are written directly on the proposal branch

The job writes `openspec/changes/<name>/` on `automation/change/<name>` in the automation checkout without
calling `openspec new change`, because that call starts the interactive intake run and waits for an owner
answer. The proposal pull request carries the plan; the owner's review and approval are the approval, and the
host receipt makes the change archivable later. The plan passes `openspec validate <name> --strict` and the
whole-spec review `PASS` before the pull request opens; both records stay in the automation checkout. The
`proposal.md` carries one `Fixes #<n>` line per resolved issue, and `.openspec.yaml` carries the plan's created
date so the batch queue can order it. Alternatives: wait for an interactive intake (rejected: not unattended),
drafts only (rejected by the owner: the pull request must carry a change).

### D7. One proposal pull request per change, plan only

The branch is `automation/change/<name>`, the pull request label is `automation`, and the body names each
resolved issue with `Refs #<n>`. The app authors the pull request. The pull request carries the proposal,
design, delta specs, tasks, and `.openspec.yaml`, but no implementation code, no archive, and no version
change. Alternatives: `Fixes` in the pull-request body (rejected: GitHub would close the issue at merge), a
batch pull request (rejected: one change per pull request).

### D8. GitHub App identity for every automation write

A GitHub App (for example `dsh-agent`) is installed on the repository with contents, issues, and pull-request
write access plus metadata and checks read. The app authors the issues, pull requests, comments, labels, and
branches; the owner's user account remains the reviewer and approver. The app's private key stays outside the
repository in a profile secret and the installation token is minted for each run, so no long-lived app token
lives in the checkout. The automation never uses the owner's credentials for its writes and cannot approve its
own pull request. The owner approving the app-authored PR with the standard GitHub review is therefore a
distinct-account action, which removes the shared-account weakness. Alternatives: the shared owner account
(rejected: the spec review's P0), a bot user account (equivalent to the app but with broader credentials), a
host-only confirmation (the owner's fallback if the app is not installed).

### D9. The owner approval is the standard review, bound to the presented head

The monitor records the head SHA it presented, the comment id that presented it, and every review and comment
the app posts. It accepts only an APPROVED review by the repository owner's account whose commit id equals the
presented head and whose submission follows the presentation comment; a review from the app or another account
is ignored, a changes-requested review is a remark, and a new head invalidates the approval. For a proposal the
monitor verifies the current whole-spec `PASS` computed from the approved review's commit tree and green
checks, signs the standard adoption receipt for that `PASS` digest (no prior receipt is required), and merges
with the app's token; the automation exposes a read-only receipt check the implementation job uses. A later
head, a red check, or an approval before the presentation merges nothing. The implementation job consumes the
receipt only while its digest equals the current `PASS`; a local working-copy `PASS` for another plan does not
sign. Alternatives: the `/approve` comment (rejected by the spec review
as not proving a human), a bot account (a broader credential), the host question (the owner's fallback).

### D10. One monitor handles both pull-request types

The monitor processes every open automation pull request: a proposal approval follows D9; an implementation
approval requires the owner's APPROVED review on the implementation head the job presented, then the
integration review, the archive, and the merge. The PR type comes from the branch prefix
(`automation/change/` or `automation/impl/`); an unknown prefix is reported, never merged. A conflict is
resolved by merging the base into the branch with a merge commit and a normal push. A remark after the archive
commit cancels the pending merge, restores the change, re-runs the affected reviews, and requires a new
approval. Alternatives: two monitors (rejected: duplicated watermark, remarks, escalation), the implementation
tick owning approvals (rejected: an approval could wait for the next batch).

### D11. Issue publication is deterministic and Host-owned

The job proposes content; the Host publisher creates or updates app-authored issues with the configured
labels, a hidden stable marker, and a stable fingerprint. It reads open and closed issues with the label before
a create, adds one comment on a match, reopens a closed recurrence, keeps a per-job cap, never edits a body,
never deletes, never sets the approval label, and rejects secrets, machine paths, session quotes, and session
identifiers. Alternatives: the model calls `gh` directly (rejected: no read-back, marker, sanitizer), the retro
publisher reused for every job (its rules are retro-specific).

### D12. Discovery jobs stay read-only

The exploratory job runs the method's read-only scan and a bounded exploration, records evidence and a P0-P3
severity, and files issues labeled `exploratory testing` with a `priority:` label. The refactoring job runs the
read-only audit, ranks candidates, and files issues labeled `refactoring` with evidence, risk, and the proposed
class. Neither writes code or a change; the methods' user gates stay for the fix phase. Alternatives: the full
cycle changes at night (rejected: the user gates and the intake gate need the owner), a scan-only report
(rejected: the owner wants issues).

### D13. Retrospective: bundled publisher, defined migration, existing window

The retro job runs the existing `session-retro` skill on the configured cadence. The window stays the existing
one, from the previous successful cutoff to run time minus 24 hours; the first run covers retained history and
a retry reuses the pending window. The checked publisher ships with the skill in the `plugin-session-retro`
bundle and is invoked from the bundle, not from a repository-local `scripts/` file. The job reads evidence and
owner records from the main checkout and keeps the publisher progress in the main checkout's
`.dsh/session-retro`, so the existing cutoff, positions, and pending window survive. Before the first daily run
the owner disables the old weekly task; a completed window and a pending retry both resume without reopening
the history. The target repository comes from `gh repo view`; an enabled retro job preflights the
`session-retro` row, skill, and Host tool. Alternatives: keep the repository script (rejected: a foreign
checkout fails before preflight), a new retro implementation (rejected: the existing publisher is tested), a
fresh state (rejected: it reopens processed history).

### D14. Worktree cleanup is reused, not rebuilt

The change documents the existing `plugin-worktrees` sweep and adds no timer, task, or removal code. The safe
default stays `autoRemove: managed`; `all` is documented as an owner choice that still uses the plugin's merge,
clean, idle, live-agent, and report checks and never forces a removal. Alternatives: a new cleanup job
(rejected: duplicates a tested safe sweep), a backlog task for it (rejected: the plugin's Host timer already
runs it).

### D15. The implementation job selects from the target branch

The job resolves the fetched remote target branch's SHA and selects from that exact tree a change only when it
contains the plan at the approved digest, the plan is complete, it has unchecked tasks, `openspec validate
<name> --strict` passes, the Host's read-only receipt check accepts the receipt for the current `PASS`, no open
implementation pull request covers it, and no live claim covers it. A receipt whose proposal merge failed is
not selected; a local branch behind the remote does not hide a merged plan. One
batch is capped by changes and lanes; two changes that share a package or a capability never share a batch;
when candidates exceed a capped slot the oldest plan by the `.openspec.yaml` created date wins. Alternatives:
one change per tick (rejected: the owner asked for parallel batches), a shared PR (rejected: one decision would
merge several changes).

### D16. Claims are created through the GitHub Create Reference API

The claim is the full ref `refs/heads/automation/claim/<change>` created with the GitHub Create Reference API,
which fails when the ref exists; a second claim fails even for the same commit. The Host records the run id and
lease before the create, reads the real 201 response back, and releases the claim by deleting the ref after the
lease; the API response carries no creator, so the local claim record is the authority. Alternatives: a normal
`git push` (rejected: re-pushing the same commit succeeds and both runs would claim it), a file lease alone
(rejected: no cross-run exclusivity).

### D17. Lanes run in worktrees with explicit reviews

Each lane gets one tagged worker and one worktree; the job starts each due task review with `workflows start`
and waits for a current `PASS`. It never writes a verdict and never enables global review autostart. The lane
integration lands on `automation/impl/<name>`, and the implementation pull request carries the code, refreshed
generated files, checked tasks, and review records, with no archive and no version change. Alternatives:
implement on `main` (rejected: no review surface), autostart globally (rejected: the shipped default stays
false).

### D18. The owner reviews the implementation head, the archive goes through the gate

The owner's APPROVED review on the implementation head H1 is the permission to archive. After the archive
commit H2, the owner's APPROVED review on H2 is the permission to merge; the H1 approval does not authorize
the H2 merge. A stale receipt on an active change is re-presented on the implementation pull request's new
head: the owner approves plan B, the host signs the B receipt, and the archive resumes. Before the archive the
job starts the integration review on the final branch state and requires its `PASS`, and immediately before
the archive command it compares the receipt digest with the current whole-spec `PASS` digest on the final
branch. The archive runs as the standard `openspec archive` command in the agent session, so the workflows gate
applies. After the H2 approval and green checks it merges. A remark after the archive cancels the pending
merge, restores the change, re-runs the affected reviews, and requires a new approval. Alternatives: a Host-side archive (rejected: it bypasses the gate), a rebase
(rejected: no force-push), merging an unapproved head (rejected: the owner's review binds the head).

### D19. The release has new-merge and version rules

A change pull request never bumps the shared version. The implementation job opens one release pull request
only when at least one implementation pull request merged after the last release and no release pull request is
open; a fixes-and-documentation batch bumps patch, a batch with a new capability bumps minor, and a major
change stops for the owner. The app authors the release pull request and the owner merges it; the app never
merges it. On each new merge the job recomputes the open release pull request's merged set and version from the
target branch, and an open patch release that gains a capability becomes minor. Alternatives: a bump per change
PR (rejected: one release per change and conflicting versions), a quiet interval alone (rejected: it would
reopen a released batch).

### D20. One board, one set of claims, one workspace

State lives in the automation checkout's git-ignored `.dsh/backlog/`: one lease per job, the batch journal, the
presentation comment and head, the owner's approval review id and commit, the app's and monitor's identities,
the claim record, the issue fingerprint, and the checkout lock. The Host exposes a read-only receipt
verification and one owner board that lists each change's proposal and implementation pull requests, its state,
and the next action. The monitor never force-pushes and never merges without the owner's approval review.
Alternatives: the workflows run store (rejected: run files belong to the engine), the coordinator lease table
(rejected: one Host only), an issue comment as the lock (rejected: no compare-and-swap).

### D21. GitHub first, with a tracker boundary

The first version uses the GitHub App installation token for every read and write; the publisher exposes one
tracker boundary so a later OneDev adapter changes no job protocol. A configured tracker without an adapter
stops the run with one remedy. Alternatives: implement OneDev now (a new API, token, test surface), a plugin
dependency (no suitable tracker package is installed).

### D22. `add-autobatch` is superseded, not implemented twice

Its requirements move into the implementation job, and this change's `backlog-automation` spec is the source.
After this change is approved the old change is retired as history only: archive or remove it without syncing
its deltas, so its `/approve` requirement never becomes a second active protocol; its artifacts stay as
history. Alternatives: keep both in flight (rejected: two sources of truth), build a second package
(rejected: the same protocol would be duplicated).

## Risks / Trade-offs

- [The scope covers proposal and implementation, so the change is larger] → the two stages share the registry,
  checkout, board, publisher, receipt, and monitor; the implementation behavior is the already-designed
  `autobatch` protocol.
- [The GitHub App is a new credential and a new failure surface] → the app's private key stays in a profile
  secret, the installation token is minted per run, and the preflight stops with the app setup as the remedy.
- [A long implementation run can outlive an installation token] → the job mints a token at each operation
  boundary that needs the API and names the token expiry as a retryable failure.
- [The app's branch protection or required reviews can block its merge] → the owner's standard review satisfies
  the required review; the docs record the branch-protection settings the app needs.
- [A review can be submitted against an older head] → the approval requires the review's commit id to equal the
  presented head; a new head invalidates it.
- [The archive gate could accept a receipt for another plan] → the gate compares the receipt's signed digest
  with the current `PASS`; the job re-checks immediately before the archive.
- [The proposal and monitor share one checkout and can switch branches under each other] → one checkout lock
  covers the proposal, implementation, and monitor HEAD/index work; the expected branch is checked after
  acquisition; the lane worktrees stay independent.
- [A completed issue could be proposed again between the proposal merge and the implementation] → the triage
  excludes issues named by active changes' `Fixes #<n>`.
- [The retro move can reopen processed history] → the progress stays in the main checkout's
  `.dsh/session-retro`, the old weekly task is disabled, and a completed and a pending window both resume.
- [A normal git push cannot prove a claim] → the claim uses the GitHub Create Reference API, which fails when
  the ref exists.
- [The monitor wakes a model session every 30 minutes] → the cadence is configurable, the monitor is
  lightweight, and disabling it leaves the next tick as the fallback.
- [A nightly discovery run can exhaust its budget] → per-job timeboxes and caps; the job stops and reports.
- [`autoRemove: all` can remove a manual checkout] → the shipped default stays `managed`; `all` is documented
  with the plugin's safety rules, and no force removal is added.
- [Retiring `add-autobatch` loses its plan] → its artifacts stay in place; only the in-flight change is
  retired, and this change's design and spec carry the behavior.
- [One scheduling machine is assumed] → the lease refuses a second scheduler; the limitation is documented.

- [The archive commit changes the head the owner approved] → the H1 approval authorizes the archive and the H2
  approval authorizes the merge.
- [The local working copy can differ from the approved commit tree] → the plan digest is computed from the
  approved tree and the read-only receipt check verifies it.
- [The local branch can lag the remote after a merge] → the selection uses the fetched remote target SHA's tree.
- [The Create Reference response carries no creator] → the full ref and the local claim record are the authority.
- [An open release pull request can gain a capability] → the release content recompute before publication.
- [The owner has no single view] → the read-only board names both pull requests and the next action.
- [Retiring add-autobatch by a syncing archive activates its /approve] → archive without syncing.

## Risk posture

The change touches review gates, persistent review state, credentials, and an external boundary. It writes no
review verdict: the review engine decides, and the automation starts reviews and waits. The automation writes
only through the GitHub App installation token; the app's private key is a profile secret outside the
repository, and the owner's credentials are never used for automation writes. The receipt is Host-owned and
HMAC-signed; the write guard keeps model-originated receipt writes refused, the archive gate compares the
receipt digest with the current `PASS`, and the archive command runs through the standard gate. The public write
scope is app-authored automation pull requests (proposal, implementation, release), their branches and claim
refs, the labelled issues, and the machine-local `.dsh/backlog/` state in the dedicated checkout. The monitor
never force-pushes and never merges without the owner's approval review. The owner stops the automation by
disabling the row and deleting the tasks, and a rollback is a version downgrade.

## Migration Plan

Create and install the GitHub App with contents, issues, and pull-request write access; store its private key
and app id in a profile secret, not in the repository. Install the new bundle with its row disabled; enable the
row and the `session-retro` row, create the configured labels, and run the bootstrap from a normal session in
the main checkout; it creates the automation checkout, switches the session to it only for the task creation,
and returns. Disable the old weekly retro task before the first daily run; the publisher progress stays in the
main checkout's `.dsh/session-retro`, so the saved cutoff, positions, and pending window continue. The
`plugin-workflows` receipt action and the bundled retro publisher ship with the regular package build; a
profile without them keeps the existing adoption and retro paths. Rollback is deleting the tasks, disabling
the rows, uninstalling the app, and downgrading the package version; the worktree behavior is unchanged.
`add-autobatch` is retired after this change is approved; the owner chooses archive or removal.

## Open Questions

- The app name, its installation scope, and the profile secret location are owner setup values.
- The branch-protection settings that let the app merge after the owner's review are repository settings.
- The implementation cadence and the release quiet interval are configuration defaults.
- The OneDev adapter's phase and API surface can be decided after the GitHub version runs.
- The worktree `autoRemove` value and the priority label prefix are configuration defaults.
