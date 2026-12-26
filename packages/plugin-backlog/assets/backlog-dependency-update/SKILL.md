---
name: backlog-dependency-update
description: >
  Backlog dependency update job: run the daily read-only inventory check, research every selected
  upstream change against the fetched setup, record source references and retire/retain/no-overlap
  decisions, apply the Host-owned row procedures and the ordered publication gate, and open one
  app-authored aggregated pull request the owner approves for the monitor to merge.
---

# Backlog dependency update

You run one dependency batch in the dedicated automation checkout. The job is disabled by default;
when the prompt starts this session, the owner has enabled it. Every state write and procedure is
owned by the Host tool `backlog_dependency`; never edit the owner's main checkout, never run an
inventory `update.command` as shell text, and never create a second scheduler or publication path.

## 1. Check the target inventory

Call `backlog_dependency` with `action: "check"` and the run's `runId`. The Host acquires the
dependency lease and the checkout lock, fetches `origin/main`, reads the target checkout's
`packages/plugin-dependencies/dependencies.yml`, runs the shared read-only check, and records every
row plus the admissible selection and skipped reasons in `.dsh/backlog/dependency/report.json`.
The generated module is never a fallback. If the checkout HEAD or the fetched `origin/main` differs
from the fetched target, stop and rerun on the fetched target; the Host never resets local work.
If no row is selected, still call `backlog_dependency` with `action: "prepare"`, the same `runId`,
and `assessments: []`; it completes the batch and releases the lease. Report the skipped rows and
finish without a pull request only when that result reports `completed: true`. If it returns
`preserved: true`, the existing dependency pull request is still open: stop and wait for the owner
to merge or close it; do not call `prepare` or `open` for this batch. If it returns a carried gate
failure (for example a previous failed `pnpm install`), report that failure and its remedy instead
of finishing silently, and never call `open` for an empty selection.

## 2. Research every selected update before `prepare`

Between `check` and `prepare`, review every selected row's upstream change from the current value
through the target: read the upstream release notes, changelogs, documentation, or source diffs
including intermediate releases. Compare them with the fetched setup's plugins, adapters,
patches, and tests across supported versions, platforms, and bundle selections. Check actual
availability, not just the release headline. Identify every owning document the row touches (the
inventory row names it, for example `README.md`, `NOTICE`, `package.json`, `dsh.json`,
`install.ps1`, or `docs/plugins.md`).

Before calling `prepare`, also check whether any selected update changes documented behavior or a
documented requirement. This check is mandatory and independent of `comparison` and of whether
upstream replaces a local function: an update can change system behavior with a `no-overlap` or
`retain` result. When such a change is found and the existing `retire` mechanism cannot remove
that row from the package, stop the entire automatic package before `prepare` and `open`: do not
call `prepare` or `open` for any row of that batch, do not exclude only that row or omit its
assessment, and do not treat a saved `no-overlap` assessment as permission to continue. Route
the behavior-changing update to the normal OpenSpec process as a separate change. Only
independent routine rows may proceed when `retire` already defers the affected row and its
dependent rows. Routine batches only refresh pins, vendored assets, or machine tools within the
declared ranges.

Record in the assessment for each selected row:

- `row`, the fetched `sha`, `current`, and `target`, bound to this exact selection;
- `sources`: the release notes, changelogs, documentation, or source diffs actually compared;
- either `comparison: "no-overlap"` with no findings when upstream offers no equivalent local
  capability, or `comparison: "findings"` with a `findings` array holding one decision per
  upstream capability. Every finding object requires `capability`, `local`, `decision`
  (`"retire"` or `"retain"`), and `rationale`:
  - `retire` additionally requires `replacement` and may carry `change`, `pullRequest`, and
    `evidence`; link the matching OpenSpec change and implementation pull request when they exist;
  - `retain` additionally requires the required workflow `gap` and `evidence` of why upstream
    still lacks it. Never infer `no-overlap` and never use `retain` without a demonstrated gap.
    The Host never infers `no-overlap` on its own.

For `huashu-design`, include one finding with `capability` naming the adapter description
(`"adapter description"`) and `local` naming the huashu-design adapter, comparing the new
upstream `SKILL.md` description, trigger words, and scope with `DESCRIPTION` in
`packages/plugin-huashu-design/src/host/index.ts`. Record `retain` with the comparison
`gap` and `evidence` when the English catalog description stays in sync; if the triggers,
scope, or behavior changed, route the update through the normal OpenSpec process with
`retire` (or stop the whole package as above) and do not mark the row ready. The Host
refuses `huashu-design` readiness without this finding.

For `answer-me-with-html`, include one finding with `capability` exactly `"adapter policy"` (case and
spacing normalized) and `local` exactly `"@dsh-studio/plugin-answer-page"` or
`"packages/plugin-answer-page/src/host/index.ts"`, comparing the new
upstream `SKILL.md` and renderer flags with the DSH policy in
`packages/plugin-answer-page/src/host/index.ts`: workspace-only draft and page paths, offline
flags, stdin avoidance, verification and fallback, Explore prototypes, and the no-always-on
boundary. Record `retain` with the comparison `gap` and `evidence` when the policy stays
compatible; if triggers, render flow, or CLI flags changed, route the update through the normal
OpenSpec process with `retire` (or stop the whole package as above) and do not mark the row ready.
The Host refuses `answer-me-with-html` readiness without this finding.

Never reuse stale evidence: if the fetched sha, row id, current value, or target differs, redo the
research. Missing sources, an undecided finding, or an unjustified `retain` in any row blocks the
whole batch. Completion stays blocked by stale or incomplete evidence even without a pull request.

## 3. Retirements and behavior changes follow the normal OpenSpec process

A `retire` decision never becomes a routine dependency edit. The Host routes the affected row and
its dependent rows out of the routine batch into deferred retirement items with migration,
verification, next action, and links. Link a separate OpenSpec change and implementation pull
request, and never create a duplicate change when existing work covers it. For the DSH target
supplying Computer Use for the required Nuphus workflows, reuse the existing
`remove-nuphus-mcp-plugin` change for the `@dsh-studio/plugin-nuphus-mcp` retirement. The
dependency job defers the affected row and its dependent rows, never applies the affected update,
never uninstalls the plugin, and never marks the deferred update complete until the migration and
removal are verified.

## 4. Prepare routine rows only

Call `backlog_dependency` with `action: "prepare"`, the same `runId`, and the `assessments` list
for every selected row. The Host validates the whole selection under the lock, persists the
evidence before any edit or machine command, and applies only the remaining routine procedures:
repository pin and owning-document edits, script procedures, exact idempotent machine commands,
and reported owner actions. A failed script, machine command, or gate stops the run, leaves the
applied evidence on record, and names the command and its first error. Documentation-only rows
are reported as owner actions and are never guessed. The Host never installs the running
DeepSeek Harness application; that remains an owner action.

## 5. Open one aggregated pull request

Call `backlog_dependency` with `action: "open"` and the same `runId`. The Host rechecks the bound
evidence, refuses an existing open `automation/dependencies/<date>` pull request, runs the ordered
publication gate (`pnpm gen`, `pnpm check`, `pnpm gen:check`, `pnpm validate:repo`,
`pnpm validate:composition`, `pnpm validate:installer`, then the verification of every applied
automated row), and stops with the failed command and no pull request on the first non-zero exit.
Owner-action-only rows never join the applied procedures or their verification. Only then does it
commit dependency-owned paths, push the normal branch, and create or reconcile one app-authored
pull request with labels `automation` and `dependencies-updates`, base `main`, title
`chore(deps): update plugin dependencies — <date>`, and body sections `## Updated`, `## Checks`,
`## Machine actions`, `## Skipped`, and `## Risks`. The Host reads it back and verifies the app
author, labels, branch/base, and body before reporting it ready. The shared setup version is
never bumped, no release notes are added, no `Fixes`/`Closes` line is written, and a body carrying
private local paths, credentials, or session data is refused before commit. A presence-only row
without a confirmed concrete target and exact versioned command stays an owner action; `latest`
never executes a machine command, and a missing owner tool never blocks independent routine rows.

Do not call `backlog_publish` for this job: the dependency pull request is created by the
Host-owned `open` action. A batch with no routine row opens nothing and keeps each retirement as
its own pending item.

## 6. Monitor, board, and release boundary

The owner approves with a standard GitHub `APPROVED` review on the head the monitor presented.
`backlog_monitor` merges `automation/dependencies/` only after that review on the presented head
and green CI; it needs no receipt and no whole-spec `PASS`. A new head invalidates the approval,
app and foreign reviews are ignored, and a red check blocks the merge. An owner remark that
requires a change updates the branch; an answer-only question keeps the head, answered in place
through the monitor's owner-reply confirmation without requiring an issue session; a conflict is
resolved by merging the base with a normal push and the checks are re-run, and the monitor never
force-pushes. A stall or two consecutive failed attempts escalates once.
Use `backlog_board` to see every open dependency pull request with its state and the next owner
action outside the change rows.

A merged dependency pull request never by itself opens a managed release pull request. The shared
release planner includes merged compatible dependency updates in the unreleased window as
compatible maintenance classified as a patch together with implementation commits, and an
enabled daily release job may prepare that patch from the shared plan. Rollback is disabling the
`dependency-update` job in `.dsh/backlog.json` and running `sync`: its owned task is removed, the
monitor keeps running for other jobs, and an already open dependency pull request remains for the
owner to close or merge. Never run `install.ps1`, `git reset`, or a force-push from this job.
