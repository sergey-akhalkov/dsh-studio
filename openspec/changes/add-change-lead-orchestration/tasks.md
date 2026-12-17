## 1. Change Lead ownership, shared contracts and recovery (serial, owns `packages/plugin-workflows/src/host/execution/contracts.ts`, `packages/plugin-workflows/src/host/execution/manager.ts`, `packages/plugin-workflows/src/host/execution/recovery.ts`, `packages/plugin-workflows/src/host/execution/registry.ts`, `packages/plugin-workflows/src/host/execution/worktrees.ts`, `packages/plugin-workflows/src/host/execution/stop.ts`, `packages/plugin-workflows/test/execution/fixtures.ts`, `packages/plugin-workflows/test/execution/contracts-isolated.ts`, `packages/plugin-workflows/test/execution/change-lead-probe.test.ts`, `packages/plugin-workflows/test/execution/manager.test.ts`, `packages/plugin-workflows/test/execution/recovery.test.ts`)

- [x] 1.1 Run `openspec validate add-change-lead-orchestration --strict` and `pnpm design:mockups:check add-change-lead-orchestration`. Inspect the existing execution, handoff, review, readiness and merge interfaces. Record the reusable integration points and verify that no existing capability delta or replacement approval mechanism is required.
- [x] 1.2 Define and commit the minimal shared change assignment, generation, dependency and delivery-state contracts alongside the existing execution types and fixtures. Verify typechecking and tests for distinct canonical workspaces, duplicate ownership refusal and compatibility with existing single-change execution.
- [x] 1.3 Add an isolated capability probe for root depth zero, Change Lead depth one and worker or reviewer depth two. Verify effective runtime limits, actual nested activation, result delivery, cancellation and explicit fallback when delegation or safe continuation is unavailable. Commit the shared fixtures before dispatching dependent implementation lanes.
- [x] 1.4 Establish one authenticated Change Lead assignment per authorized change using the existing execution registry and canonical worktree preparation. Verify concurrent independent assignments, reuse of an existing worktree and refusal of conflicting ownership.
- [x] 1.5 Bind delegated lead operations to the assigned change, workspace and current generation. Verify unauthorized cross-change operations, root-only decisions and self-granted lead authority are refused without changing legitimate root behavior.
- [x] 1.6 Reconcile persisted assignments, live occupants, Git heads, completed operations and outstanding obligations before resuming or replacing a lead. Verify pause, restart, child loss, context exhaustion, duplicate delivery, uncertain outcomes and stale-generation rejection.
- [x] 1.7 Connect root stop and authorized resume to the existing cancellation and continuation paths. Verify no new subordinate admission follows Stop and that a valid resume restores outstanding work without repeating completed operations.

## 2. Shared capacity and dependency scheduling — owns `packages/plugin-workflows/src/host/execution/scheduler.ts`, `packages/plugin-workflows/src/host/execution/planning.ts`, `packages/plugin-workflows/src/host/execution/dependencies.ts`, `packages/plugin-workflows/test/execution/scheduler.test.ts`, `packages/plugin-workflows/test/execution/planning.test.ts`

- [x] 2.1 Account for participating Change Leads, workers, reviewers and assessment agents through the existing shared reservations. Verify a fifteen-change fixture respects 32 active children, eight concurrent writing lanes, lower effective runtime limits and reserved review and assessment capacity.
- [x] 2.2 Release confirmed inactive lead sessions while retaining recoverable logical assignments. Verify waiting leads do not permanently occupy available capacity, eligible work refills released slots and resumed assignments cannot overlap their predecessors.
- [x] 2.3 Schedule contract, implementation and completion prerequisites against identified parent revisions. Verify independent child work proceeds, required parent archive and main-spec dependencies block only affected operations, and missing or cyclic dependencies leave unrelated changes runnable.
- [x] 2.4 Reconsider consumers when a parent revision or prerequisite changes. Verify affected inputs require reconciliation and applicable fresh verification, while unchanged independent work retains its valid evidence.

## 3. Change Lead delivery and review handoffs — owns `packages/plugin-workflows/src/host/execution/reviews.ts`, `packages/plugin-workflows/src/host/lane-handoff.ts`, `packages/plugin-workflows/test/execution/reviews.test.ts`

- [x] 3.1 Route verified worker handoffs and lead-exclusive task ticks to the accountable Change Lead in the correct checkout. Verify incomplete handoffs, foreign workspaces, worker-authored ticks and fabricated approvals are rejected.
- [x] 3.2 Connect each Change Lead to existing task and spec review submission, findings delivery and repair obligations. Verify independent reviewer authority, committed portable approvals, P0 handling and the existing non-blocking P1 policy.
- [x] 3.3 Assemble dispatched lane heads in the canonical change branch and reuse `evaluateIntegrationReadiness` before exit review. Verify missing approvals, unsettled reviews, stale spec evidence and incomplete lane ancestry prevent readiness, while two independent ready changes can review concurrently.
- [x] 3.4 Complete specification synchronization and archive through the existing gates before reporting merge readiness. Verify workspace-local integration evidence remains in the canonical worktree and the archived candidate preserves the verified implementation and portable approvals.

## 4. Root integration queue and combined verification — owns `packages/plugin-workflows/src/host/execution/integration.ts`, `packages/plugin-workflows/test/execution/integration.test.ts`

- [x] 4.1 Distinguish prepared revisions from merge-ready archived candidates and group compatible prepared heads into frozen integration batches. Verify one full gate request per frozen batch, no premature target update and no dependency on unfinished unrelated changes.
- [x] 4.2 Bind successful batch verification to the tested base, participating heads, resulting revision and covered inputs. Verify changed implementation, incompatible generated output and failed verification require renewed coverage, while verified administrative transitions preserve applicable results.
- [x] 4.3 Independently reconcile reported completion with canonical Workflows evidence, committed approvals, dependency satisfaction, archive state and batch coverage. Call `workflowsMergeGate.authorize({workspace, change, branch, base})` immediately before each managed merge. Verify stale heads, missing evidence and completion messages alone execute no merge.
- [x] 4.4 Serialize target updates and return conflicts or combined verification failures to their accountable leads. Verify clean base advancement retains eligible PASS evidence, resolved conflicts and implementation edits require fresh covering review, and unaffected candidates remain eligible.

## 5. Host integration, bounded status and acceptance (serial, owns `packages/plugin-workflows/src/host/index.ts`, `packages/plugin-workflows/src/host/execution/projection.ts`, `packages/plugin-workflows/test/execution/change-lead-acceptance.test.ts`, `docs/workflows.md`, `docs/contributing.md`, `packages/setup/`, `resource:integration-build`)

- [x] 5.1 Wire the shared orchestration paths into the existing Workflows Host, status, checkpoint and completion surfaces. Verify bounded output for fifteen changes, actionable blockers, retained outstanding obligations and refusal of premature root completion. Confirm unsupported runtime capabilities preserve the supported manual path.
- [x] 5.2 Exercise the generated setup in an isolated `DSH_HOME` with disposable Git worktrees. Verify nested lead delivery, concurrent reviews, shared capacity, parent-dependent completion, restart recovery, conflict return and exact-head integration. Record observed peak occupancy, verification counts, duplicate writes, unresolved obligations and final target contents.
- [x] 5.3 Document Change Lead responsibilities, dependency handling, shared verification, recovery and root-only authorization in the existing operating documentation. Run Biome on touched Markdown, regenerate published output through the repository generators and verify no machine-local configuration or hand-edited generated output enters the change.
- [x] 5.4 After live reviews settle, run one full `pnpm check` on the pinned integration revision with `VITEST_MAX_WORKERS` unset. Run `pnpm workflows:parity --check`, `pnpm gen:check`, `pnpm validate:repo`, `pnpm validate:composition`, `pnpm validate:installer`, `openspec validate add-change-lead-orchestration --strict` and `git diff --exit-code`. Record the tested revision and confirm all checks pass without generated drift.
  - Gate recorded 2026-12-18 at `572aa1eae`: `pnpm check` exit 0 (typecheck, lint, build; 395 test
    files, 8570 passed, 17 skipped); `pnpm workflows:parity --check` passed; `pnpm gen:check` passed
    (1068 generated files match, 29 plugins); `pnpm validate:repo` passed (2569 files scanned, 29
    plugin packages, no problems); `pnpm validate:composition` passed; `pnpm validate:installer`
    passed; `openspec validate add-change-lead-orchestration --strict` valid; `git diff --exit-code`
    clean with no generated drift.

## Workflow follow-up

- Keep implementation, verified lane handoffs and committed portable approvals on the change branch.
- Obtain a current whole-spec PASS and a committed task-review PASS for every checked task.
- Run `pnpm reviews:check --change add-change-lead-orchestration` and obtain the required full exit integration PASS in the canonical change worktree.
- Synchronize the new capability and archive through the existing Workflows and OpenSpec gates.
- Obtain exact-head managed merge authorization immediately before integration. Return any conflict to the accountable lead for resolution and fresh covering review.
- Keep release preparation separate and subject to existing owner authorization.
