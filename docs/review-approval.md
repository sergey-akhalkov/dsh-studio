# Review approval

This page is the repository-level approval boundary for OpenSpec changes: a change is archived,
pushed, or merged only when every checked task carries a committed task-review `PASS`. The engine
that produces and evaluates the records is described in
[workflows.md](workflows.md#review-executor); this page is the repository rule and its enforcement.

## The approval rule

- A checked numbered `tasks.md` task is approved only by a committed
  `openspec/changes/<change>/reviews/<taskId>.json` task-review `PASS` whose `rule`, `change`,
  `taskId`, and `verdict` match and whose findings are empty.
- `ERROR`, `FINDINGS`, a missing or malformed record, and a checked line that is not a numbered task
  are not approval. Unchecked tasks are reported but not required.
- Acceptance is P0-only for ordinary defects on every round and scope: only a reproduced in-envelope
  P0 blocks, and a `PASS` may carry non-blocking P1 observations retained in the local review record.
  A focused `PASS` must close every prior P0 and add no new P0; open and new P1 observations are
  permitted. Every open prior finding preserves its recorded severity through intermediate `FINDINGS`
  and `PASS`, and a severity mismatch is invalid output with no approval. Integration review has one
  additional blocking exception: a demonstrated mismatch with an approved requirement/scenario,
  proposal goal, or design decision is a blocking conformance gap that forces `FINDINGS` even at P1
  severity and is never deferred as an ordinary P1 observation; general P1 observations outside
  approved change commitments remain non-blocking.
- The task id is `sha256(<whitespace-normalized task text>)` truncated to 16 hex characters, so
  editing a checked task's text loses its approval and requires a re-review.
- The engine computes approval from the change, independent of which session ticked a task. A
  session whose tick makes the task list fully checked must obtain a `PASS` for every checked task;
  before completion each writer only reviews its own ticked tasks. An `ERROR` record can still close
  a turn with the failure visible, but it never approves an archive or a push.
- When the marker declares a reviewer, the record's `target.provider` must match and, when declared,
  so must `target.model`. A mismatch is an approval error whose detail names the expected and actual
  values; it is not a missing record. The live archive gate, the live task gate, the `workflows`
  status summary, and every `pnpm reviews:check` mode apply the same binding. A marker without the
  fields keeps the previous provider-agnostic behavior.
- A cached local record is reused only when its target matches the declared reviewer. A record from
  another provider is treated as unreviewed, so the task review starts the required reviewer instead
  of returning the old `PASS`.
- Integration readiness reads the same approvals from the assembled branch commit, not the worktree:
  a matching record that exists only as an uncommitted file or only on an unmerged lane branch does
  not approve the change for integration review. The lane that reviewed the task commits the record
  under `openspec/changes/<change>/reviews/` on its branch; merging that branch is what delivers the
  approval to the change worktree.

## The portable record

```json
{
  "rule": "task-review",
  "change": "add-goal-block-review",
  "scope": "task",
  "taskId": "3ce0a99c131a4a42",
  "digest": "<task review digest>",
  "worktreeDigest": "<worktree digest at review time>",
  "verdict": "PASS",
  "findings": [],
  "target": { "provider": "spawn" },
  "time": "2026-10-29T08:55:43.317Z"
}
```

The record carries only those sanitized fields: no session id, run id, machine path, or error text.
The engine writes it atomically **before** the local `.dsh` record is published, so a failed write
publishes no `PASS`. The local `.dsh` record stays the turn-gate state; the committed record is the
approval that travels with the change into `archive/` and that a fresh clone can audit without local
state. `reviews/` is excluded from the change artifact digest and the reviewed change-artifact
inputs, so an approval written later never stales the whole-spec review it was produced under.

`target.provider` is the configured reviewer's provider. The shipped `codex` reviewer uses the
native `codex` provider from `@deepseek-ai/dsh-subagent-codex`, so a primary review records
`"codex"`; its `flash` fallback runs on `spawn` and records `"spawn"`. The repository marker accepts
both plus the historical `codex-subagent` name, so `PASS` records committed before the native route
stay valid and no record is rewritten. A profile override that still names `codex-subagent` or
`codex-subagent-write`, or the removed custom `codex-cli` route, must switch to the native `codex`
provider or another installed provider, or the review fails at run time naming the target and
provider.

A task review that runs in a worktree writes the record into that worktree's change; merging the
branch carries the approval into the main workspace. A `PASS` that exists only under `.dsh` is not
visible from another clone and cannot become an approval: no command copies a local record into the
committed path. Start the native task review, which writes `reviews/<taskId>.json` directly; the
audit reports a task approved only through that record.

## Integration evidence stays workspace-local

The integration review is the change-level verdict, and it is deliberately **not** a portable
approval. Its record lives under `.dsh/workflows/records/integration-review/<change>/integration.json`
in the change worktree, is Git-ignored, and is never committed, copied between worktrees, or carried
into the archived change. The portable audit and the owner's click-archive authorization cannot
create it and cannot replace it.

For a complete non-empty plan the agent archive gate also requires the current integration `PASS`
to carry a `conformance` ledger covering every expected requirement and scenario ID derived from the
frozen delta specs exactly once, each with sanitized, bounded, non-empty evidence and status `met`
(an empty ledger for `skip_specs: true`), bound to the current plan and worktree digest. A `gap`
row, a dropped or unknown ID, or missing evidence is not a `PASS`. The conformance gate is
independent of `openspec/review-approval.json`, including an explicit `archiveGate: false`: a
missing, stale, malformed, old-schema, or gap-carrying integration record is refused with the fresh
integration-review remedy. Active changes whose current integration record predates the ledger need
one fresh integration review before an agent archive; the explicit user-click archive remains the
override, and archived history and old review records are neither rewritten nor invalidated.

The engine also keeps a companion merge record at
`.dsh/workflows/records/integration-review/<change>/merge.json`. It is versioned
(`{ "version": 1, "baseRef", "baseHead", "branchHead", "state": "ready" | "review-required",
"conflictAt"? }`), written atomically, and serialized per change. A missing record is the valid
initial condition; a malformed or foreign one fails closed. `ready` only means no outstanding
conflict obligation — it grants nothing by itself. A recorded conflict survives restart, an aborted
attempt, and a clean retry, and only a fresh current integration `PASS` covering the resolved
revision clears it.

Integration records may carry optional `reviewedHead`, `baseRef`, `baseHead`, and
`resolutionRevision` fields. Older records without them stay readable and keep their original
whole-worktree comparison, but a managed merge requires the reviewed revision and its committed
inputs to be established unambiguously; otherwise it refuses and asks for a fresh review.

## Deferred P1 observations

A current `PASS` may carry only non-blocking P1 observations; they never block approval and stay out
of portable task approvals, whose `findings` array remains empty. A blocking conformance gap is
never deferred as a scheduled observation: no current `PASS` exists for it, the agent archive is
refused, and it remains a repair obligation. Before archive, the lead defers a non-blocking P1 by
keeping it in the existing local review record under `.dsh/workflows/records/` and leaving the
reviewed inputs unchanged; no additional write is required. Do not create or edit the active change's `issues.md`
(or any other reviewed file) to record a deferral: the artifact and worktree digests bind those
inputs, so the edit invalidates the whole-spec and integration evidence, and no digest exclusion
applies.

When a local record containing deferred observations is about to be superseded or its lane
worktree retired, the lead collects the unresolved observations through the existing lane handoff
first. Neither review records nor deferred findings are copied into a portable approval.

The standard archive transition moves the reviewed change unchanged and synchronizes exactly the
reviewed delta specifications; it adds no deferral edit, and the archive continuity and managed
merge checks keep their full force. Only after the standard archive and any managed merge relying
on that integration evidence have completed does the lead consolidate the remaining observations
into the archived change's `issues.md` as a separate documentation follow-up under the existing
archive audit rules, preserving existing entries and avoiding duplicates. If the change is parked
or the archive or dependent managed merge is incomplete, the deferrals stay in local records and
handoffs and the archived documentation update is postponed.

## Archive continuity and clean transitions

A verified clean transition preserves the integration `PASS` instead of asking for another round:

- the change merges into its target with Git's exact automatic result and no additional edits;
- the target advances and merges into the change branch as the exact automatic merge commit of the
  pinned pre-update head and the exact base head (a no-op changes no head);
- the standard archive moves the active change to `openspec/changes/archive/<date>-<change>` with
  identical content and synchronizes exactly the reviewed delta specs, and nothing else.

Anything else — an implementation edit, a plan edit, an extra path in the archive commit, an
unexpected merge parent or tree — invalidates the verdict. The conformance ledger must also remain
complete and all `met` for the current expected IDs; a clean retry cannot erase a recorded conflict
or conformance gap: each needs its own current covering `PASS`.

Managed merge authorization is a separate decision obtained immediately before execution against the
exact branch and base heads. It re-reads the live pair, requires the current integration `PASS`,
rejects unresolved index entries or an outstanding conflict, and refuses when the pair cannot be
merged automatically. A moved branch or base discards the decision. No portable approval, receipt,
or human archive authorization substitutes for it.

## Audit commands

```sh
pnpm reviews:check --change <name>   # one active change
pnpm reviews:check --all             # every archived change, cutoff and exception reported
pnpm reviews:check --push            # the archived changes a push adds or modifies (stdin refs)
pnpm reviews:check --staged          # staged archive changes and staged portable approvals
pnpm hooks:install                   # select the checked-in .githooks as core.hooksPath (once per clone)
```

Each audit prints the per-change coverage and names every gap with its exact review call:

```text
add-goal-block-review: task-review PASS 0/17, ERROR 0, missing 17; archive-ready: no
  missing 1.1 "Extend ..." -> workflows(action: "start", definitionId: "task-review", change: "add-goal-block-review", task: "<id>")
  record: openspec/changes/add-goal-block-review/reviews/<id>.json
```

`archive-ready` is `yes` only when every checked task has a matching `PASS`. `--all` reports the
marker's exception and the pre-cutoff historical baseline without enforcing either; a post-cutoff
archive, or a later modification of any archive, is checked under the normal rule. `--push` reads
the pre-push refs from stdin, audits the archived changes added or modified by those commits (from
the pushed commit tree, not the working directory, including deletions and merge diffs), and fails
closed with `pnpm reviews:check --all` when it cannot determine the range or read the evidence.
`--staged` reads `git diff --cached --name-status` and audits every archived change the index adds,
modifies, copies, or renames into `openspec/changes/archive/`; a commit that stages no archive path
or portable approval passes without an archive audit, and an unreadable staged range or unreadable
evidence fails closed with the same `pnpm reviews:check --all` hint. It reads the worktree, so an
index-only edit that has no worktree file is reported as unreadable and the committed audit remains
the authority. `--change <name>` also reads the durable pending exceptional-publication rollback
journal `.dsh/workflows/pending-publications.json` and reports portable approvals covered by an
unfinished publication as withheld/missing until the new local verdict commits or rollback
completes. Rollback remains unfinished and the journal entry is retained while the Git index still
contains the interrupted publication's approval, even after the working file is removed, restored,
or restored from the index; recovery and audit never modify the index. A missing journal means no
pending publication, while an unreadable or malformed journal fails closed. `--staged` maps an archived or active approval path to its change, refuses a staged
approval covered by pending rollback before it can be committed or carried to another worktree, and
requires every added or modified approval in the index to match the currently accepted on-disk
bytes; a missing or mismatched on-disk approval (including a stale staged blob left after rollback)
is refused without changing the index. Matching staged and on-disk bytes do not override a
pending rollback, including after restoring the working file from the index. Archived-change audits
and portable record formats stay unchanged.

## The marker and the opt-in boundary

A repository opts in with a tracked `openspec/review-approval.json`:

```json
{
  "version": 1,
  "archiveGate": true,
  "taskRule": "task-review",
  "reviewerProvider": ["codex-subagent", "codex", "spawn"],
  "reviewerModel": "<optional model pin>",
  "cutoff": "v0.12.0",
  "grandfathered": { "<change>": "<why it is reported, not enforced>" }
}
```

`taskRule` names the workflow review definition whose task-scoped PASS is the approval (default
`task-review`); the audit's printed call names that definition. `reviewerProvider` (one provider name
or a list of them) and `reviewerModel` pin the reviewer identity: a record whose `target.provider`
(and, when declared, `target.model`) differs is unapproved, and the detail names both values. A list
accepts any provider in it, so a configured fallback reviewer's PASS still counts. Both fields are
optional; omitting them keeps the provider-agnostic behavior for standalone and other repositories.
`cutoff` names the tag before which archives are the historical baseline. `grandfathered` lists
changes that are reported as an explicit exception. Without the marker, or with
`"archiveGate": false`, nothing changes: the engine is global, and a workspace that did not opt in
keeps its archive behavior. A malformed marker, an unreadable `tasks.md`/record, or a `taskRule` that
is missing or not a kebab-case rule id refuses the archive with the cause (fail closed).

The repository's own marker sets the `v5.0.0` cutoff: archives created before that tag are the
reported historical baseline (their per-task coverage completed before the enforcement boundary),
and every archive created after it is enforced. The `v0.12.0` grandfather entries remain as the
explicit historical exception. [openspec-status.md](openspec-status.md) records the post-hoc
integration review `PASS` and the `review-v0-12-0` fixes evidence. `pnpm reviews:check --all` prints
both the exception and the pre-cutoff baseline.

## The archive gate

With `archiveGate: true`, the workflows engine's pre-execute archive gate recognizes:

- `openspec archive <change>` (also through `pnpm exec`/`npx`);
- `mv`, `Move-Item`, or `git mv` whose sources are active change directories and whose destination
  is under `openspec/changes/archive/` — every source of a multi-source move is evaluated.

It refuses the command **before** it runs, listing every missing task (number, text, task id), the
expected record path, and the exact `workflows` review calls; the change remains active, so nothing
has to be restored. It applies to subagents too (only the turn-stopping gate skips them). On success
it lets the command run unchanged. It is a guard, not a sandbox: a deliberately obfuscated move can
archive locally, and the push audit is the backstop for that. `pnpm reviews:check --change <name>`
prints the same missing-task list and review calls, so run it before an archive.

The owned gate has one deliberate difference from a plain command: it archives **one change per
command**. A multi-source move is refused even when every source has approvals, so archive each
change with its own command.

## Hooks, push, and CI

Two tracked hooks live in `.githooks/`, and `pnpm hooks:install` selects the directory by setting this
repository's local `core.hooksPath` (`.githooks`). Run it **once per clone**: the hook files are
tracked, but the Git configuration that activates them is local, so a fresh clone has no active hooks
until that command runs. The installer checks that both hook files exist and reports the local
configuration it wrote.

- `.githooks/pre-commit` runs `pnpm reviews:check --staged`, so a manual move, an editor rename, or a
  `run_code` move into `changes/archive/` is audited before the commit exists.
- `.githooks/pre-push` runs `pnpm reviews:check --push`; a missing approval refuses the push and names
  the change, the commit, the missing tasks, and the review calls.

An owner-authorized exceptional unchanged review round refuses before its first portable approval
write unless this pre-commit staged-approval guard is selected and verifiable (`core.hooksPath`
points at the tracked hooks and the hook runs the staged audit); a fresh clone without the hook gets
the `pnpm hooks:install` remedy instead of risking an unchecked commit. A manual archive completes
pending exceptional-publication rollback for the change before moving its directory, and refuses the
move while the Git index still contains an approval from the interrupted publication. Because an
older bundle cannot read the new pending-rollback data, a downgrade must first complete recovery
under the current version and verify that no pending rollback remains before the older version
reads portable approvals.

If a hook cannot find `pnpm`, determine the range, or read the evidence, it fails closed with
`pnpm reviews:check --all` as the manual command. A hook can be skipped with `--no-verify`
(`git commit --no-verify`, `git push --no-verify`): that bypass is visible only locally and the
pre-push/CI audit still checks the committed tree, so it is a convenience, not an approval.

The CI workflow (`.github/workflows/release.yml`) runs
`pnpm reviews:check --all` on `windows-latest` with full git history and tags, so the merge and
release gate catches an archive a `--no-verify` commit or push let through. The full local check is:

```sh
pnpm reviews:check --all
```

## Known limits

- The guard recognizes the documented archive forms only; another spelling archives locally and is
  caught by the pre-commit staged audit, the push audit, or CI, not before the move.
- The hooks are local conveniences; a missing hook, `--no-verify`, or a Git client without `pnpm` on
  `PATH` relies on CI, which is the remote boundary.
- Records are process integrity, not anti-forgery: a model with filesystem access can write a
  record-shaped file, exactly as it can write a `.dsh` record. The reviewer binding and the audits
  check that the record is well formed, identifies its change and task, and names the configured
  reviewer; a hand-written accepted-provider `PASS` still passes, and the marker also accepts the
  historical `codex-subagent` name for records committed before the native Codex route. Signed
  records or CI attestation are a different threat model and are out of scope; branch protection
  and CI are the remote boundary.
- The archive gate is live only after the setup release is installed in the workspace; before that,
  `pnpm reviews:check` and the hooks are the enforcement.
- The portable audit covers committed task approvals only. It cannot see, verify, or transfer local
  integration evidence or merge state, so a fresh checkout that passes `pnpm reviews:check` still
  cannot authorize a managed merge.
- Managed merge authorization is enforced only on the engine's managed path. A plain manual merge
  outside the engine bypasses it, and CI plus the batch gate remain the remote boundary for the
  resulting revision.
