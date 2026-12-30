# @dsh-studio/plugin-dependencies

Weekly maintenance of your own local repositories. Configure it in Settings → Plugins →
Dependencies; there is no dashboard, right-sidebar tab, or composer handoff.

## Settings

- Pick Git repositories from **local** Workspaces only; non-Git directories are disabled and
  remote Workspaces never appear. Every local Git repository is selected on first run; after the
  first save your explicit list is used and new Workspaces are not enabled automatically.
- Frequency: weekly (default), every two weeks, or monthly. Every run is Monday 09:00 in the
  executing PC's local time; the page shows the next run. Settings are local to each PC, and each
  PC that may execute work needs its own settings and local task.

## What a run does

- Creates real dependency-update pull requests with the required code adaptation, lockfile and
  generated-output updates, and the repository's checks; no empty PR when nothing changed.
- In every run, also performs a dedicated review of the repository's own code (not just dependency
  manifests) for bespoke implementations replaceable by mature, living third-party libraries or
  tools: development and releases within the last 12 months, multiple active contributors,
  responsive issues/PRs, documented tested APIs with release/security policy, and established
  real-world adoption. Stars alone are a weak signal; archived, dormant, single-maintainer hobby,
  or years-stale projects are rejected. Files dated evidence-backed issues with the `dependencies`
  label, without removing the bespoke code; when no credible candidate is found it records that
  conclusion and opens no issue.
- Continues open update PRs while preserving human changes, handles closed PRs by their stated
  closure reason, and reuses an existing Renovate/Dependabot PR instead of duplicating it.
- Never merges, enables auto-merge, publishes releases, or tags.

Version policy: stable updates are allowed, including major versions. Release candidates are
allowed only for `@deepseek-ai/dsh-*` packages and the DSH runtime; other prereleases are not
selected automatically. A repository's own policy may only narrow these rules.

## Scheduling and placement

- Standalone: ordinary local Schedule tasks, one per selected repository.
- Remote agents cluster configured: tasks are created as leader-only through the shared
  `automationPlacement` service, and only the active leader runs maintenance. If the placement
  service is unavailable or setup state is unknown, owned tasks are paused instead of running
  everywhere. After a cluster is removed, tasks stay paused until you confirm standalone mode.
  The setup state is read from the active placement service's state directory or the Remote
  agents row's `stateDir` setting (default `<DSH_HOME>/remote-agents`). A temporary Workspace,
  registry, or Git probe failure keeps existing selections and owned tasks instead of deleting them.

Each run starts with a small bootstrap prompt that only calls `dependencies_admit`. The Host
derives the occurrence itself, records it, and returns the full maintenance instructions only
after admission; late scheduled runs outside the window are refused and never catch up. An
explicit manual Run now starts maintenance immediately as a separate manual occurrence without
moving or consuming the next scheduled occurrence.
`dependencies_finish` records the outcome. The local journal allows at most one admitted start per
occurrence on that PC; across PCs duplicate external effects are reconciled through stable keys and
forge search, without a cluster-wide single-start guarantee.

## Missed runs and escalations

A proven standalone miss (the Host was running and the occurrence window passed without a start)
queues a durable escalation. Cluster-local no-leader, no-quorum, or follower observations are kept
as local evidence and never auto-escalated; you can confirm a missed cluster occurrence through
`dependencies_incidents`. Any session can handle pending escalations, which stay visible in the
plugin settings; handling only publishes a `bug`-labeled issue in `dsh-studio` and never reruns the
missed maintenance.

## Requirements and forge access

Uses your local git and whatever forge CLI or credentials you already have. Dependencies requires
no GitHub App, GitHub Actions/CI workflow, secret, or repository-specific GitHub setting. If
access is missing, the run keeps its local result and reports the blocker.

## Removed legacy dashboard

The read-only inventory dashboard, right-sidebar tab, list route, composer handoff,
`dependencies.yml`, and the generated inventory validation (`scripts/lib/dependencies.ts`) are
removed. Repository validation still checks engines, installer, provenance, and manifest
consistency.
