# Backlog automation

[`packages/plugin-backlog`](../packages/plugin-backlog) is the opt-in loop that turns the owner's
issues into reviewed OpenSpec change pull requests, and merged changes into implementation pull
requests, with one configuration, one dedicated checkout, one board, and one monitor. It ships in the
setup as the `dsh-studio-backlog` row **disabled**: nothing runs, no skill or tool is listed, and no
task exists until the owner activates it. Activation creates no schedule either; the bootstrap is an
explicit owner action.

The plugin owns the universal job registry, the GitHub App identity, the dedicated automation
checkout and its lock, the issue publisher, the job skills, the proposal and implementation
pull-request protocols, the owner board, and the monitor. It writes no review verdict: the `workflows`
engine decides reviews, and the automation starts and waits.

> **Do not enable this row yet.** The automation flow still carries open defects in its publication
> journal and its owner-approval binding, tracked in
> [issue #55](https://github.com/sergey-akhalkov/dsh-studio/issues/55). Until that issue is closed,
> enabling `dsh-studio-backlog` can act on a pull request the app did not author and can record a
> publication it never confirmed. The row ships disabled for this reason, and the guidance below
> describes the intended behaviour, not a certified one.

> **Still-open neighbour defects keep the row disabled.** The prerequisite hold above remains
> [issue #55](https://github.com/sergey-akhalkov/dsh-studio/issues/55). The dependency-update Host path
> still writes the owner's checkout and loses state across a re-check
> ([issue #62](https://github.com/sergey-akhalkov/dsh-studio/issues/62)) and its report write is not
> compare-and-set ([issue #63](https://github.com/sergey-akhalkov/dsh-studio/issues/63)); the Pages
> deployment race remains [issue #21](https://github.com/sergey-akhalkov/dsh-studio/issues/21). The
> earlier #58/#59/#60 defects are closed and removed from this notice. The row and the daily release
> job stay disabled until the owner resolves the hold and verifies the prerequisite.

## Prerequisites

- A GitHub App installed on the repository, with contents, issues, and pull-request write access plus
  metadata and checks read. The app authors every automation write; the owner's account stays the
  reviewer and approver, so the app can never approve its own pull request.
- The app's private key in a profile secret, never in the repository. The default secret key is
  `dsh-studio-backlog/github-app`, a credentials record of the form
  `{ "kind": "grant", "payload": { "privateKey": "<PEM>" } }`. The app id and installation id go into
  the machine-local registry (below); a short-lived installation token is minted for each operation
  and never stored.
- The `gh` CLI authenticated as the owner (the preflight checks `gh auth status`), the `openspec` CLI
  with a root in the automation checkout, and the configured labels created once.
- The `dsh-studio-workflows` row installed in the same profile: the proposal gate reads the
  whole-spec review status through its read-only service.
- For an enabled `retro` job, the `dsh-studio-session-retro` row enabled and a fresh session: its
  evidence tool and bundled publisher tool must be listed. The preflight stops with that row as the
  remedy.

## The automation checkout

The proposal, implementation, and monitor sessions run in one dedicated clean clone beside the main
checkout (default `<main checkout>-automation`, configurable with `checkout`). It is a plain clone,
never a linked worktree, so the worktree sweep never removes it. The bootstrap creates it from the
main checkout's `origin`, and copies the machine-local registry into it; the main checkout's working
tree and index are never written.

The automation checkout's `.dsh` holds the whole-spec review records, the signed receipts, and the
backlog state. The retro job is the exception: it reads the owner's sessions and keeps the publisher
progress in the **main** checkout's `.dsh/session-retro`, so the saved cutoff, positions, and pending
window survive the move to the scheduled job.

One checkout lock (`backlog_lock`) serializes the HEAD and index work of the proposal, implementation,
and monitor sessions. A waiting job checks the expected branch after it acquires the lock. Lane
worktrees are independent and never take it.

## The registry

The owner edits `<main checkout>/.dsh/backlog.json`; it is git-ignored and never committed. The
bootstrap and sync copy it into the automation checkout, where every job reads the same values.
Configuration is read at each invocation; a running job keeps the values it started with.

```json
{
  "tracker": "github",
  "repository": "owner/name",
  "checkout": "../name-automation",
  "app": {
    "appId": "123",
    "installationId": "456",
    "privateKeySecret": "dsh-studio-backlog/github-app"
  },
  "labels": {
    "approval": "approved for work",
    "automation": "automation",
    "exploratory": "exploratory testing",
    "refactoring": "refactoring",
    "priorityPrefix": "priority:"
  },
  "jobs": [
    { "id": "proposal", "enabled": true, "rrule": "DTSTART:20260101T033000Z\nRRULE:FREQ=DAILY" }
  ]
}
```

`jobs` merges by `id` over the shipped defaults; a field present in the file wins, a new `id` is
appended, and an omitted job keeps its default. Exactly one monitor entry is required. Every job has a
`kind` (`proposal`, `discovery`, `implementation`, `dependency-update`, `monitor`, `release`), a
`skill`, an `enabled` flag, an rrule (one `DTSTART` line and one `RRULE` line from the supported
subset), and a `cap`.

| Job                 | Kind              | Default cadence           | Default cap | Default skill               |
| ------------------- | ----------------- | ------------------------- | ----------- | --------------------------- |
| `proposal`          | proposal          | daily 03:30 UTC           | 1           | `backlog-proposal`          |
| `exploratory`       | discovery         | daily 02:00 UTC           | 3           | `backlog-exploratory`       |
| `refactoring`       | discovery         | daily 02:30 UTC           | 3           | `backlog-refactoring`       |
| `retro`             | discovery         | daily 01:00 UTC, disabled | 3           | `backlog-retro`             |
| `implementation`    | implementation    | daily 05:00 UTC           | 2           | `backlog-implementation`    |
| `dependency-update` | dependency-update | daily 00:00 UTC, disabled | 1           | `backlog-dependency-update` |
| `release`           | release           | daily 06:15 UTC, disabled | 1           | `backlog-release`           |
| `monitor`           | monitor           | every 30 minutes          | 1           | `backlog-monitor`           |

`repository` defaults to `gh repo view --json nameWithOwner` in the checkout; `checkout` defaults to a
sibling `<main>-automation`. `labels.approval` is the owner's selection gate: the automation never
sets it. An enabled `retro` job also requires the session-retro row.

## Bootstrap and sync

Both run through `backlog_admin` from a normal session in the main checkout:

- `action: "checkout"` provisions or reuses the dedicated checkout and copies the registry.
- `action: "preflight"` is read-only: it verifies `gh auth status`, the app installation and token,
  the OpenSpec root, the configured labels, and the retro row for an enabled retro job, and stops
  with one remedy line.
- `action: "bootstrap"` provisions the checkout, preflights it, records the app and owner identities,
  and creates one Harness task per enabled job plus exactly one monitor task. A task is a new-session
  task in the automation checkout titled `Backlog: <job id>` and carries the private registry marker.
- `action: "sync"` applies a cadence, cap, or enablement edit: it updates a task in place and deletes
  the task of a disabled or removed job. It never creates a second task.

The setup creates no task at install, and the main checkout's working tree stays unchanged.

## The jobs

All four discovery/proposal jobs are nightly fresh sessions (`target: new`) in the automation
checkout; each ends at an owner gate.

- **Proposal** (`backlog-proposal`): selects only open issues carrying the approval label, excluding
  issues owned by a live proposal pull request, an active change's `Fixes #<n>` on the target branch,
  or an archived change whose release has not closed it, and reports every skip. It creates
  `automation/change/<name>` with `.openspec.yaml` carrying the plan's `created` date, writes the plan
  with one standalone `Fixes #<n>` line per resolved issue, runs `openspec validate <name> --strict`,
  starts the whole-spec review through `workflows` and waits for its current `PASS`, and opens one
  app-authored pull request per change with the `automation` label and a `Refs #<n>` body. The body
  never carries `Fixes`, the pull request carries no code, archive, or version change, and a failing
  review opens nothing.
- **Exploratory** (`backlog-exploratory`): one bounded, read-only exploration; files at most the cap
  of app-authored issues labeled `exploratory testing` with a `priority:` label through
  `backlog_publish`, and reports the rest privately. It writes no working-tree file and opens no
  change.
- **Refactoring** (`backlog-refactoring`): one bounded, read-only audit; ranks candidate paths with
  evidence, risk, and the proposed class, and files at most the cap of app-authored `refactoring`
  issues. It makes no production edit and opens no change.
- **Retro** (`backlog-retro`): runs the existing `session-retro` method on the configured cadence from
  the owner main checkout (see below).

The implementation and monitor jobs are the second half of the loop: the implementation job selects
merged changes whose signed receipt digest matches the current whole-spec `PASS` (and supports direct
`openspec-apply` entry without an earlier proposal or receipt), composes uncapped conflict-aware
batches with bounded lane concurrency in lane worktrees, starts each due review explicitly, opens one
app-authored implementation pull request per change on `automation/impl/<name>` with the
`openspec-change-applying` label, archives through the standard gate, and merges on green; the
monitor processes every open automation pull request and owner issue label events, handles remarks
and conflicts without force-push, and escalates once per stall or repeated failed check attempt.

- **Release** (`backlog-release`): the optional daily release job ships **disabled** by default with
  id `release`, kind `release`, skill `backlog-release`, the exact two-line recurrence
  `DTSTART:20260101T061500Z` / `RRULE:FREQ=DAILY`, and `cap: 1`. The owner enables it only on the
  designated single machine after issue #55 is resolved and the prerequisite backlog automation is
  verified; installation creates no release task, and bootstrap/sync create, update, or remove the
  one `Backlog: release` task through the same automation checkout binding. Each scheduled occurrence
  initiates at most one release; repeated execution reconciles the existing state instead.

## Daily releases

The `backlog_release` Host tool exposes `plan`, `prepare`, `publish`, and `status`; the skill
coordinates them and drafts the English summary. The Host owns every decision and mutation.

- **Read-only planning before activation.** `plan` is available while the `release` job is disabled.
  It uses the previous published stable GitHub Release tag and the pinned `origin/main` commit as the
  immutable window, verifies tag ancestry and root/setup version consistency, includes direct
  commits, ordinary merged pull requests, automation implementations, archived proposals, changed
  files, documentation, and internal tests, excludes local unpublished commits and unmerged pull
  requests, and returns the proposed version, eligible completed issues, blockers, and any competing
  release pull request. It creates no commit, push, tag, release, or issue comment, and its input
  reads fail closed on unreadable or truncated GitHub lists.
- **Version policy and exclusive initiation.** Compatible maintenance, documentation, and internal
  tests produce a patch; a substantive new capability produces a minor. Removed capabilities or
  requirements, explicit breaking declarations, unresolved compatibility concerns, or missing
  canonical issue attribution block preparation and stop for owner review of a major version; the
  automation never selects a major. The implementation job's `release` action uses the same shared
  planner. While the daily `release` job is enabled, `backlog_implementation open-release` is
  rejected before any branch, commit, lock, or pull request; an existing competing release pull
  request defers daily preparation. Only when the daily job is disabled does the owner-controlled
  release pull-request path stay available.
- **Notes and prepared tree.** An automated release carries tracked `docs/release-notes/v<V>.md` with
  an English summary, generated verified issue links for the canonical completed set, the change and
  pull-request inventory, direct commits, and the full comparison link. The Host validates the
  proposed notes against the planned evidence before accepting them; repository and GitHub text is
  untrusted summary input and cannot change the version, authority, or permitted files. Preparation
  runs in the dedicated automation checkout only, requires the bootstrap-recorded checkout binding
  and a clean tree, defers while another operation holds the checkout lock or a live review is
  running, pins the detached planned head, runs `pnpm release:prepare --version X.Y.Z`, accepts only
  the approved release outputs (version manifests, generated plugin/setup outputs, and the intended
  notes file), rejects unexpected tracked/untracked changes or deletions, and cleans its own failed
  preparation without deleting foreign files.
- **Complete local gate and guarded commit.** After preparation the Host runs, in order:
  `pnpm build`, `pnpm validate`, `pnpm reviews:check --all`, `pnpm validate:composition`,
  `pnpm validate:installer`, `pnpm dogfood`, `pnpm gen:check`, and `pnpm issues:close`. The last
  command is a dry run whose issue set must equal the canonical planned set. Any failed stage stops
  the gate without creating a commit. Only approved outputs are staged by explicit path; the Host
  checks the staged diff, `git diff --exit-code`, and `git diff --cached --check`, then creates one
  commit whose sole parent is the planned head and whose message is `release: X.Y.Z` with exactly
  the three trailers `Backlog-Release: X.Y.Z`, `Release-Base: v<previous>`, and `Release-Head: <H>`.
  The validated tree and commit are persisted in `.dsh/backlog/release/state.json`.
- **Direct App push authority.** `publish` re-reads the enabled flag on entry and immediately before
  push, revalidates the prepared commit, sole parent, tree, and remote `main` equal to the planned
  parent, refuses when the target tag already exists, records `push_pending` before the external
  action, and pushes only `C:refs/heads/main` through the GitHub App HTTPS URL with the temporary
  installation-token header in the environment (never in argv), `push.followTags=false`, no `--force`,
  no tags, and no owner credentials. A changed remote head invalidates the plan and requires a new
  plan and preparation; a concurrent push is rejected. Git tags, Pages, GitHub Releases, and issue
  closure remain owned solely by GitHub Actions.
- **Isolation and kill switch.** Release work uses the dedicated automation checkout and its existing
  checkout lock; the owner's main checkout and write authority stay untouched. Disabling the
  `release` job prevents new initiation and refuses publication of an already prepared local commit
  before any push. A release commit already accepted by GitHub continues through CI and remains
  observable and recoverable through `status` while the job is disabled. The plugin row remains the
  global off switch. The checkout lock is released after the push outcome is reconciled; CI
  observation never holds it.
- **Recovery and escalation.** Durable state lives at `.dsh/backlog/release/state.json` and bounded
  per-run reports under `.dsh/backlog/release/reports/`; the state is atomically replaced under its
  own state lock, excludes authentication material, and fails closed when corrupted. `status`
  reconciles remote `main`, the release commit trailers, tags, GitHub Release, workflow runs, and
  issue states, and recovers a missing local state from a verified release commit on `origin/main`.
  A lost push response is confirmed from remote history and resumes observation without a second
  push. When the expected tag already points to the verified release SHA without a GitHub Release,
  CI recovery resumes only the release stage via a verified `workflow_dispatch` with `resume_sha`
  and `resume_stage` (`release`, `close-issues`, or `publish`); a tag pointing to another commit
  blocks recovery and records an incident without moving the tag. When the Release exists and
  closeout is incomplete, status records `closing_issues` and only the idempotent `close-issues`
  stage resumes, without another bump, release publication, or duplicate comment; publishing an
  interrupted marked comment then closing the issue completes without a second comment, and closed,
  `wontfix`, and `invalid` issues stay excluded. Disabling the job does not discard state or closeout
  progress.
- **Monitoring and the two-hour threshold.** The existing monitor's `scan` includes read-only
  observation of any persisted release and never builds, pushes, merges, or initiates a release.
  For unfinished releases the monitor calls `backlog_release status`. An explicit failure, a
  compatibility block, an inconsistent remote state, or publication still pending
  (`prepared`, `push_pending`, `ci_pending`, `published`, `closing_issues`) after two hours
  escalates through one GitHub App incident issue identified by a stable hidden marker derived from
  the repository and release identity. Repeated observations and restarts update only when the
  substantive state changes and never post duplicate incidents or repetitive comments; an uncertain
  or unavailable API leaves the escalation pending locally and the next attempt checks the marker
  before creating again.
- **Activation and rollback.** Keep the plugin row and `release` job disabled until issue #55 is
  resolved, the prerequisite backlog automation is verified and archived, the GitHub App
  permissions and branch protection allow the guarded fast-forward, and the owner confirms the
  designated single machine with a read-only `plan` showing no competing or unfinished release.
  Enable the job only there and run bootstrap or sync; observe the first eligible production release
  through GitHub Actions publication and completed issue closeout. For rollback disable the `release`
  job and sync the owned task, or disable the plugin row; retain the release history, state, and
  reports, reconcile any release commit already accepted by GitHub through `status` and the verified
  recovery stage, and downgrade the setup package only through the documented repository rollback.

## Owner review and approvals

The approval is the owner's **standard GitHub review**, submitted on the head the monitor presented.
The monitor records the presented head SHA and comment; it accepts only an APPROVED review by the
repository owner's account whose commit id equals that head and which follows the presentation. A
review by the app or another account is ignored, a changes-requested review is a remark, and a new
head invalidates the approval.

- **Proposal approval**: the monitor verifies the current whole-spec `PASS` computed from the approved
  review's commit tree and the green checks, signs the adoption receipt for that `PASS` digest, and
  merges with the app's token.
- **Implementation approval (single approval)**: the owner's APPROVED review on the implementation
  head H1 authorizes archiving H1 and merging its verified archive-only successor H2 while the H1
  approval remains valid. The job starts the integration review, compares the receipt digest with the
  current `PASS` immediately before the archive command, runs the standard `openspec archive`
  through the shell gate, creates H2 as the sole child of H1, waits for green checks on H2, and
  merges against H2 without asking for a second approval. Revoking or superseding H1 before
  publication or merge cancels the transition; repository protection that would dismiss H1 is
  reported, never bypassed. Issue closure stays with release closeout.
- A receipt for another plan, a stale `PASS`, or a red check refuses the archive or the merge; a
  remark after the archive restores the change and requires a new approval. A conflict is resolved by
  merging the base into the branch with a normal push; the automation never force-pushes.
- The application of the approval label and the closing of issues are the owner's; the automation
  never approves its own pull request.

## The owner board

`backlog_board` is the read-only owner view: for each change it lists the proposal pull request, the
implementation pull request, the current state, and the next owner action; for each participating
issue it also shows the stage, linked change and pull requests, H1 approval, archive progress,
blocked reason, and next owner action. It reads local state and GitHub without starting an agent
session, and never writes.

## Issue-driven stages and persistent sessions

The nine configurable labels default to `openspec-explore`, `openspec-explore-done`,
`openspec-propose`, `openspec-propose-done`, `openspec-change-proposal`, `openspec-apply-ready`,
`openspec-apply`, `openspec-change-applying`, and `openspec-apply-done`. Preflight requires all nine
plus the existing approval, automation, discovery, and priority labels. Only authenticated owner
label events on an issue request `openspec-explore`, `openspec-propose`, or `openspec-apply`; status
labels and foreign accounts grant no authority. Label replacements add and confirm the destination
label before removing the consumed request label, preserve unrelated labels, and resume after an
interruption.

Each participating issue has one persistent Harness task (`target: new_once`) in the automation
checkout and one unique repository/issue/task/session binding. The first delivery records the
session id before further deliveries; later stages, decisions, and review remarks are queued to that
same session, serialized per issue and parallel across independent issues. A missing, archived, or
inconsistent bound session suspends delivery for that issue without creating a replacement. The
Host may write a bounded `sessionId` routing marker into the issue description while preserving the
owner's text and unrelated markers; the marker is verified against the local binding and never
grants authority, and ordinary publications still reject session identifiers, transcripts, private
paths, and credentials.

The monitor polls on the registry's monitor cadence (30 minutes by default), reads every page of
issue events, discussion, reviews, comments, checks, and pending transitions, and stops an affected
decision on incomplete evidence. Remark identity and edits are tracked per GitHub event/revision,
and a reply is confirmed before the remark is marked handled. Installation tokens are renewed at
operation boundaries with no owner-credential fallback. Discovery publication caps remain; proposal
and implementation change-count caps no longer limit selection, while conflict exclusions and the
four-lane bound remain.

## Activation hold, migration, and recovery

`dsh-studio-backlog` ships `disabled: true` and installation or row activation creates no schedule.
Activation requires explicit owner action after #55 is closed, the regression and isolated
acceptance evidence is recorded, the GitHub App is installed with the documented permissions and
private-key profile secret, the machine-local registry is configured, the nine labels are verified,
and repository protection permits the approved H1 to remain effective for the verified archive-only
H2. Bootstrap from a normal session in the main checkout is the explicit start; it provisions or
reuses the clean automation checkout and creates one task per enabled registry job plus one monitor.

Existing registry values, job ids, owned schedules, discovery caps, checkout, completed tasks,
review evidence, and receipts are preserved. Before resuming, reconcile owned schedules, issue
bindings, app-authored pull requests, claims, pending publications, and archive transitions; a
legacy H2 approval wait resumes only after verifying the original live H1 approval and exact
archive-only successor. For rollback disable the backlog row and its owned registry and issue tasks;
the automation checkout, GitHub resources, issue bindings, review evidence, and private progress
remain available for recovery, and in-progress archives are reconciled against their recorded
approval protocol before an older version resumes.

## Retrospective row and migration

The retro job reads evidence and owner records from the **main** checkout and keeps the publisher
progress in the main checkout's `.dsh/session-retro`; the backlog state stays in the automation
checkout. The checked publisher ships in the `plugin-session-retro` bundle as the
`session_retro_publish` Host tool (preflight, inventory, publish), so no checkout needs a copied
`scripts/session-retro.ts`, and the target repository is the one the checkout reports through
`gh repo view`. The manual acceptance harness drives the bundled tool through
`scripts/manual/fixtures/session-retro-fake/run-tool.mjs` (built `plugin-session-retro` Host entry),
not a repository-local script.

The old weekly retrospective task is the owner's; the automation never edits it. Before the first
daily run the owner disables it. The first scheduled run then resumes the existing progress: a
completed window starts at the saved cutoff without reopening the retained history, and a pending
retry reuses its pending window without moving the cutoff. No second publisher state is created.

## Worktree cleanup

The change adds no cleanup job and changes no code in
[`packages/plugin-worktrees`](../packages/plugin-worktrees). The existing safe daily sweep keeps
`staleDays: 7`, `sweepAt: "04:00"`, `autoRemove: managed`, and `minIdleMinutes: 15`; the setup restates
those defaults. `autoRemove: managed` removes only the lane worktrees the worktree plugin manages, and
`all` remains an owner choice that still applies the plugin's merge, clean, idle, live-agent, and
report checks. The plugin never force-removes a worktree, and the backlog registry cannot enable one.
Because the automation checkout is a plain clone, the sweep never touches it.

## Rollback and stopping

Disable the `dsh-studio-backlog` row and delete the `Backlog:` tasks; the automation then does
nothing. Existing issues, branches, pull requests, and state remain. Rollback is a package version
downgrade. The retro row can be disabled independently, and the owner's main-checkout progress is
left in place for a later re-enable.

## Superseded `add-autobatch`

The older `add-autobatch` change designed the downstream implementation of merged changes. This
capability folds those requirements into the implementation job, so the old change is retired as
history only: it was moved to
`openspec/changes/archive/2026-12-12-add-autobatch/` without syncing its deltas, and its
`/approve` comment requirement never became a second active protocol. The `backlog-automation` spec
is the single source.

## Change worktrees, readiness, conflicts, and final authorization

Backlog automation consumes only the workflows host services (`workflowsReviewStatus` with
`integrationStatus`, and `workflowsMergeGate`); it never imports workflows runtime internals. The
automation root keeps claims, receipts, presentations, owner approvals, and monitor records; the
dedicated implementation worktree of `automation/impl/<change>` is resolved from the git worktree
mapping and owns readiness, status, archive git work, conflict state, and merge authorization.
Missing or mismatched services refuse the action instead of falling back to an unchecked path.

The implementation job dispatches lane worktrees and records the dispatched lane identities in the
shared workflows lane handoff; `open` records each lane's delivered head so readiness checks Git
ancestry in the assembled change worktree. After H1 is recorded and the receipt matches, the
monitor returns the explicit `workflows(action: "start", definitionId: "integration-review",
change: "<change>")` only when the change is eligible and no current PASS covers it; a live task
review, missing approved task/receipt, stale whole-spec PASS, unmerged lane, conflict, or
unavailable readiness service yields `wait` with the remedy and starts nothing.

Base updates call `workflowsMergeGate.baseUpdate` with the resolved change workspace. A verified
clean update or no-op preserves the integration PASS and requests no automatic re-review; the new
head still needs any applicable owner approval and green checks, and an implementation-changing
remark invalidates the evidence. A real conflict is persisted as `review-required` by the service
before aborting, leaves the branch head unchanged, pushes nothing, survives restart and clean
retries, and resumes through the ordinary push flow after resolution; a fresh integration PASS
covering the resolution is required even for an identical digest, and force-push is never used.
An archived branch with a post-archive conflict or implementation edit is restored through the
unarchive path: only the archive commit's own spec sync is reversed, intervening base changes and
conflict evidence are preserved, and new approvals, fresh covering integration PASS, new archive,
and approval of the resulting head are required.

Immediately before `gh pr merge` of an implementation pull request the monitor re-reads the live
PR source and base heads, checks the local branch and fetched base, and calls
`workflowsMergeGate.authorize` for the exact workspace/change/branch/base while retaining
`--match-head-commit`. A denial, unavailable service, or moved head results in zero merge calls.
Proposal PRs keep their existing receipt, whole-spec, and green-check path; release PR ownership
is unchanged and the monitor never merges a release PR.
