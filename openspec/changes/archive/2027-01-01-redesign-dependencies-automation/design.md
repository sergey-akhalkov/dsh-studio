# Design

## Context

`plugin-dependencies` is a read-only inventory and right-sidebar handoff. The shared `automationPlacement` service in `plugin-remote-agents` now provides local leader-only marks and one shared `agent/pre-step` filter, but it does not provide cluster-wide task/config replication, run admission, or suppression reasons. DSH Schedule handles local delivery and history, and `workspaceRegistry.list()` enumerates only local Workspaces. The approved behavior is in `proposal.md` and the delta specs; this document records how the pieces fit.

## Goals / Non-Goals

**Goals:**

- Deliver weekly dependency-update PRs and replacement-idea issues from local repository tasks without a dashboard or setup-specific inventory.
- Use the existing Schedule and `automationPlacement` services for timing and leader-only admission; use ordinary local Schedule tasks when no cluster is configured.
- Keep results repository-independent: no GitHub App, workflow, CI/CD, secret, or per-repository integration is added by Dependencies.
- Gate every maintenance run through deterministic admission, record skipped occurrences honestly, and escalate proven misses without catching up the missed maintenance run.

**Non-Goals:**

- No own Raft, leader election, lease, pre-step parser/filter, or cluster task replication.
- No automatic merge, release, or publication of the plugin itself.
- No global replacement of Renovate or Dependabot; they remain optional existing helpers in a repository.
- No cross-PC workspace selection or configuration replication supplied by `automationPlacement`.

## Decisions

### D1. Durable placement mode, then Schedule

Dependencies reads cluster setup state through a shared schema/reader in `@dsh-studio/mesh-core` that does not require the Remote agents row to be active. The durable record lives in the documented profile-level Remote agents state directory (`stateDir`, default `<DSH_HOME>/remote-agents`) next to `cluster.json` and `identity.json`. Dependencies resolves that directory from the active `automationPlacement` service, otherwise its explicit `remoteAgentsStateDir` override, otherwise the `dsh-studio-remote-agents` Loader row configuration, and only then the default. Remote agents writes it atomically on configure, disable, and reset; disable and reset retain that the machine was previously configured. The reader returns `configured`, `unconfigured` (with `previouslyConfigured`), or `unknown`. For existing configured machines without the new record, valid `cluster.json` (`setupEnabled: true`) plus `identity.json` derives `configured`; missing cluster state derives fresh `unconfigured`; unreadable, corrupt, or inconsistent state derives `unknown`.

- `configured` + placement service available: create each owned task through `automationPlacement.createLeaderTask` with `target.kind: "new"` and the local Workspace id.
- `configured` + placement service unavailable: blocked state; pause owned tasks; never create an ordinary all-PC fallback.
- fresh `unconfigured`: create ordinary local Schedule tasks with the same target and bootstrap prompt; the same maintenance admission and policy apply.
- `unknown`: fail closed; pause owned tasks and create none.
- `unconfigured` + `previouslyConfigured`: pause owned tasks; create ordinary local tasks only after the owner explicitly confirms standalone mode in settings. The confirmation is bound to the observed removal (cluster identity/status record) and does not carry over to a later configured-then-removed cycle.

The placement service remains local-mark only. A PC that may become leader needs its own local task/mark and local Workspace/settings. Auto-checkout covers a missing checkout of an existing local task, not a missing task or a repo absent from local settings.

### D2. Shared service additions are narrow

Add to `@dsh-studio/mesh-core` and `automationPlacement`:

- the durable cluster setup status record schema and a synchronous/async reader usable without plugin activation, as described in D1;
- a read API with retained, replayable, acknowledgeable structured suppression observations: local task id, Schedule message/occurrence metadata when the shared parser has it, and the leadership/quorum snapshot (`active-leader`, `non-leader-with-active-leader`, `no-active-leader`, `no-quorum`, or unknown cause).

Both are Host-side additions to `plugin-remote-agents` and `mesh-core`; Schedule message parsing stays inside the shared placement service. Consumers read these observations instead of registering their own `agent/pre-step` listener. Observer failure or absence must not alter the existing suppression decision or Schedule state.

### D3. Local settings and task ownership

The settings page registers through `plugins.row.config` and uses `configForms` to read/write the Dependencies profile entry. It lists Git repositories found through `ctx.workspaceRegistry` only; non-Git directories are shown disabled and remote Workspaces are excluded. Default selection is every local Git repository; after the first save the explicit list is stored. Frequency choices are weekly (default), every two weeks, and monthly. Every schedule runs Monday 09:00 in the executing PC's local time zone; the settings page shows the frequency and computed next run time, with no editable weekday, time, or time-zone fields.

The Host owns the only Dependencies HTTP route: a read-only status snapshot for the settings page (`GET api/plugins/dsh-studio-dependencies/status`) returning local Workspace repositories, placement status/mode, whether standalone confirmation is required, the computed next run time, and pending escalations. It is not the removed inventory list route and exposes no repository contents or secrets. The settings page stores selection, frequency, and any standalone confirmation through `configForms`; the Host validates and reconciles.

Task bindings live in a plugin state file per profile and logical task key; local Schedule ids stay local. The Host reconciles one local task per logical repository task: create through the selected placement mode, update timing on settings change, pause on placement loss/confirmation requirement, remove when deselected, and never duplicate on restart. A repository probe distinguishes a proven non-Git directory from a transiently unavailable checkout or an unreadable Workspace registry; transient failures keep existing bindings and tasks intact and never prune them, while only explicit deselection, Workspace removal, or a confirmed repository identity change removes an owned task. Each owned task prompt is only a packaged bootstrap asset instructing the session to call `dependencies_admit`; the full policy prompt is a packaged asset loaded by the Host and returned only after admission. Disable/removal pauses or removes all owned tasks, leaves user-owned tasks and data untouched, and queued bootstrap deliveries fail closed because the Host tool is gone.

### D4. Admission, journal, missed evidence, and escalation

Dependencies keeps a local maintenance journal under its profile state directory. A run occurrence is keyed by the logical repository task and its scheduled UTC instant, with the schedule revision recorded; local Schedule ids are not shared keys. The journal atomically records expected, started, completed, skipped, failed, and outcome-unknown states.

The owned task prompt contains no maintenance instructions. On delivery, the session calls `dependencies_admit`; the Host derives the logical task and candidate occurrence from its stored binding, schedule rule, and authoritative session/delivery metadata, never from occurrence values supplied by the model, and refuses when it cannot identify exactly one owned task occurrence. A delivery matching the binding rule is a scheduled occurrence; a delivery matching no scheduled occurrence is an explicit manual Run now. Admission checks placement authorization (configured clusters require the leader-only binding, an active placement service, and active leader/quorum; fresh or confirmed standalone allows local execution; unknown/unconfirmed blocks), enforces the 15-minute admission window, and rejects an already started or completed occurrence. On success it atomically records `started` before returning the full maintenance prompt with the occurrence key. Manual runs use a distinct `trigger: "manual"` occurrence key and never consume, move, satisfy, skip, or escalate a scheduled occurrence; they are not catch-up. A late scheduled delivery, including a missed occurrence delivered by Schedule after restart, is recorded `skipped` with reason `late-delivery` and receives no maintenance instructions.

`dependencies_finish` records the final result (`completed`, `failed`, `blocked`, or `skipped` with cause) plus PR/issue links and blocker details. If a session ends after `started` without `dependencies_finish`, reconciliation records outcome `unknown`; that local occurrence is never retried as catch-up on that PC. Single-start refusal is guaranteed only by that PC's local journal: placement cannot stop a started step or revoke a losing leader, so two PCs may admit the same occurrence after a leader change or partition. Both local starts are recorded, and duplicate external effects are reduced by publication keys and forge reconciliation; no cluster-wide single-start guarantee is claimed.

Missed-occurrence escalation follows honest per-PC evidence:

- Standalone (fresh or owner-confirmed) has one executor, this PC. If the Host was running while a scheduled occurrence passed its acceptance window without an admission start, it is a proven local miss and queues bug escalation. If the Host was not running for the whole window, it is recorded skipped with reason `host-offline` and is not a plugin bug. Insufficient runtime evidence records `unknown`.
- In a configured cluster, local observations never automatically prove a global miss. No-active-leader/no-quorum suppression, a PC's window passing without a local start, and follower suppression are recorded as local suppression or `unknown` with the observed cause, retained and visible, and not auto-escalated. An isolated node can see no quorum while the majority executes; a leader can lose authority to another PC that starts inside the window; quorum restored inside the window allows a new leader to run. None of these may create a false global bug.
- The owner can review retained local observations and confirm a missed cluster occurrence through `dependencies_incidents`; that owner-confirmed occurrence enters the durable escalation queue keyed by the incident key.
- Absence of a local result, unreadable external results, or all machines being off is recorded as `unknown` with the best available reason and is not escalated automatically.
- The incident key is the logical task key plus the scheduled UTC instant, so local observations from different PCs converge; the schedule revision is recorded as context.

A proven miss writes a durable escalation record and pending publication intent before any external write. `dependencies_incidents` is a Host tool usable from any session to list pending incidents, obtain packaged escalation instructions, and record publication results, blocker details, or owner dismissal. The settings page shows pending escalations and issue URLs, so handling does not depend on a later maintenance run. An agent session with the user's local forge access publishes a `bug`-labeled issue in `dsh-studio` for plugin/runtime failures; the Host never calls a forge directly. Publication is best-effort: concurrent publishers can create duplicates, so reconciliation searches by incident key and reuses/updates an existing issue; the plugin does not promise strict at-most-one issue across nodes. Retries only deliver the escalation and never restart the missed occurrence. If forge access is unavailable, the record stays pending and visible.

### D5. Prompt-owned repository work

All repository work is performed by the scheduled session with the user's local git and available forge tools. The packaged prompt requires:

- fresh base branch and isolated checkout/worktree; never overwrite dirty work; auto-prepare a missing checkout on a new leader by cloning/fetching into an allowed local directory when local credentials allow, using an isolated working copy and verifying the session cwd, or report a specific blocker;
- manifest/lockfile discovery and environment-appropriate update commands, not a setup-only inventory or arbitrary `update.command` execution;
- stable updates including major; RC only for `@deepseek-ai/dsh-*` and the DSH runtime; no alpha/beta/nightly elsewhere; explicit project policy may only narrow these rules;
- actual dependency-update PRs with required code adaptation and project checks; an existing Renovate/Dependabot PR is continued rather than duplicated; no PR when there is no change;
- in every maintenance run, a dedicated replacement review of the repository's own code (not only dependency manifests) for concrete bespoke implementations replaceable by an external third-party library, framework, or tool; only mature, living alternatives with current dated evidence (development and releases within the last 12 months, contributions from multiple active people, recent issue/PR activity and responsiveness, documented tested APIs with release/security policy, established real-world adoption) are eligible, and stars alone are explicitly a weak signal that cannot compensate for stale releases or abandoned maintenance; archived, dormant, unmaintained, single-maintainer hobby, or years-stale projects are rejected; evidence-backed issues with the `dependencies` label include affected files, proposed alternative and dated maintenance/adoption evidence, upstream coverage, remaining gaps, cost, and acceptance criteria; record the no-candidate conclusion without an empty issue; no automatic removal of the bespoke implementation;
- open PRs are continued preserving human changes; closed PRs are read from their discussion/reviews: no reason means retry next weekly pass even without newer versions, a reason means adjust the next attempt, a read failure means uncertainty; closure constraints persist under a stable repository/update key across leader changes;
- stable publication keys for PRs (repository, target branch, dependency group/versions) and issues (repository, capability, proposed replacement), search existing open and closed records, record a publication intent before writing, reconcile after an uncertain network result, and never claim strict uniqueness under concurrent attempts;
- no merge, auto-merge, release, or tag publication; no GitHub App, workflow, CI/CD setup, secret, or repository-specific GitHub configuration is required; use available local forge tools/credentials and report blockers.

### D6. Settings UX and approved prototype

The interface follows the house Plugins page configuration pattern with one explicit form: repository checklist, frequency selector, and one primary Save action; no dashboard or right-sidebar surface. Three complete directions were shown during exploration: A native plugin form (recommended), B schedule-summary dashboard-style form, and C compact per-repo rows. The owner selected direction A and approved the recommended design and policies, including the final correction that Dependencies itself creates PRs (existing Renovate/Dependabot are reused only when already configured), only local Workspaces are listed, the next run is shown in local PC time, and settings are configured separately on each PC with a local task copy on each PC that may become leader.

Approved reference: [design/approved/index.html](design/approved/index.html) with preview [design/approved/preview.png](design/approved/preview.png). The prototype is illustrative synthetic data; settings states to implement are first-run loading/empty, all local repos selected, explicit subset, non-Git disabled, saving, saved with next-run time, error, placement unavailable/unknown, removed-cluster standalone confirmation, and pending escalations.

### D7. Repository cleanup and forge independence

Delete the old `plugin-dependencies` Host/Client dashboard, inventory, checks, routes, handoff, `dependencies.yml`, tests/fixtures, and the dependency-inventory generator/validator integration. Keep independent `validate:repo` invariants for engines, installer, provenance, and manifest consistency.

The implementation adds no `.github` workflow, GitHub App onboarding, secrets, branch protection, or repository-specific configuration. At runtime the session uses the user's local git and whatever forge CLI/credentials are available; if none can publish, it records the blocker and leaves the local result without claiming success.

## Risks / Trade-offs

- `automationPlacement` is best-effort and does not guarantee exactly-once or cancel a started step → admission rejects repeat starts, stable publication keys and forge reconciliation reduce duplicates, but strict uniqueness is never claimed.
- Disabling Remote agents removes the filter → durable `configured` status keeps owned tasks paused and admission refuses maintenance when the service is absent; queued bootstrap deliveries can still create empty sessions but cannot start repository work.
- Marks/tasks/config are local → leader-only coverage requires a local task on every PC that may become leader; auto-checkout only prepares a checkout for an existing task.
- `new` creates a blank target session on every PC each week while followers suppress the model step → use `new` for fresh leader context and document the dormant-session cost; `new_once` is an available trade-off.
- Schedule receipts advance even when a reminder is suppressed → use the Dependencies journal and admission/finish tools, not Schedule receipts alone, for maintenance outcomes and escalation.
- Per-PC journals and observations cannot prove a global cluster miss → cluster observations stay local/unknown without false automatic escalation; standalone misses are proven locally, and the owner can confirm a cluster miss through `dependencies_incidents`.
- Placement cannot stop an already started step or revoke a losing leader → single-start refusal is guaranteed only per PC; cross-PC concurrent starts are reconciled through publication keys and forge search without strict uniqueness.
- Escalation publication runs through a user session with local forge access → if no session runs or credentials are missing, the pending record stays visible in `dependencies_incidents` and settings; the Host has no background forge client.
- The durable status reader, admission tools, and observation API are not in the currently shipped placement API → implement and test them in `mesh-core` and `plugin-remote-agents` as part of this change before Dependencies relies on them.
- Local-only settings can differ per PC → require local tasks/settings on each candidate leader; do not silently copy tasks or create all-PC tasks.
- Removal confirmation can keep a machine paused after cluster removal → intentional fail-closed behavior until the owner chooses standalone mode.

## Migration Plan

Ship the redesigned bundle with the existing Dependencies row; no external service migration is required. Remove old dashboard files and inventory scripts in the same change so no route/tab remains. Existing users select local repositories in the new settings form and receive local tasks; cluster users enable Remote agents and configure tasks on each candidate-leader PC. Existing configured clusters without the durable status record derive `configured` from `cluster.json` and `identity.json`.

Before rolling back to a previous Dependencies version, the operator MUST first disable or remove the redesigned plugin while it is still installed, so its lifecycle hook stops future maintenance deliveries: disabling the row pauses every owned Schedule task, while removing the plugin bundle deletes every owned task. For rollback to a version that cannot manage paused tasks, remove the plugin bundle (not merely disable the row) and verify no Dependencies-owned local task remains; then restore the previous package version. Do not delete user-owned Schedule tasks, sessions, repository files, PRs, or issues. Already queued bootstrap deliveries cannot start maintenance once the tools are gone, and pending escalation intents stay on disk unpublished until a redesigned version is reinstalled. Removing owned tasks during rollback cleanup also prevents the old read-only version from inheriting live maintenance tasks it cannot manage.

## Open Questions

- Exact set of DSH packages included by "DSH entities" beyond `@deepseek-ai/dsh-*` and the runtime; default is the stated pattern.
- Supported forge/ecosystem discovery breadth beyond git plus available local forge tools; the session reports unsupported or blocked hosts instead of guessing.
- Whether future shared coordination should add cross-node occurrence claims and strictly deduplicated publication; outside this change, which accepts best-effort convergence through incident keys and forge reconciliation.
