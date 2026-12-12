# Design

## Context

See `proposal.md` for motivation. Current state the approach depends on:

- `openspec list --json` is the queue: it reports name, completed and total tasks, status, and the
  repository root. `openspec validate <change> --strict` decides whether a plan is implementable.
- Reviews and gates belong to the `workflows` engine: a checked task needs a committed
  `reviews/<taskId>.json` task-review `PASS`, the pre-execute archive gate refuses `openspec archive`
  without them, and `reviewAutostart` ships `false`, so a due unit needs an explicit `workflows start`.
- The engine exposes the `workflows` model tool and only the `workflowsDefinitions`,
  `workflowsArchiveGate`, and `workflowsReviewStatus` Host services; receipts are HMAC-signed with a
  key outside the workspace, and the public review status reports spec and task state only.
- Adoption of a pre-existing change needs a host-authenticated receipt after the owner answers the
  question UI; a change created through the intake gate needs none.
- The release is batched: a push without a new version is not a release request, and CI tags and
  publishes only a pushed version whose tag does not exist.
- A Harness task delivers a prompt to a session on an rrule; `target: new` opens a fresh session per
  delivery, and after downtime only the latest missed occurrence is delivered.
- The setup precedent is `session-retro`: the owner creates the scheduled task, and installation
  never schedules work.
- The desktop profile is Electron-owned; no agent session installs into it or restarts it.

## Goals / Non-Goals

Goals: unattended selection and implementation, one review PR per change, owner remarks and an
explicit `/approve` command, an archive commit before merge, a monitored feedback loop, a batched
release PR that never loops, and portability to other checkouts and other OpenSpec repositories.

Non-goals: creating OpenSpec changes from issues, installing a release into the desktop profile,
non-GitHub hosts, non-OpenSpec projects, more than one batch in flight per checkout, any review
verdict or gate decision written by the dispatcher itself, and a new Host read service in
`workflows` (the session uses the existing tool).

## Decisions

### D1. A scheduled tick with a fresh session, not one long-lived session

A goal session is capped in rounds, holds one workspace, and a user stop ends it; an external
scheduler needs a CLI on `PATH` and bypasses the Host's coordination. A Harness task with
`target: new` gives a fresh context per tick, survives a restart, and collapses missed ticks.
Alternatives: one goal session (rejected: caps and context growth), an external cron (rejected:
no CLI guarantee, no Host coordination).

### D2. One pull request per change, even inside one batch

The batch is only the scheduling and gate unit: two changes may be implemented in parallel, but each
gets its own branch `automation/<change>` and its own pull request. A shared PR would merge two
changes with one owner decision and would put two archives in one review. Alternatives: one PR per
batch (rejected by the owner), direct merge without a PR (rejected: no review surface).

### D3. The owner command is an exact `/approve` comment

GitHub rejects `APPROVE` and `REQUEST_CHANGES` reviews on a pull request authored by the reviewing
account, and the dispatcher uses the owner's `gh` identity, so an approval button cannot exist. A
comment line is allowed, carries remarks naturally, and needs no second account. The dispatcher
matches the exact line, checks the author is the repository owner, and keeps a per-PR comment-id
watermark because its own comments use the same account. Alternatives: a label (equivalent, but
comments are also the remark channel), a bot account (a new credential and repository access, left
as an owner option).

### D4. Archive runs through the session's shell, before the merge

The archive gate is a pre-execute gate over the model's `openspec archive` shell command. A child
process spawned by a Host module would bypass it, so the tick session runs `openspec archive` itself
and the Host only prepares the tree and waits. The integration-review record binds the current
worktree digest, so a remark or rebase stales it: the session starts `integration-review` on the
final branch state and waits for `PASS` before the archive commit, and re-runs it with the affected
task reviews after every branch update. The archive commit is the last code commit; a remark that
arrives between the archive commit and the merge takes the unarchive path.
Alternative: archive on `main` after the merge (rejected: the PR would not carry the archive and the
merge would not be the last step).

### D5. The release is a separate PR with a released-set state and a bump rule

A version bump inside a change PR would release on every merge and would make concurrent PRs collide
on the version files. The board stores the last released version and the merges since it; the
dispatcher opens a release PR only when at least one change PR merged since that version and no
release PR is open, after the quiet interval. The bump follows the batch: patch for fixes and
documentation, minor for a new capability; a major bump is never automatic and asks the owner. The
release uses `pnpm release:prepare --version <computed>` because the script refuses to run without a
version. Alternative: bump per change PR (rejected: one release per change, conflicting files), a
bare interval (rejected: a quiet repository would release forever).

### D6. Claims are atomic GitHub refs, released by lifecycle, not by a lease alone

Cross-machine ownership uses a claim ref created with the GitHub refs API
(`POST /repos/{owner}/{repo}/git/refs`), which returns 422 when the ref exists: an atomic
compare-and-set across machines. A plain push of the same object exits successfully, so it cannot
arbitrate. The claim lives until its pull request merges or closes and is deleted on failure. The
claim commit carries its deadline, so any machine can decide; an abandoned claim is reclaimed only
after that deadline passed and no open automation PR covers the change. The manual remedy is
`git push origin :refs/heads/automation/claim/<change>`. The board is machine-local; the ref is the
cross-machine truth. Alternatives: a committed board (rejected: machine data in the repository), the
coordinator lease table (rejected: one Host only), a non-forced push (rejected: not atomic for an
identical object).

### D7. The setup ships the row disabled and creates no schedule

The bundle mounts its row `disabled: true`, and the bootstrap command prints one Harness task whose
prompt names the checkout. The task is created from a session in that checkout, so the working
directory and the preset are captured by the existing target semantics; the tool has no field for
either, so the prompt carries the checkout and the design states the preset is inherited. This
follows the shipped `session-retro` precedent. Alternative: the plugin registers a timer (rejected:
it contradicts the owner's rule that nothing in the setup schedules work and hides the cost).

### D8. One tick shape: the session orchestrates, the Host only prepares and polls

A fresh agent session performs every orchestration step: it calls the `workflows` model tool, runs
shell commands (including `openspec archive`), and dispatches one tagged worker per lane. The Host
tool provides the durable board, selection, parsing, and polling helpers and starts no review, no
archive, and no worker; the engine has no Host start route for reviews, so the plugin adds none.
This keeps every gate in the model path where the engine enforces it.

### D9. The dispatcher is a plugin, not a repository script

A script committed in this repository would not exist in other projects, which the owner requires.
The bundle ships the Host tool, the skill, and the command, so any checkout that installs the setup
gets the protocol; the repository configuration only names commands and limits.

### D10. The engine's gates decide authorization; the plan does not re-read receipts

Authenticated receipts and the integration-review state are not exposed by the public Host services,
and re-implementing the HMAC boundary in the plugin would duplicate a security boundary. Selection
therefore does not require a receipt: the pre-execute archive gate is the authority, and a change
that cannot archive parks at the gate with adoption named. The tick session starts reviews through
the `workflows` tool and waits for the run to settle, and it reads committed task-review records from
the change directory; the plugin parses only files it is handed and decides no authorization.
Alternative: add a read service to `workflows` (deferred: it changes another plugin and its gate
model, out of this change's scope).

### D11. The tick runs in the owner's clean checkout; worktrees carry lane work only

The engine's receipts and whole-spec records are bound to the workspace path, and `.dsh/` is
git-ignored, so a linked worktree is a different workspace with no evidence. The tick therefore runs
in the owner's clean checkout, refuses a dirty one with a named remedy, and uses worktrees only as
lane working directories; a busy checkout is the owner's decision, not something the tick overrides.

## Risks / Trade-offs

- [The owner account authors the PR, so a real GitHub approval is impossible] → the `/approve`
  comment; a bot account stays a documented owner option.
- [The dispatcher's own comments share the owner's account] → exact-line matching plus a per-PR
  comment-id watermark, never an author-only check.
- [A merge could land with red checks because `main` is unprotected] → the dispatcher merges only
  after `gh pr checks` for the archive commit pass, and it never force-merges.
- [The release interval could loop] → the released-set state and the open-release-PR guard.
- [A branch update stales the integration-review PASS] → the integration review runs on the final
  branch state before the archive commit and after every remark or rebase.
- [A Host-side archive would bypass the gate] → the tick session runs `openspec archive` as a shell
  command and the Host only prepares and waits.
- [A same-object claim push is not a lock] → the GitHub refs API returns 422 on an existing ref.
- [A released claim could re-select a change with an open PR] → selection requires no open automation
  PR, and the claim lives until merge or close.
- [A dirty checkout would stage another session's files] → the tick runs only in a clean checkout and
  uses worktrees for lane work only.
- [A foreign comment could direct a branch update] → remarks are accepted only from the repository
  owner; every other account is ignored.
- [The dispatcher's own comments are new ids] → it records its own posted ids in the watermark, so
  none is read as a remark or an approval.
- [A change without intake evidence can never archive] → the archive gate names adoption and the
  change parks instead of merging; the owner decides whether to adopt it.
- [Escalation has no push channel] → the monitor posts the report to the pull request and the tick
  session; a real push channel is an owner setting, not an assumption.

## Risk posture

The change touches review gates, persisted review state, credentials, and an external boundary. It
writes no verdict: the review engine decides, the session starts reviews, and the archive runs through
the engine's own pre-execute gate. It adds no credential: it reuses the owner's authenticated `gh`.
Its write scope is limited to `automation/` branches, automation-labelled pull requests, claim refs,
and the ignored `.dsh/autobatch/` board. Merging requires the owner's exact command and green checks,
so a bad batch cannot reach `main` from the dispatcher alone. Claims are disposable: released on
success or failure and reclaimed once a lease expires, so a crash leaves no authority behind; the
owner stops the process by disabling the row or deleting the Harness task.

## Migration Plan

Installation adds one bundle dependency and one disabled row; no existing profile value changes.
Activation is deliberate: enable the row, run the bootstrap command from the target checkout, create
the Harness task. Rollback is disabling the row and deleting the task; open branches and claim refs
are deleted, and no main branch or published version is touched. The release procedure is unchanged.

## Open Questions

- The quiet interval and the batch caps may need tuning after the first batches; they are
  configuration values and change no requirement.
- Whether the monitor runs as a second Harness task or as a second phase of one tick is an operational
  choice; the protocol and requirements are identical.
