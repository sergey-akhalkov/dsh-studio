# Tasks

Run every `pnpm` command in this change with `DSH_SKIP_UPDATE=1` (PowerShell: set
`$env:DSH_SKIP_UPDATE = '1'` for the session) so root hooks do not resolve or rewrite another DSH
version. Verify `dsh.json` stays pinned to DSH `0.4.0-rc.1` and dependency pins do not move.
Tracked tasks are implementation work only; planning review is recorded separately before apply.

## 1. Always-enabled session tools and local authority (`packages/plugin-session-tools`)

- [ ] 1.1 Create the Host-only package scaffold (`package.json`, `cordis.fragment.yml`, source entry,
  and test setup) and implement `sessionSpawnAuthority` with owner-only grant, revoke, scope, quota,
  expiry, finite remaining-depth/child-policy reduction, durable owner-approval timestamp/recipient
  pin/suspension state, in-memory fail-closed grant state, and deterministic request-id reservation. Add
  failing tests in
  `packages/plugin-session-tools/test/host/grant-authority.test.ts` for owner grant/revoke, missing
  authority, model-supplied grant arguments, depth reduction and exhaustion, no child grant at
  depth zero, expiry/scope subset, quota limits, restart fail-closed, policy persistence, corrupt
  policy state, suspended-policy latch, and quota reservation on unknown outcome (expected RED).
  Implement the service, run
  `DSH_SKIP_UPDATE=1 pnpm exec vitest run packages/plugin-session-tools/test/host/grant-authority.test.ts`
  (expected GREEN), then remove duplicate state/quota paths within scope and rerun.
- [ ] 1.2 Implement `sessionToolsHost` and the model tools `root_sessions_list`,
  `root_sessions_spawn`, `root_sessions_prompt`, `root_sessions_wait`, and `root_sessions_stop`
  with caller resolution from DSH execution context, registered local workspace creation through
  `sessionController.create`, no arbitrary `cwd` or registry mutation, prompt baseline cursor,
  DSH `sessionController.wait` read mapping, strict completion evidence (`user/message.source.rpcId`
  plus associated `turn/end` and no pending instance; queued `rpcId` is not completion), bounded
  output/events, pending-input reporting without decisions, timeout without stop, default
  own-session access, and separate stop vs revoke. Add failing tests in
  `packages/plugin-session-tools/test/host/session-tools.test.ts` for local-only operation without
  Remote agents/cluster/leader, root session identity and lineage, workspace refusal, ungranted
  child, existing foreign session refusal, input-required, timeout, unknown delivery, active turn
  cancelled while the submitted prompt stays queued (never completed or previous answer), and no
  approval/question decision (expected RED). Implement, run the Vitest file (expected GREEN), then
  simplify duplicate projection/error paths and rerun.
- [ ] 1.3 Implement the pinned Schedule reminder parser and owner-policy binding in
  `src/host/automation-policy.ts`, the synchronous Host Schedule edit/delete guard (wrap the public
  Schedule service edit/delete entry point and restore it on dispose), and the `agent/pre-step`
  listener. The guard MUST durably suspend an affected owner policy before a target replacement or
  deletion reaches Schedule; if the wrapper or durable suspension write fails, refuse the edit and
  issue no grant. Policies allow only `new`/`new_once` tasks; bind a per-occurrence grant to
  `payload.agent.id` only after validating the task's current Schedule entry and actual
  session/workspace against the owner-approved recipient pin, matching the pre-step message's
  Schedule receipt (`messageId`, `targetSessionId`) with `deliveredAt` strictly later than the
  latest owner approval, accepting the legitimate
  same-reserved-session `new_once` to `session` transition and requiring `SessionHeader.createdAt`
  strictly later than the latest owner approval for dynamic `new`. Pre-step MUST wait within one
  finite shared deadline for the specific matching receipt, woken by `schedule/changed` and reading
  the task view/history, before returning the decision; timeout, cancellation, unload, or missing
  receipt leaves that task ungranted and messages/listeners unchanged. Suspension MUST survive
  target restoration, queued delivery, pre-step, and restart until owner reapproval. Add failing
  tests in
  `packages/plugin-session-tools/test/host/automation-policy.test.ts` for one-shot and batch
  framing, forged user text, `new` and `new_once`, the standard transition, queued/overlapping
  occurrences, unload/reload, other pre-step listeners, unchanged Schedule receipts/ordinary
  messages, and a real `schedule_edit` integration sequence: retarget approved task to
  `this_session`, queue delivery there, restore original `new` target before processing; verify no
  grant, persisted suspension, refusal after restoring target, old queued session still refused
  after owner reapproval because it predates approval, and next fresh session after reapproval
  eligible. Add the unload/reload variant through real `schedule_edit`: unload the plugin, retarget
  the approved `new` task to an existing session created after initial approval, queue delivery,
  restore target, reload; verify startup durably suspends the policy before any grant path, the
  queued session gets no grant, owner reapproval does not rescue that old delivery, and a later
  fresh occurrence is eligible. Add the `new_once` queue variant: old queued delivery through
  unload/reload and owner reapproval in the same pinned session must be refused by the older
  receipt `deliveredAt`, while a fresh delivery in that same session after reapproval is eligible.
  Add delayed flush/receipt-commit tests proving a fresh delivery waits and receives the grant
  before the model step after confirmation, and timeout/cancel/unload/missing-receipt tests proving
  no grant while messages and other pre-step listeners remain unchanged; cover a batch with one
  confirmed and one unconfirmed task sharing the deadline. Include missing/mismatched/older receipt
  refusals, startup-with-active-policy, guard installation failure, guard/persistence-failure
  refusal, and the full-lifecycle multi-session load scenario from `proposal.md` (expected RED).
  Implement, run the Vitest file (expected GREEN), then remove duplicate parser/guard/listener
  paths within scope and rerun.
- [ ] 1.4 Document the new Host services, model tools, grant/error codes, fail-closed restart/unload
  rules, owner-control boundary, and no-UI scope in
  `packages/plugin-session-tools/README.md`; run
  `DSH_SKIP_UPDATE=1 pnpm exec biome check --write packages/plugin-session-tools/README.md` and
  `DSH_SKIP_UPDATE=1 pnpm validate:repo` and confirm the documented service/tool names match code.
- [ ] 1.5 Lane review: an independent read-only reviewer checks tasks 1.1-1.4, the lane diff, tests,
  pinned DSH contracts, grant/quota/revocation semantics, Schedule pre-step, the full-lifecycle
  multi-session load scenario, and failure/unload paths; record reviewer/session, commit, verdict,
  findings, and closure in `openspec/changes/add-root-session-spawn-authority/reviews/lane-1.md`.
  Verify the record is PASS and every blocking finding is closed before integration.

## 2. Optional Remote agents transport and owner proof (`packages/plugin-remote-agents`)

- [ ] 2.1 Add the optional `remoteRootSessionTransport` Host service and authenticated mesh RPC
  handlers in `packages/plugin-remote-agents/src/host/` that call the owning Host's
  `sessionToolsHost` for remote catalog/list, spawn, prompt, wait, and stop. Verify peer trust,
  revocation, address/profile/instance, and registered workspace before local execution; forward
  bounded grant assertions and child-policy descriptors, and validate on the target that remaining
  depth decreases and expiry/scope do not widen without changing board tools, helper lifecycle,
  native UI read-model routes, or lead binding. Add failing tests in
  `packages/plugin-remote-agents/test/host/root-session-transport.test.ts` for trusted remote
  spawn, local delegation, offline/revoked/mismatch/unknown-workspace refusals, unknown delivery,
  reduced-depth child grant, inflated forwarded depth/expiry/scope refusal, no leader/quorum for
  granted ordinary sessions, and absence of local fallback (expected RED).
  Implement, run the Vitest file (expected GREEN), remove duplicate routing/error mapping within
  scope, and rerun.
- [ ] 2.2 Add the remote owner-proof path for grant and policy changes in `plugin-remote-agents`
  admin/owner handling, calling the owning Host's `sessionSpawnAuthority` only after current owner
  proof verification. Add failing tests for valid owner proof, model/non-owner/peer refusal,
  revoked/stale/untrusted owner trust, replay/altered proof, and no mutation on unavailable proof
  (expected RED); implement, run the same Vitest file plus
  `packages/plugin-remote-agents/test/host/api.test.ts` (expected GREEN), then remove duplicate
  proof/routing paths and rerun.
- [ ] 2.3 Add cross-plugin integration tests in
  `packages/plugin-remote-agents/test/host/root-session-tools-integration.test.ts` that load both
  plugins, exercise local-only with Remote agents disabled, remote granted spawn/prompt/wait/stop
  across two Hosts, ungranted child refusal, a depth-limited cross-PC chain whose forwarded child
  grant cannot exceed parent depth/expiry/scope, real Schedule `schedule_edit` retarget followed by
  queued delivery and target restoration before pre-step with persisted suspension and no grant,
  the same attack while the plugin is unloaded followed by reload suspending the policy, old queued
  session still refused after owner reapproval, an old queued `new_once` delivery in the same pinned
  session refused after reload/reapproval while a fresh delivery there is eligible, a delayed
  receipt commit granting a fresh delivery before the model step and a receipt timeout/cancel/unload
  granting nothing, returned lineage, board/lead behavior
  unchanged, and the full-lifecycle multi-session load scenario; run the file with
  `DSH_SKIP_UPDATE=1` (expected GREEN) and record the verification result in the lane review.
- [ ] 2.4 Update `packages/plugin-remote-agents/README.md` with the optional root-session transport,
  owner-proof grant boundary, no-leader ordinary behavior, and explicit limitation that board and
  native UI behavior are unchanged; run
  `DSH_SKIP_UPDATE=1 pnpm exec biome check --write packages/plugin-remote-agents/README.md` and
  `DSH_SKIP_UPDATE=1 pnpm validate:repo`; verify documented RPC/service names match code.
- [ ] 2.5 Lane review: an independent read-only reviewer checks tasks 2.1-2.4, the lane diff, tests,
  mesh/owner-proof contracts, remote failure paths, board/native-UI preservation, and the
  full-lifecycle scenario; record reviewer/session, commit, verdict, findings, and closure in
  `openspec/changes/add-root-session-spawn-authority/reviews/lane-2.md`. Verify the record is PASS
  and every blocking finding is closed before integration.

## 3. Setup packaging and serial delivery (`packages/setup`, generated output, full gate)

- [ ] 3.1 Wire the new plugin into setup generation and vendored output while keeping
  `plugin-remote-agents` disabled by default: run `DSH_SKIP_UPDATE=1 pnpm install`,
  `DSH_SKIP_UPDATE=1 pnpm gen`, and `DSH_SKIP_UPDATE=1 pnpm build`; verify the generated setup
  patch includes `dsh-studio-session-tools` enabled, the vendored `plugin-session-tools` package is
  present, Remote agents stays disabled, and `pnpm gen:check`, `pnpm validate:repo`, and `dsh.json`
  pin verification pass. Verify no generated file was hand-edited and no unrelated package version
  moved.
- [ ] 3.2 Seam pass over the combined diff: remove duplicate grant, wait, Schedule-parser, or
  transport mechanisms without changing behavior, contracts, or tests; if code changes, refresh the
  affected lane reviews and rerun their checks. Verify by diff inspection and affected Vitest runs;
  record the result in the integration review.
- [ ] 3.3 Build the conformance matrix in
  `openspec/changes/add-root-session-spawn-authority/reviews/integration-review.md` mapping every
  delta requirement and scenario, every proposal goal, the full-lifecycle multi-session load
  scenario, and the no-UI/no-remote-agents boundary to source, tests, commands, and observed
  results; fix any gap before proceeding.
- [ ] 3.4 Run the full gate on the pinned tree with `DSH_SKIP_UPDATE=1`: `pnpm check`,
  `pnpm gen:check`, `pnpm validate:repo`, `pnpm build`, `pnpm verify:changed`, and
  `git diff --exit-code`; verify `dsh.json` still pins `0.4.0-rc.1` and no DSH dependency pin moved.
  Fix failures and rerun affected checks until every gate passes; record commands/results in the
  integration review.
- [ ] 3.5 Integration review: an independent read-only reviewer checks the combined tree, both lane
  reviews, every requirement/scenario with met/gap evidence, the full gate, owner/restart/unload
  failure paths, and preservation of board/native UI/workspace boundaries; record verdict and
  closure in `openspec/changes/add-root-session-spawn-authority/reviews/integration-review.md`.
  Verify the record is PASS with no gap rows.
- [ ] 3.6 GIF pass: this change has no visible Client UI behavior, so record why a GIF is not
  applicable in the integration review; verify the statement is present and no stale visual
  artifact is presented as current.
- [ ] 3.7 Before opening the PR, fetch `origin/main`, merge or rebase it into the working branch,
  resolve conflicts, rerun the full gate and integration review if code or base changed, push, and
  confirm `gh pr view --json mergeable,mergeStateStatus` reports no merge conflicts. Open the PR
  with the change link, review records, gate results, GIF-not-applicable note, and deferred
  findings; do not merge or enable auto-merge, and do not release or deploy.

## Workflow follow-up

- After implementation, the owner-facing Client/CLI grant and Automation-policy control surface is
  a separate UX change; until then the owner-authorized Host service contract is exercised through
  its tests and owner-proof path.
- Run a live two-PC acceptance with Remote agents configured and then disabled: verify local
  granted spawn, remote granted spawn, ungranted child refusal, `new` triage policy binding,
  revocation, unknown-response reservation, and restart fail-closed; remove test grants/policies
  afterward.
- After human approval and merge, sync the three delta specs into main specs and archive the change;
  do not archive before the required reviews pass.
