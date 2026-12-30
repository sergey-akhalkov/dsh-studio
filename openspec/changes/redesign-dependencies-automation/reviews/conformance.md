# Conformance matrix

Change: `redesign-dependencies-automation` — initial code tree at `a244c1033` (sanitized approved prototype `ff7308ad5`); follow-up manual Run now at `5b74217f6`; mandatory replacement research at `311571109`; mature/living replacement criteria at `7a9287b10`. Later commits are review/gate/task records.

Legend for evidence:

- `host/*` = `packages/plugin-dependencies/test/host/*.test.ts`
- `client/*` = `packages/plugin-dependencies/test/client/*.test.ts`
- `assets/*` = `packages/plugin-dependencies/test/assets/prompts.test.ts`
- `mesh/*` = `packages/mesh-core/test/cluster-setup-status.test.ts`
- `placement/*` = `packages/plugin-remote-agents/test/host/{automation-placement,automation-placement-integration,automation-placement.test,host-network,lead,cluster}.test.ts`
- `scripts/*` = `scripts/test/*`
- `ui/*` = `openspec/changes/redesign-dependencies-automation/evidence/lane-3/ui/*`
- `gif` = `evidence/lane-3/first-time-flow.gif`
- Lane evidence: `evidence/lane-{1,2,3,4}/`

## Dependency maintenance delta requirements

| Requirement / scenarios | Implementation | Evidence |
|---|---|---|
| **Local repository selection**: Default local selection; Explicit selection survives new Workspaces; Non-Git directory | `src/host/repositories.ts`, `runtime.ts` status, `src/client/settings.ts/page.tsx` | `host/status.test.ts` (resolution, dedupe, explicit selection, remote exclusion, non-Git), `host/config.test.ts`, `client/settings.test.ts`, `client/page.test.ts`, `ui/first-run-1280.png`, `ui/saved-1280.png`, `ui/README.md` |
| **Maintenance frequency**: Weekly default; Frequency choices | `src/host/schedule-rule.ts`, `config.ts`, `runtime.ts` timing/reconcile, `client/page.tsx` select | `host/schedule-rule.test.ts` (weekly/biweekly/monthly, anchors, DST/timezone), `host/lifecycle.test.ts` (timing edit), `host/status.test.ts` next-run by binding anchor, `ui/first-run-1280.png`, `ui/saved-1280.png`, `gif` |
| **No dashboard surface**: Bundle mounted | Removed old client/host/routes and legacy build artifacts from package and setup vendor; `src/client/index.tsx` registers only locale + `plugins.row.config` | `client/registration.test.ts`, `host/host-cleanup.test.ts` (source and shipped `lib`/vendor cleanup), `client/page.test.ts` no sidebar/tab/handoff; rg evidence in lane 4 checks |
| **Placement mode from durable status**: Fresh machine without configured cluster; Configured cluster leader-only task; Configured cluster without placement service; Unknown setup status | `src/host/placement.ts`, `runtime.ts` provisioning/status, `mesh-core` reader; `stateDir` resolved from the active placement service, explicit override, Remote agents Loader row, then default | `host/status.test.ts`, `host/lifecycle.test.ts` (custom `stateDir` via service and Loader row), `host/review-round2.test.ts`, `mesh/*`, `ui/first-run-1280.png`, `ui/placement-unavailable-1280.png`, `ui/placement-unknown-1280.png` |
| **Removed cluster confirmation**: Cluster setup removed; Confirmation does not leak to a later removal | `placement.ts` confirmation by `removalId`, `runtime.ts`, `state` config key; `client/page.tsx` confirm action | `host/status.test.ts`, `host/lifecycle.test.ts`, `mesh/*` removalId tests, `client/page.test.ts`, `ui/placement-removed-1280.png`, `ui/placement-confirmed-1280.png` |
| **Local task copies**: Candidate leader has no local task | No task/mark replication; each PC creates its own local binding/task via `runtime.ts reconcile`; client copy states per-PC setup separately | `host/lifecycle.test.ts` local bindings/placement calls, `host/review-fixes.test.ts`, prompt/UI copy `client/page.test.ts`, `ui/*` frequency hint |
| **Task ownership and reconciliation**: Fresh session per run; Restart does not duplicate; Deselect removes the task; Placement loss pauses work | `runtime.ts` create/update/pause/delete/bindings/intents; `placement.ts`; `state.ts`; transient registry/Git/Workspace failures keep bindings and tasks; explicit deselection and confirmed removals still delete while placement is blocked; recognized intent-only tasks pause while placement is blocked even when Git is unavailable | `host/lifecycle.test.ts` (transient registry, Git, missing checkout, unresolved Workspace directory; deselect/Workspace removal/identity change under blocked placement), `host/review-fixes.test.ts`, `host/review-round2.test.ts` (intent recovery without duplicates, identity change under explicit old selection, explicit intent deselect while Git is unavailable, intent-only pause under blocked placement with unavailable Git), `host/host-cleanup.test.ts` |
| **Disable and removal cleanup**: Disable or removal stops owned deliveries | `index.ts` disposal classification/teardown; `runtime.ts teardown` marker/intent/binding recovery | `host/host-cleanup.test.ts`, `host/review-round2.test.ts` (row-disabled pause, bundle-removed delete, user tasks preserved, marker-only/intent-only) |
| **Weekly PR and replacement-issue outputs**: Dependency update PR; Replacement issue; Dormant or stale alternative is rejected; Replacement review runs every time; No update available; No merge or release | Packaged `assets/maintenance.md` task policy: mandatory per-run replacement review of repository code requiring mature, living projects (development/releases within last 12 months, multiple active contributors, issue/PR responsiveness, documented tested APIs with release/security policy, real-world adoption), dated evidence, and rejection of archived/dormant/stale candidates; stars explicitly a weak signal; Host only returns it after admission; no Host forge calls | `assets/*` policy tests, `host/admission.test.ts`, `host/incidents.test.ts`, `evidence/lane-3/checks.md` |
| **Update version policy**: Stable major update; DSH release candidate; Other prerelease excluded; Project constraint wins | `assets/maintenance.md` policy bullets | `assets/prompts.test.ts` (stable major, DSH RC only, other prereleases excluded, project policy only narrows) |
| **Existing and closed PR handling**: Closed without a reason; Closed with a reason; Open PR has human changes; Discussion read fails | `assets/maintenance.md` policy incl. persisted constraint by stable repo/update key | `assets/prompts.test.ts` |
| **Checkout preparation**: Missing checkout on new leader; Dirty checkout exists; Checkout cannot be prepared | `assets/maintenance.md` clone/fetch/isolated worktree/no overwrite/blocker policy | `assets/prompts.test.ts` |
| **Bootstrap and admission**: Admitted occurrence returns instructions; Unidentifiable delivery | `assets/bootstrap.md`, `host/prompts.ts`, `host/tools.ts`, `host/runtime.ts admit`, `status` | `assets/*`, `host/admission.test.ts`, `host/review-fixes.test.ts` (bootstrap-only prompt, Host-derived occurrence, ignores model input, unidentifiable refusal, started before instructions) |
| **Occurrence journal**: Finished run records its outcome | `host/state.ts` occurrence key/states, `runtime.ts finish/journal` | `host/admission.test.ts`, `host/review-fixes.test.ts`, `host/review-round2.test.ts` |
| **Single start per occurrence**: Duplicate or replayed admission; Interrupted run is outcome-unknown; Cross-PC concurrent start is best-effort | Local journal refusal + interrupted reconciliation; cross-PC best-effort documented in design/evidence; publication reconciliation in prompt | `host/admission.test.ts`, `host/review-fixes.test.ts`, `host/review-round2.test.ts` (process/HMR/live-session/finish/interrupted), `assets/*` |
| **Acceptance window**: Late delivery is not caught up; Manual run starts maintenance; Manual run is not a scheduled miss | `runtime.ts admit` 15-minute window, scheduled occurrence matching, distinct `manual` occurrence key | `host/admission.test.ts` (late skip, manual run admitted with trigger manual and separate key, schedule unaffected, replay refused, no instructions on late delivery) |
| **Standalone missed occurrences**: Standalone Host running without a start; Standalone Host was offline; Standalone runtime evidence insufficient | `runtime.ts` host availability intervals, `skip/missed/escalation`, `runtimeEvidence` seam | `host/review-fixes.test.ts`, `host/incidents.test.ts`, `evidence/lane-2/notes.md`, `ui/escalations-1280.png` |
| **Cluster local miss evidence**: No active leader or no quorum observed locally; Isolated node while another PC executes; Leader changes before the window ends; Quorum restored inside the window | `runtime.ts` local unknown/suppression handling; no automatic escalation; promotion path in incidents | `host/incidents.test.ts`, `host/review-fixes.test.ts`, `host/review-round2.test.ts`, `placement/*` observation causes/network wiring |
| **Owner-confirmed cluster miss**: Owner confirms a cluster miss | `dependencies_incidents` `confirm` in `host/tools.ts`/`runtime.ts` | `host/incidents.test.ts` |
| **Unknown miss evidence**: Absence of local evidence; All cluster Hosts were off | `runtime.ts` unknown local outcomes, no automatic escalation | `host/incidents.test.ts`, `host/review-fixes.test.ts` |
| **Durable escalation delivery**: Escalate proven missed occurrence; Escalation is reachable without another maintenance run; Escalation retry is not a rerun | `host/state.ts` escalations, `host/tools.ts` `dependencies_incidents`, `assets/escalation.md`; status snapshot | `host/incidents.test.ts`, `host/admission.test.ts` (retry does not admit), `ui/escalations-1280.png`, `assets/*` |
| **Best-effort escalation deduplication**: Repeated observation of one incident; Concurrent or uncertain publication | Incident key convergence in `runtime.ts`, `record`/`confirm` idempotent; prompt search-by-key reconciliation | `host/incidents.test.ts`, `assets/*`, design D4 |
| **Publication idempotency and repository independence**: Ambiguous PR creation result; Duplicate replacement idea; Runtime uses existing user access; Missing forge access | Packaged prompt policy; no Host forge client; no GitHub workflow/App/secret config added | `assets/*`, `scripts/openspec.test.ts`, git diff (`.github` unchanged), `evidence/final/gate.md` |

## Remote agents delta requirements

| Requirement / scenarios | Implementation | Evidence |
|---|---|---|
| **Durable cluster setup status**: Configured cluster recorded; Fresh machine without cluster setup; Cluster setup removed | `packages/mesh-core/src/cluster-setup-status.ts`, `cluster.ts` writes on configure/adopt/disable/reset, `placement-setup.json` | `mesh/*`, `placement/cluster.test.ts`, `evidence/lane-1/checks.md` |
| **Shared setup status reader**: Existing configured machines before the record exists; Unreadable or corrupt status | `mesh-core` `readClusterSetupStatus` legacy derivation/fail-closed validation | `mesh/*` (legacy configured/disabled, corrupt records, key validation, reader without Remote agents) |
| **Consumer placement from setup status**: Configured cluster with service active; Configured cluster with Remote agents disabled or unloaded; Removed cluster requires confirmation | `src/host/placement.ts` + `runtime.ts` mode decisions | `host/status.test.ts`, `host/lifecycle.test.ts`, `host/review-fixes.test.ts`, `ui/placement-*.png` |
| **Structured placement suppression observation**: Follower suppresses while a leader exists; No active leader or no quorum; Consumers do not parse reminders | `plugin-remote-agents/src/host/automation-placement.ts` extended parser/filter/observation registry; `index.ts` runtime snapshot; `lead/runtime` leadership snapshot | `placement/automation-placement.test.ts`, `placement/automation-placement-integration.test.ts`, `placement/lead.test.ts`, `placement/host-network.test.ts`, `evidence/lane-1/full-lifecycle.md` |
| **Observation retention and replay**: Observation survives restart and is replayable; Observer failure does not block the step | Durable `placement-observations.json`, read/ack API, error-safe observer path; Lane 1 review fixes preserve unreadable journal | `placement/automation-placement.test.ts`, `placement/automation-placement-integration.test.ts`, `evidence/lane-1/checks.md` |

## Removed dependencies-dashboard requirements (all 21)

All requirements listed in `specs/dependencies-dashboard/spec.md` (Single dependency inventory; Derived inventory completeness; Exclusions and owning files; Pin agreement validation; Row shapes define their own comparison; Admissible update resolution; Update state precedence; Row states; Checked upstream value; Grouped list and default selection; Visual contract; Row detail and next action; Installed pins and re-evaluation; Release and runtime currency; Offline installation and explicit checks; Bounded check requests; Keyboard access and stated conditions; Right-sidebar tab; Explore prompt handoff; OpenSpec managed runtime observation; Dashboard observation does not manage OpenSpec) are removed.

Evidence: obsolete Host/Client files/routes/tests and `dependencies.yml`/inventory generator deleted; `host/host-cleanup.test.ts` asserts no old exports/routes; `client/registration.test.ts` asserts only locale + row config; `client/page.test.ts` asserts no old dashboard copy/handoff; `scripts/validate-repo.ts` no longer checks inventory and passes; README updated.

## Design decisions and non-goal boundaries

| Design item | Implementation / evidence |
|---|---|
| D1 Durable placement mode, Schedule | `mesh-core` status reader, `host/placement.ts`, `runtime.ts` (`stateDir` from service/explicit/Remote agents row/default), `host/status.test.ts`, `host/lifecycle.test.ts`, `mesh/*`, `ui/placement-*.png` |
| D2 Narrow shared additions | `mesh-core/src/cluster-setup-status.ts`, `automation-placement.ts` observations/snapshot, `lead/runtime/cluster` propagation; `placement/*`, `mesh/*`; no DSH change |
| D3 Local settings/task ownership + read-only status route | `config.ts`, `repositories.ts`, `state.ts`, `status-route.ts`, `runtime.ts`, client form; transient probe/registry failures preserve tasks and status surfaces registry errors; `host/*`, `client/*`, `ui/*`; real Host verified save/reload and read-only status (no mutation in Host test) |
| D4 Admission, journal, honest evidence, escalation | `schedule-rule.ts`, `tools.ts`, `runtime.ts`, `state.ts`, prompt assets; `host/admission.test.ts`, `host/review-fixes.test.ts`, `host/review-round2.test.ts`, `host/incidents.test.ts`, `assets/*` |
| D5 Prompt-owned repository work (policy/narrowing) | `assets/maintenance.md`, `assets/escalation.md`; `assets/prompts.test.ts` |
| D6 Settings UX + approved prototype | `client/page.tsx`, locale en/ru, `ui/*.png`, `gif`, `ui/interaction-notes.md`, `ui/README.md`; duplicate hero fixed; real Host used |
| D7 Removal and forge independence | Deleted old files/tests/generator; `scripts/validate-repo.ts`, `scripts/openspec.test.ts`, `.github` unchanged; prompt uses local git/forge tools and no GitHub App/workflow/CI/secret setup |
| No own Raft/leader election/parser/task replication | No scheduler/election/parser code added to Dependencies; shared placement parser/observations reused; `host/host-cleanup.test.ts`, review |
| No automatic merge/release | Prompt policy + no Host forge writes; `assets/*`; `host/incidents.test.ts` only records publication result |
| No cross-PC task/config replication | Design and UI copy; local bindings/state; `host/lifecycle.test.ts`, `host/review-fixes.test.ts` |

## Migration / rollback

- `design.md` Migration Plan: disable/remove redesigned plugin while installed → owned tasks paused (row-disabled) or deleted (bundle-removed), queued bootstrap deliveries cannot admit without Host tools, user tasks/sessions/repos untouched, pending escalation intents keep on disk until reinstall; then rollback package.
- Tests: `host/host-cleanup.test.ts`, `host/review-round2.test.ts` (teardown with bindings/intents/marker-only, user task untouched, repeated binding failure); `host/admission.test.ts` (bootstrap-only refusal after teardown).
- `evidence/lane-2/notes.md` records runtime availability/ephemeral lifecycle; `reviews/lane-2.md` closes review findings.

## Full-lifecycle multi-session load scenario

- Test: `packages/plugin-remote-agents/test/host/automation-placement-integration.test.ts` (two live Sessions, busy turn, queued next-turn input, one-shot and recurring leader-only reminders, mixed batch with ordinary task, external `submit()`, leader/follower/lease loss/regain/unload/reload; only leader-only suppressed on non-leader, ordinary Messages/listeners/queued input survive, Schedule receipts/next occurrences unchanged, observations explain cause without blocking step).
- Final gate run includes this test; sanitized results in `evidence/lane-1/full-lifecycle.md`, reviewed in `reviews/lane-1.md`.

## Approved prototype states and flows

| Prototype state/flow | Implementation | Final rendered evidence |
|---|---|---|
| First run: local repos grouped by Workspace, all Git selected, non-Git disabled, standalone banner, weekly default, next run | `client/page.tsx`, `settings.ts`, `status.ts`; `host/status-route.ts` | `ui/first-run-1280.png`, `ui/first-run-900.png`, `gif` frames 2–3 |
| Explicit subset + frequency choice + Save | client draft/ops, Host config/reconcile | `ui/saved-1280.png`, `ui/saved-900.png`, `gif` frames 3–5; reload persistence in `ui/interaction-notes.md`, `gif` frame 6 |
| Error + retry | client status error state/retry | `ui/status-error-1280.png`, `ui/status-recovered-1280.png` |
| Placement unavailable / unknown / removed + confirm | banners/confirm from status payload | `ui/placement-unavailable-1280.png`, `ui/placement-unavailable-900.png`, `ui/placement-unknown-1280.png`, `ui/placement-removed-1280.png`, `ui/placement-confirmed-1280.png` |
| Pending escalation | Escalations card from journal/status | `ui/escalations-1280.png` |
| Keyboard/accessibility | labels, aria-invalid/describedby, roles, focus-visible, keyboard flow | `ui/keyboard-saved-1280.png`, `ui/interaction-notes.md`, `client/page.test.ts` |
| First-time-user flow | actual DSH Host navigation + configure + save + reload | `evidence/lane-3/first-time-flow.gif` (7 frames, sanitized fixture data) |

## Final gate

See `evidence/final/gate.md` and `reviews/integration-review.md` for the final command results and independent integration verdict.
