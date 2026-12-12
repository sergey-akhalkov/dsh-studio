# Design

## Context

See `proposal.md` for motivation. Current state the approach depends on:

- `openspec list --json` is the queue: it reports name, completed and total tasks, status, and the
  repository root. `openspec validate <change> --strict` decides whether a plan is implementable.
- Reviews and gates belong to the `workflows` engine: a checked task needs a committed
  `reviews/<taskId>.json` task-review `PASS`, the archive gate refuses `openspec archive` without
  them, and `reviewAutostart` ships `false`, so a due unit needs an explicit `workflows start`.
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
release PR, and portability to other checkouts and other OpenSpec repositories.

Non-goals: creating OpenSpec changes from issues, installing a release into the desktop profile,
non-GitHub hosts, non-OpenSpec projects, more than one batch in flight per checkout, and any review
verdict written by the dispatcher itself.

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

### D4. Archive is a separate commit before the merge

The archive gate is local, so the dispatcher archives in the pull request branch after the command,
pushing one commit, waiting for that commit's checks, and merging only on green. This keeps the
promise that the PR carries the archived change. Auxiliary decision: the archive commit is the last
code commit; if remarks arrive before the command the branch is amended without any unarchive, and
an unarchive is needed only if a remark arrives after the archive commit and before the merge.
The integration-review record binds the current worktree digest, so every remark or conflict
resolution that touches the change's files stales it; the dispatcher therefore starts
`integration-review` on the final branch state and waits for `PASS` immediately before the archive
commit, and re-runs it with the affected task reviews after every branch update.
Alternative: archive on `main` after the merge (rejected: the PR would not carry the archive and the
merge would not be the last step).

### D5. The release stays a separate pull request

A version bump inside a change PR would release on every merge and would make concurrent PRs collide
on the version files. One release PR after a quiet interval bumps the one shared version, regenerates
the setup tree, and its merge is the publication. Alternative: bump per change PR (rejected: one
release per change, conflicting version files).

### D6. Durable state on disk, claims in Git

The board under `.dsh/autobatch/` holds leases, watermarks, and the batch journal; it is machine-local
and git-ignored. Cross-machine ownership uses a pushed ref `automation/claim/<change>`: a non-forced
push is a compare-and-swap, and a rejected push means the change is taken. A claim is released when
its work ends or fails, and a claim whose board lease has expired is reclaimed when no open
automation pull request covers the change; `git push origin :refs/heads/automation/claim/<change>`
is the manual remedy. The `coordinator` tool is Host-local and advisory, so it cannot arbitrate
between machines. Alternatives: a committed board (rejected: machine data in the repository), the
coordinator lease table (rejected: one Host only).

### D7. The setup ships the row disabled and creates no schedule

The bundle mounts its row `disabled: true`, and the bootstrap command prints the exact
`schedule_create` call for the owner. This follows the shipped `session-retro` precedent and keeps
installation side-effect free. Alternative: the plugin registers a timer (rejected: it contradicts
the owner's rule that nothing in the setup schedules work and hides the cost from the owner).

### D8. Reviews are started explicitly, and one tick shape does the orchestration

One tick shape: a fresh agent session (D1) performs the orchestration, and the Host tool only
provides the durable board, selection, parsing, and polling helpers. The session calls the `workflows`
model tool (`start` per due unit) and waits for `PASS`; the engine exposes no Host start route, so the
plugin adds none. The session never flips `reviewAutostart`, never writes a verdict, and never reviews
its own work; `workflows` owns every verdict.

### D9. The dispatcher is a plugin, not a repository script

A script committed in this repository would not exist in other projects, which the owner requires.
The bundle ships the Host tool, the skill, and the command, so any checkout that installs the setup
gets the protocol; the repository configuration only names commands and limits.

## Risks / Trade-offs

- [The owner account authors the PR, so a real GitHub approval is impossible] → the `/approve`
  comment; a bot account stays a documented owner option.
- [The dispatcher's own comments share the owner's account] → exact-line matching plus a per-PR
  comment-id watermark, never an author-only check.
- [A merge could land with red checks because `main` is unprotected] → the dispatcher merges only
  after `gh pr checks` for the archive commit pass, and it never force-merges.
- [Every PR and every archive commit runs the full CI gate] → the dispatcher waits instead of
  merging early; the batch cap bounds the number of open PRs.
- [Open PRs collide on the generated setup tree] → batch selection keeps shared paths apart; the
  monitor rebases and regenerates a conflicted PR.
- [Remarks after the archive commit need an unarchive] → the archive commit is the last step before
  the merge; the unarchive path restores the change and re-runs the affected task reviews.
- [A branch update stales the integration-review PASS] → the integration review runs on the final
  branch state immediately before the archive commit and after every remark or rebase.
- [A crashed tick leaves a claim ref behind] → the claim is released on success and on a caught
  failure; an abandoned claim is reclaimed after its lease expires when no open PR covers it.
- [Pre-existing changes need an adoption answer] → the tick selects only intake-created changes; a
  pre-existing change waits for one owner adoption.
- [Escalation has no push channel] → the monitor posts the report to the pull request and the tick
  session; a real push channel is an owner setting, not an assumption.

## Risk posture

The change touches review gates, persisted review state, credentials, and an external boundary. It
writes no verdict: the review engine decides, and the dispatcher only starts reviews and waits. It
adds no credential: it reuses the owner's authenticated `gh`. Its write scope is limited to
`automation/` branches, automation-labelled pull requests, and the ignored `.dsh/autobatch/` board.
Merging requires the owner's exact command and green checks, so a bad batch cannot reach `main` from
the dispatcher alone. Claims and leases are disposable: a claim is released when its work ends or
fails, and an abandoned claim is reclaimed once its lease expires, so a crash leaves no authority
behind; the owner stops the process by disabling the row or deleting the Harness task.

## Migration Plan

Installation adds one bundle dependency and one disabled row; no existing profile value changes.
Activation is deliberate: enable the row, run the bootstrap command, create the Harness task. Rollback
is disabling the row and deleting the task; open branches and claim refs are deleted, and no main
branch or published version is touched. The release procedure is unchanged.

## Open Questions

- The default quiet interval may need tuning after the first batches; it is a configuration value and
  changes no requirement.
- Whether the monitor runs as a second Harness task or as a second phase of one tick is an operational
  choice; the protocol and requirements are identical.
