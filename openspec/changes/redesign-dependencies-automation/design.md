# Design

## Context

`plugin-dependencies` is a read-only inventory and right-sidebar handoff. The shared `automationPlacement` service in `plugin-remote-agents` now provides local leader-only marks and one shared `agent/pre-step` filter, but it does not provide cluster-wide task/config replication, run claims, or suppression reasons. DSH Schedule handles local delivery and history, and `workspaceRegistry.list()` enumerates only local Workspaces. The approved behavior is in `proposal.md` and the delta specs; this document records how the pieces fit.

## Goals / Non-Goals

**Goals:**

- Deliver weekly dependency-update PRs and replacement-idea issues from local repository tasks without a dashboard or setup-specific inventory.
- Use the existing Schedule and `automationPlacement` services for timing and leader-only admission; use ordinary local Schedule tasks when no cluster is configured.
- Keep results repository-independent: no GitHub App, workflow, CI/CD, secret, or per-repository integration is added by Dependencies.
- Record skipped occurrences with their observed cause and escalate operational misses without catching up the missed maintenance run.

**Non-Goals:**

- No own Raft, leader election, lease, pre-step parser/filter, or cluster task replication.
- No automatic merge, release, or publication of the plugin itself.
- No global replacement of Renovate or Dependabot; they remain optional existing helpers in a repository.
- No cross-PC workspace selection or configuration replication supplied by `automationPlacement`.

## Decisions

### D1. Schedule plus placement, not a new scheduler

Dependencies injects the stock `schedule` service and the optional `automationPlacement` service. In a configured cluster each selected repository has a local task created by `automationPlacement.createLeaderTask` with `target.kind: "new"` and the local Workspace id. On a machine with no configured cluster it creates an ordinary local Schedule task with the same target and prompt. A configured cluster with an unavailable placement service is a blocked state, never an ordinary all-PC fallback. This keeps the existing shared filter authoritative and avoids a second leader check or message parser in Dependencies.

The placement service remains local-mark only. A PC that may become leader needs its own local task/mark and local Workspace/settings. Auto-checkout covers a missing checkout of an existing local task, not a missing task or a repo absent from local settings.

### D2. Shared service additions are narrow

Add to `automationPlacement`:

- a read-only capability query for whether Remote agents has a configured cluster;
- a subscription/read API for structured suppression observations: local task id, Schedule message/occurrence metadata when available, and the leadership/quorum snapshot that explains suppression.

Both are Host-side additions to `plugin-remote-agents`; Schedule message parsing stays there. Consumers read these observations instead of registering their own `agent/pre-step` listener. Observer failure or absence must not alter the existing suppression decision or Schedule state.

### D3. Local settings and task ownership

The settings page registers through `plugins.row.config` and uses `configForms` to read/write the Dependencies profile entry. It lists Git repositories found through `ctx.workspaceRegistry` only; non-Git directories are shown disabled and remote Workspaces are excluded. Default selection is every local Git repository; after the first save the explicit list is stored. Default timing is weekly, Monday 09:00 in the PC time zone, with weekday, time, and IANA zone editable.

Task bindings live in a plugin state file per profile/task logical id. The Host reconciles one local task per logical repository task: create through the selected placement mode, update prompt/timing on settings change, pause on cluster placement loss, remove when deselected, and never duplicate on restart. Task prompts are generated from a packaged Markdown asset so version policy, closed-PR handling, checkout preparation, PR/issue deduplication, and forbidden actions are reviewable in one file.

### D4. Run journal, missed occurrences, and escalation

Dependencies keeps a local maintenance journal under its profile state directory. A logical occurrence is identified by repository identity, schedule revision, and scheduled UTC instant; local Schedule ids are not shared keys. The journal records expected, started, completed, skipped, failed, and unknown states.

Schedule's default behavior of delivering the latest missed occurrence is not a catch-up mechanism for this plugin: delivery outside a 15-minute acceptance window closes that occurrence as skipped without starting maintenance. Suppression observations from `automationPlacement` distinguish normal follower suppression (an active leader exists) from a missing leader or quorum. When every Host was off, the cause is recorded as unknown rather than invented.

For missed global occurrences, the Host records a durable incident and a pending bug-escalation intent. It does not call a forge directly. A small model-facing `dependencies_incidents` tool lets the next successful maintenance session list open incidents and report the result URL after creating or updating one `bug` issue in `dsh-studio` for plugin/runtime failures. The tool deduplicates by incident key and marks only the escalation delivered; it never relaunches the missed maintenance occurrence. The prompt requires the session to handle pending incidents even when no dependency update exists.

### D5. Prompt-owned repository work

All repository work is performed by the scheduled session with the user's local git and available forge tools. The packaged prompt requires:

- fresh base branch and isolated checkout/worktree; never overwrite dirty work;
- manifest/lockfile discovery and environment-appropriate update commands, not a setup-only inventory or arbitrary `update.command` execution;
- stable updates including major; RC only for `@deepseek-ai/dsh-*` and the DSH runtime; no alpha/beta/nightly elsewhere unless project policy narrows or allows;
- actual dependency-update PRs with required code adaptation and project checks; an existing Renovate/Dependabot PR is continued rather than duplicated; no PR when there is no change;
- issues with the `dependencies` label for concrete replacement ideas, including files, upstream coverage, remaining gaps, cost, and acceptance criteria; no automatic removal of the bespoke implementation;
- open PRs are continued preserving human changes; closed PRs are read from their discussion/reviews: no reason means retry next weekly pass, a reason means adjust the next attempt, a read failure means uncertainty;
- stable publication keys for PRs (repository, target branch, dependency group/versions) and issues (repository, capability, proposed replacement), search existing records, record a publication intent before writing, and reconcile after an uncertain network result;
- no merge, auto-merge, release, or tag publication.

### D6. Settings UX and approved prototype

The interface follows the house Plugins page configuration pattern with one explicit form: repository checklist, weekly frequency selector, and one primary Save action; no dashboard or right-sidebar surface. Three complete directions were shown during exploration: A native plugin form (recommended), B schedule-summary dashboard-style form, and C compact per-repo rows. The user selected the native form direction and approved the final policy pass.

Approved reference: [design/approved/index.html](design/approved/index.html) with preview [design/approved/preview.png](design/approved/preview.png). The prototype is illustrative synthetic data; settings states to implement are first-run empty, all local repos selected, explicit subset, non-Git disabled, saving, saved, placement unavailable, and cluster-configured leader-only explanation.

### D7. Repository cleanup and forge independence

Delete the old `plugin-dependencies` Host/Client dashboard, inventory, checks, routes, handoff, `dependencies.yml`, tests/fixtures, and the dependency-inventory generator/validator integration. Keep independent `validate:repo` invariants for engines, installer, provenance, and manifest consistency.

The implementation adds no `.github` workflow, GitHub App onboarding, secrets, branch protection, or repository-specific configuration. At runtime the session uses the user's local git and whatever forge CLI/credentials are available; if none can publish, it records the blocker and leaves the local result without claiming success.

## Risks / Trade-offs

- `automationPlacement` is best-effort and does not guarantee exactly-once or cancel a started step → keep stable publication keys, existing-result search, intent journal, and forge reconciliation; never claim strict uniqueness.
- Disabling Remote agents removes the filter → Dependencies pauses owned tasks when the service is lost and never creates new cluster tasks without it; pending reminders delivered before the pause remain a documented residual risk.
- Marks/tasks/config are local → leader-only coverage requires a local task on every PC that may become leader; auto-checkout only prepares a checkout for an existing task.
- `new` creates a blank target session on every PC each week while followers suppress the model step → use `new` for fresh leader context and document the dormant-session cost; `new_once` is an available trade-off.
- Schedule receipts advance even when a reminder is suppressed → use the Dependencies journal, not Schedule receipts alone, for maintenance outcomes and escalation.
- The suppression/capability additions are not in the currently shipped placement API → implement and test them in `plugin-remote-agents` as part of this change before Dependencies relies on them.
- Local-only settings can differ per PC → document this and require local tasks/settings on each candidate leader; do not silently copy tasks or create all-PC tasks.

## Migration Plan

Ship the redesigned bundle with the existing Dependencies row; no external service migration is required. Remove old dashboard files and inventory scripts in the same change so no route/tab remains. Existing users select local repositories in the new settings form and receive local tasks; cluster users enable Remote agents and configure tasks on each candidate-leader PC. Rollback is restoring the previous package version; the new local journal/state files are additive and can remain unused.

## Open Questions

- Exact set of DSH packages included by "DSH entities" beyond `@deepseek-ai/dsh-*` and the runtime; default is the stated pattern.
- Supported forge/ecosystem discovery breadth beyond git plus available local forge tools; the session reports unsupported or blocked hosts instead of guessing.
- Whether future shared coordination should add cross-node occurrence claims and controlled publication; outside this change, which keeps result deduplication in Dependencies.
