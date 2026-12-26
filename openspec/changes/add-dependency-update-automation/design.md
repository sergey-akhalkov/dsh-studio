# Design

## Context

See `proposal.md` for motivation. The current state that shapes the approach:

- `add-backlog-automation` ships the job registry, bootstrap/sync, GitHub App identity, dedicated automation
  checkout and lock, monitor, board, lease, and report state. It is in progress and its
  `backlog-automation` capability is not yet in `openspec/specs/`.
- `plugin-dependencies` ships the committed inventory (`packages/plugin-dependencies/dependencies.yml`, 23
  rows, five shapes, three update classes), the bounded read-only check, and the installed-inventory
  dashboard route. Its contract says the dashboard never mutates the machine or the repository.
- The release planner classifies merged `automation/impl/<change>` branches and the shared unreleased
  window; this change adds merged compatible dependency updates as compatible maintenance classified as
  a patch without opening a managed release pull request solely for a dependency merge.
- The monitor recognises only `automation/change/` and `automation/impl/` today
  (`packages/plugin-backlog/src/host/monitor.ts:123-135`); any other prefix is reported and never merged.
- Repository pins are exact; generated files are regenerated, never hand-edited; the release is a separate
  owner request.

## Goals / Non-Goals

**Goals:** one daily dependency job in the existing registry; every inventory row checked; one Host-owned
procedure per row; admissible-only selection; a gate-tested aggregated pull request; the existing monitor
merges it after the owner's review; no managed release pull request solely for a dependency merge; no
change to the owner's main checkout.

**Non-Goals:** a second scheduler, monitor, board, or inventory; auto-merge without the owner; a separate
OpenSpec change per routine batch; unattended installation of the running DeepSeek Harness or an OS runtime
that has no exact idempotent command; a client UI.

## Decisions

### D1. One new job kind in the existing registry

Add `dependency-update` to `JOB_KINDS` beside the existing `release` kind and one default job
`dependency-update` with skill `backlog-dependency-update`, `enabled: false`, cap 1, and rrule
`DTSTART:20260101T000000Z` + `RRULE:FREQ=DAILY`. The accepted kinds are `proposal`, `discovery`,
`implementation`, `dependency-update`, `monitor`, and `release`; every shipped default, including the
daily release job, stays accepted, and only an unknown kind is refused. The existing bootstrap creates
the one task and the existing sync edits or removes it. A second dispatcher or plugin would duplicate the
registry, checkout, lock, identity, monitor, and board. The parent change's `Job registry` requirement is
amended by this change's delta.

### D2. The Host owns one exact procedure per row

The inventory's `update.command` is documentation, not an instruction to execute. The Host keeps a procedure
table keyed by inventory row id with an exact, idempotent command, the owning document edit, the inventory
pin edit, the follow-up steps, and a verification command. A selected row without a procedure stops the run
with one remedy. This prevents running arbitrary text and keeps the owning-document changes reviewable.

The procedure groups:

| Rows | Procedure |
| --- | --- |
| `hindsight-package`, `fflate`, `mcp-client`, `yaml`, `schemastery`, `openai-codex`, `serena-agent`, `pnpm` | Edit the owning pin (and `NOTICE`, `defaults.yml`, or `packageManager` where the row owns it), edit the inventory, run `pnpm install`/`pnpm gen`/`pnpm build`. Only a row that owns a package created by `pnpm install` updates `pnpm-lock.yaml`; the PyPI `serena-agent` pin in `defaults.yml` leaves the lockfile unchanged. |
| `openspec-assets`, `openspec-cli`, `ponytail-assets` | Run the row's update script with `--version <target>`, edit the inventory and the documented CLI version where the row owns it, run `pnpm gen`/`pnpm build`. The OpenSpec updater stages and validates the complete generated asset set and provenance lock before atomically replacing the live pair, preserves user and unrelated files, and keeps the previous set on any preparation failure. `openspec-assets` and `openspec-cli` are linked: both must carry the same admissible target or neither enters the batch. |
| `huashu-design`, `answer-me-with-html` | Pin `dsh.json` and `install.ps1`, edit the inventory, re-sync the adapter description or policy, run `pnpm build`/`pnpm gen`/`pnpm validate:repo`. The answer-page row additionally requires a finding whose capability is exactly `adapter policy` and whose evidence compares the upstream skill and renderer flags with the DSH policy. |
| `codex-fork` | Run the fork README rebase procedure, update `NOTICE` and the bundled `@openai/codex` pin, run the fork tests and `pnpm build`/`pnpm gen`/`pnpm validate:repo`; a conflict stops the row. |
| `hindsight-embed` | Edit `install.ps1` `$ToolVersion` and `$ApiVersion`, edit the inventory, and report the installer command for an ordinary PowerShell; the session never runs the installer. |
| `dsh-engine`, `node` | Update the repository's supported range, the repository range floor and related manifests, linked client devDependencies, and the `dsh-engine` covers entries coherently, separate from the running application version; report the application or runtime installation for the owner. |
| `playwright` | Run a documented exact idempotent tool command installing a confirmed concrete target only when the row's procedure has one; the current presence-only row has none, so record its documented install and browser setup as an owner action, never run an unpinned install, and keep the row out of applied procedures and publication. |
| `uv`, `rtk`, `python`, `ffmpeg` | These are documentation-only rows: record the documented owner action in the report and the pull request, never run an unpinned `uv self update` or guessed installer, and never add the missing tool to the applied procedures or block publication of independent routine rows. |

A versioned machine command runs only for a confirmed source and allowed concrete target, and the command
installs exactly that researched target; when the version or exact command is unavailable, the row is a
decision or owner action instead. Presence rows never get an automatic `installed -> latest` or
`not-installed -> latest` update pair; `latest` is never a confirmed target and never executes a command,
and a missing owner tool never blocks publication of independent routine rows.

### D3. Shared read-only checker

Extract `checkInventory` from `plugin-dependencies/src/host/check.ts` so it takes an inventory and a
checkout root. The dashboard passes the installed inventory and keeps its route and behavior; the job passes
the inventory read from the fetched target tree. Both use the existing request, redirect, deadline, and
stable-first rules. The checker writes nothing.

### D4. Admissible updates only

The selection reuses the dashboard's rules: within the declared range, stable first with the marked
prerelease fallback, commit ancestry for commit rows, and the published upstream package for fork rows. A
newer stable release outside the range, a newer major, and an ambiguous comparison are reported as decisions
and never applied. For a fork row the dashboard keeps reporting the available update for any newer upstream
major; the major restriction lives only in the automation selection, which turns it into a decision without
a rebase. This keeps a nightly run from turning into an unreviewed compatibility change.

### D5. One aggregated pull request

Branch `automation/dependencies/<YYYY-MM-DD>`, app-authored, configured labels `labels.automation` and
`labels.dependencies` (defaults `automation` and `dependencies-updates`), base the fetched `origin/main`,
title `chore(deps): update plugin dependencies — <date>`. At most one open. The body has `## Updated`,
`## Checks`, `## Machine actions`, `## Skipped`, and `## Risks`. No version bump, no issue-closing reference
such as `Fixes #N` or `Closes #N` (ordinary technical prose is allowed), and no release notes. The body is
validated before commit and on read-back, and a body carrying private local paths, credentials, or session
data is refused before commit and publication. A new batch waits for the open pull request to close or merge; a
closed unmerged pull request starts a fresh batch with the latest admissible target regardless of the base
SHA while preserving pending migrations.

### D6. Publication gate

In the automation checkout, in order: `pnpm gen`, `pnpm check`, `pnpm gen:check`, `pnpm validate:repo`,
`pnpm validate:composition`, `pnpm validate:installer`, then each selected row's verification. A non-zero
exit stops the run with the command and the first error line, leaves the working tree uncommitted, and opens
no pull request. The build never runs in the owner's checkout and never while a live review runs there.

### D7. Monitor and release boundary

`pullRequestKind` adds `automation/dependencies/` as a third type. The monitor presents the head, accepts only
the owner's APPROVED review on that head after the presentation, ignores app and foreign reviews, waits for
green checks, and merges with the app token. No receipt and no whole-spec PASS are required because the
branch carries no plan. A changes-requested review or a comment that requires a code change is a remark whose
update or follow-up agent commit pushes a new head; a comment that only asks a question is answered in place
and keeps the current head, through the original issue session when the pull request carries an issue
binding and through the monitor's app reply-confirmation flow for a standalone dependency pull request. A
conflict is a base merge with a normal push; a stall or repeated failure escalates once. A refreshed
dependency head is revalidated under the checkout lock against the intact saved procedures, assessments, and
base revision and bound as the confirmed head before presentation and merge through a report write
authorized by the monitor's live lease attempt and compare-and-set under that lease's state lock, recording
the writing owner and attempt; a changed comparison or drifted pin requires fresh research, and new-head
approval is required. The shared
release planner includes merged compatible dependency updates in the unreleased window as compatible
maintenance classified as a patch together with implementation commits, while no managed release pull
request opens solely because a dependency pull request merged; an enabled scheduled release job may prepare
the patch from the shared plan.

### D8. Schedule, state, and board

The default rrule is `DTSTART:20260101T000000Z` + `RRULE:FREQ=DAILY` (`03:00` Europe/Moscow), ahead of the
nightly 02:00Z/02:30Z/03:30Z/05:00Z/06:15Z jobs. The periodic monitor also runs at 00:00Z every 30 minutes, so
its tick coincides with the dependency run; the existing checkout lock serializes the two and neither
schedule changes the other's registry entry. The run keeps its lease, target SHA, selected and skipped rows, applied
edits, gate results, report, and pull-request number in `.dsh/backlog/dependency/`. The board lists each open
dependency pull request with its state and next owner action. The owner's main checkout and index stay
untouched.

### D9. Sequencing with the parent change

The `backlog-automation` delta in this change is MODIFIED and its target spec does not exist until
`add-backlog-automation` syncs. The change can be planned, validated, and implemented now; the delta sync and
archive wait for the parent. The new capability's requirements are self-contained so the implementation does
not need the parent's sync to start.

### D10. Compare upstream capabilities before running row procedures

A second implementation adds another installation path, configuration, tests and failure modes. Both
paths can drift as upstream changes. When the target covers our required workflows, retire the local
implementation. Where a supported workflow still needs a local adapter, keep only the part that fills
the demonstrated gap.

After D4 selection, `backlog-dependency-update` reviews the changes from the current value through the
target, including intermediate releases. It compares release notes, changelogs, documentation or source
diffs with the fetched setup's plugins, skills, patches and tests. Check actual availability across
supported versions, platforms and bundle selections. The row owner identifies where to edit a pin.
A replacement can affect any plugin. D3 stays read-only and D2 keeps one procedure per row.

`check` returns the selection. The skill supplies its comparisons to `prepare`. Before any edit or machine
command the Host saves the report in D8 state and validates the whole selection under the existing lock.
Each record binds the fetched SHA, row id, current value and target to the sources and comparison.
Record `no-overlap` explicitly or list each upstream capability, local implementation, `retire` or `retain`
decision and rationale. Retention needs evidence of the unmet requirement. An incomplete report stops
the batch with the row and the missing evidence. Resume reuses only matching records.

A `retire` decision moves the affected update and any rows that depend on the migration out of the
routine batch. Record a separate prerequisite with the migration, acceptance check, next action and
links to the matching OpenSpec change and implementation pull request as they become available. Reuse
existing work. If the replacement requires the new pin, deliver the pin and migration together through
that change. Verify the replacement workflow and removal of the duplicate before closing the update.
For example, when DSH Computer Use covers the required desktop workflows, link `dsh-engine` to
`remove-nuphus-mcp-plugin` for `@dsh-studio/plugin-nuphus-mcp`. The dependency job never uninstalls Nuphus.

Only independent routine rows proceed. A behavior-changing update that the existing `retire` mechanism
cannot remove stops the whole automatic package before `prepare` and `open` and follows the normal OpenSpec
process. Before a machine action, its exact version target is bound to the fetched selection; a changed
target or an unavailable exact command is refused or reported as an owner action. D5 summarizes decisions in `## Updated` or `## Machine actions`,
lists deferred rows in `## Skipped` and gives each retirement its own blocking item in `## Risks`.
If no routine rows remain, the report carries the same agenda without opening a pull request.
`open` and the monitor recheck the assessment against the proposed updates before publication and merge.
A changed comparison requires fresh research. Successful completion uses the same check even without a PR.
Owner approval and green command checks cannot substitute for a decision.

### D11. Checkout boundary, one lease, and compare-and-set report

Every `backlog_dependency` action verifies that the working root matches the automation checkout recorded by
the `backlog_admin` bootstrap before it takes a lease, mints a token, or writes. One lease covers the batch:
`check` keeps it, `prepare` keeps it until completion or an explicit terminal refusal, and `open` releases
it only when the batch is consumed or refused. A competing run is refused while the lease is live; an
expired lease is reconciled and its handoff journaled before a new owner writes. The report records the
owning `(job, runId)` pair and the acquisition attempt that wrote it, and every action derives its report
writes under its live attempt, including `open` taking over a prepared batch.

The report write holds the lease's state lock while it re-reads the exact lease attempt and performs a
compare-and-set on the stored report. An expired attempt therefore cannot write after a takeover acquired
the lease, and a newer owner's report is never lost to an in-flight earlier write. The shared journal records
the batch confirmed, expired, and consumed facts; `open` journals an expired handoff before its first write.
The monitor's confirmed-head binding is the same kind of report write: it requires the writer's active lease
owner and attempt, holds that lease's state lock around the ownership check and report compare-and-set,
records its own owning pair and attempt, and reads the stored head and intact evidence back before reporting
success. A binding without that authority is refused and the saved report is preserved.

### D12. Re-check continuity and publication guards

A re-check reconciles the previous report against the fetched tree instead of reconstructing state from row
shapes. An applied procedure survives while its recorded literals and file digests remain in the working
tree; its assessment survives only while it still binds the fetched SHA, row, current value, and target; a
deferred retirement survives while its inventory row exists; and gate, machine-action, and owner-action
records survive only under the same revision with intact applied procedures. Drift invalidates the affected
procedure and evidence and blocks `prepare` and `open` until the tree is restored or checked again. A fresh
assessment cannot re-decide an already applied row. `open` refuses a row recorded as both applied and
deferred, a failed or missing gate result, and stale or missing evidence. An already-open dependency pull
request is found by the `automation/dependencies/` branch prefix, never by the configurable label.

## Risk posture

- **Deployment model.** The job runs from the dedicated automation checkout on the scheduler machine under
  the registry's disabled-by-default entry; the owner's main checkout and index are never written.
- **Trust boundaries.** Inventory pins, upstream release text, and assessment findings are untrusted data.
  The Host executes only its own argv-bound procedures and gate commands, never inventory `update.command`
  text, and the GitHub App token is minted per run and never written to tracked files.
- **Permitted machine changes.** Only documented exact idempotent commands for confirmed targets run; the
  running Harness, Node runtime, documentation-only tools, and the PowerShell installer remain owner actions.
- **Data loss and disclosure.** A batch never resets local work, force-pushes, or clears the Harness home,
  and never deletes user or unrelated files; generated-output regeneration stages and validates the complete
  generated set before atomically replacing the previous set, which it preserves on any preparation failure,
  and a failed gate leaves edits uncommitted and report evidence on disk. No private paths, credentials, or
  session data are published to the pull request or branch; the publication check refuses a body carrying
  them.
- **P1 budget.** Non-blocking P1 findings are deferred to the archived change's `issues.md`; reproduced P0
  and conformance gaps are repaired before archive.

## Risks / Trade-offs

- One incompatible dependency blocks the aggregated batch → the run stops and names the row; isolating a
  failed row is a later refinement.
- The fork rebase can lose local patches → the fork procedure runs the fork tests and stops on a conflict.
- A machine command can leave the scheduler machine mixed → only exact idempotent commands run, the result is
  recorded, and a row with only a documentation link is reported rather than guessed.
- The parent change's sync is a prerequisite → the new capability can be implemented first; the delta sync
  and archive are ordered after it.
- The monitor merge widens the automation's public write surface → it needs the owner's APPROVED review on
  the presented head and green checks, and it never force-pushes.
- A nightly global install can surprise the owner → the job ships disabled, the owner enables it, and every
  machine action appears in the report and the pull-request body.

## Migration Plan

Ship the bundle with the job disabled. The owner enables it, creates the configured `labels.dependencies` label (default `dependencies-updates`), and
runs `backlog_admin` with `action: "sync"` from the main checkout; the task is created from the registry. The
first run checks the full inventory and opens nothing when no admissible update exists. Rollback is disabling
the job and running the sync; the open pull request remains for the owner to close. The parent change's
archive and sync happen independently; this change's `backlog-automation` delta is synced after it.

## Open Questions

None that change the specs, the approach, or the task breakdown. The exact command for a machine row that
offers only a documentation link is an implementation detail of its procedure and is reported, not guessed.
