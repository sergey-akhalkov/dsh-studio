# Tasks

Run `openspec validate add-continuous-parallel-execution --strict` on the written artifacts during intake and obtain the current whole-spec review PASS before implementation.

Complete Stage 0 and commit the shared contracts in group 1 before dispatch. Groups 2–9 can work against those fixtures in separate sibling worktrees. Group 2 owns Host wiring throughout. Start each independent part as soon as its inputs are committed. Reserve final integration for the last group.

Start every due checked lane's review through the existing Workflows process. Collect committed current task-review PASS records and the required integration-review PASS before archive. Synchronize the accepted deltas and run `pnpm reviews:check --change add-continuous-parallel-execution` before archiving.

## 1. Stage 0 and shared contracts (`packages/plugin-workflows/test/execution/probe.test.ts`, `packages/plugin-workflows/test/execution/fixtures.ts`, `packages/plugin-workflows/src/shared/execution.ts`, `docs/workflows.md`)

- [ ] 1.1 Build a controlled runtime probe in a throwaway `DSH_HOME` and Git workspace. Assert that the selected profile, worktrees and fake change are isolated from live data.
- [ ] 1.2 Probe `SubagentRuntime.startActivation` with a sibling `cwd`. Capture parent, child, start, end and failure observations. Verify successor activation while the lead is busy, waiting and after a valid intermediate turn close without a lead call or a root wake.
- [ ] 1.3 Probe competing reservations, pre-checkpoint standalone assignment through both start resolvers, stop during pending activation and restart between submission and confirmation. Verify one owner, no late dispatch and a lead-controlled tick and review in a handed-off sibling.
- [ ] 1.4 Verify direct owner event provenance, scope binding and pre-write enforcement on structured and ordinary entry points including available shell paths. Document the capability matrix, capacity waits, handoff and recovery boundaries in `docs/workflows.md`. Withhold unsupported guarantees.
- [ ] 1.5 Freeze authorization, assignment, pre-checkpoint binding, gate snapshot, review handoff, planner, status and failure types with controlled clock, provider and Git fixtures. Commit the change directory and tested contracts and confirm a sibling checkout can read them.

## 2. Scope, actions and Host wiring (`packages/plugin-workflows/src/host/index.ts`, `packages/plugin-workflows/src/host/tools.ts`, `packages/plugin-workflows/src/host/execution/scope.ts`, `packages/plugin-workflows/test/tools.test.ts`, `packages/plugin-workflows/test/execution/scope.test.ts`)

- [ ] 2.1 Derive an authenticated scope record independently of tool input. Test one change, selected changes, a pinned active inventory and explicit standalone paths. On the first `execution_begin` reject added changes, wider paths, stronger completion or delegation with zero dispatch. Cover ambiguous input, confirmed clarification, pending intake, stale revisions and cross-session replay.
- [ ] 2.2 Implement `execution_begin`, `execution_status` and `execution_stop` with the frozen request and result shapes. Run the tool suite covering idempotence, invalid selectors, foreign callers, redaction and read-only status.
- [ ] 2.3 Validate both configuration fields and wire verified lifecycle events, direct stop, reconciliation and teardown through the Host. Test disabled scheduling, a missing capability, sequential mode and exploration with zero implementation starts.

## 3. Repository reservations and worktrees (`packages/plugin-workflows/src/host/execution/registry.ts`, `packages/plugin-workflows/src/host/execution/worktrees.ts`, `packages/plugin-workflows/src/host/lane-roots.ts`, `packages/plugin-workflows/test/execution/ownership.test.ts`)

- [ ] 3.1 Implement atomic shared state and reservations under the Git common directory. Race two linked checkouts and verify one winner and one capacity charge. Test corrupt, missing and stale state, failed authentication and recovery without double dispatch or lost stops.
- [ ] 3.2 Validate path containment, overlapping scopes, branch and root identity before dispatch. Test directory ancestry, sibling prefixes, platform path aliases, invalid paths and occupied destinations.
- [ ] 3.3 Prepare a sibling at the authorized revision and acquire the existing root reservation before activation. Test failed preparation, mismatched revisions, safe reuse and preservation of dirty or foreign worktrees.

## 4. Scheduling and worker activation (`packages/plugin-workflows/src/host/execution/scheduler.ts`, `packages/plugin-workflows/src/host/execution/dispatch.ts`, `packages/plugin-workflows/src/host/subagent-adapter.ts`, `packages/plugin-workflows/src/host/lanes.ts`, `packages/plugin-workflows/test/execution/dispatch.test.ts`)

- [ ] 4.1 Implement event-driven admission and periodic reconciliation. With a controlled clock prove six compatible starts in one pass, refill while the lead waits and recovery from lost, duplicate and concurrent events.
- [ ] 4.2 Implement authenticated `capacity_wait` with effective repository limits, downstream impact and waiting time. Test groups 2–9 active and group 10 ready, no ninth reservation, invalidation on release and exactly one automatic refill. Cover conflicting paths, stricter job limits and older work.
- [ ] 4.3 Bind standalone intent to `checkpointIdFor` before the first checkpoint and dispatch through the adapter. Exercise Workflows and goal-continuity start resolution and both gate paths with no checkpoint file, a matching later checkpoint and no duplicate child. Reject forged tags, wrong parents, changed fingerprints, stale attempts and exited children. Retain plan and ordinary ad-hoc conformance.

## 5. Planning and dependency graph (`packages/plugin-workflows/src/host/execution/planning.ts`, `packages/plugin-workflows/src/host/execution/dependencies.ts`, `packages/plugin-workflows/test/execution/planning.test.ts`)

- [ ] 5.1 Implement bounded read-only planning and validate inventory, revisions, owners, scopes and complete task coverage. Show that partially planned work remains visible and one slow planner cannot delay another unit's ready lanes.
- [ ] 5.2 Model contract, implementation, review, integration, resource and decision prerequisites. Test two consumers released by a committed contract, one blocked implementation consumer and a contract missing from the worker revision.
- [ ] 5.3 Exercise cycle detection, conflict splitting and shared artifact ownership. Verify independent work proceeds and a small serial fix creates no unnecessary planning wave.

## 6. Recovery and cancellation (`packages/plugin-workflows/src/host/execution/recovery.ts`, `packages/plugin-workflows/src/host/execution/stop.ts`, `packages/plugin-workflows/test/execution/recovery.test.ts`)

- [ ] 6.1 Reconcile activation attempts, confirmed children, Git state and current authority after interruption. Inject crashes before and after confirmation and demonstrate zero lost units, duplicate writers or repeated integrations.
- [ ] 6.2 Resume or replace a confirmed exited worker from verified handoff state. Test context exhaustion, missing reports, retry exhaustion and refusal to reassign a possibly live writer.
- [ ] 6.3 Bind stop to durable cancellation state and recheck it at every new launch or integration. Race stop against preparation, review submission, retry and restart and assert zero post-stop admissions with unfinished work preserved.

## 7. Reviews and integration (`packages/plugin-workflows/src/host/execution/reviews.ts`, `packages/plugin-workflows/src/host/execution/integration.ts`, `packages/plugin-workflows/test/execution/reviews.test.ts`, `packages/plugin-workflows/test/execution/integration.test.ts`)

- [ ] 7.1 Implement exclusive worker-to-lead handoff and lead-only ticks in the handed-off checkout. Deliver two sections from separate sibling commits, resolve each local checked section, issue both named starts, obtain independent PASS records and revalidate both after combining the work. Test an unchecked sibling, a lead-only tick, changed code, conflicting plans and a still-live writer.
- [ ] 7.2 Route findings to the accountable owner and re-evaluate corrected evidence. Test passive autostart off, foreign units, concurrent manual starts, high-risk refusal and retry bounds. Verify unchanged findings never loop and scheduler reports cannot create approvals.
- [ ] 7.3 Serialize integration per target and enforce each completion boundary. Test independent snapshot work, live-input deferral, build exclusion during live reviews, missing archive approvals and invalidation of the final gate after a revision change.

## 8. Bottlenecks and checkpoints (`packages/plugin-workflows/src/host/execution/bottlenecks.ts`, `packages/plugin-workflows/src/host/execution/metrics.ts`, `packages/plugin-workflows/src/host/gates.ts`, `packages/plugin-workflows/src/host/engine-gates.ts`, `packages/plugin-workflows/src/host/parity.ts`, `packages/plugin-workflows/test/execution/bottlenecks.test.ts`, `packages/plugin-goal-continuity/src/host/index.ts`, `packages/plugin-goal-continuity/test/managed-checkpoint.test.ts`)

- [ ] 8.1 Detect under-decomposition, stalled progress, shared dependencies and review or integration congestion. Test bounded analysis, suppression of duplicate investigations, productive long operations and independent progress during a real owner decision.
- [ ] 8.2 Record remedies and release conditions. Test that an ineffective remedy retains cause age and changes route, and that contract preparation closes a blocker only after the revision becomes usable.
- [ ] 8.3 Bind the eight-entry checkpoint and queue digest to the same snapshot used by `evaluateLaneParity` and `checkpointLaneIssue`. With other obligations met, verify an intermediate close with eight live writers and a ninth ready lane, then automatic refill without a lead call. Reject omitted live lanes, forged waits, stale coverage and false remedy evidence. Test live overflow and no checkpoint-initiated wake.
- [ ] 8.4 Measure decision, preparation, startup, review and integration times separately. Verify thirty avoidable slot-seconds for three eligible idle slots over ten seconds and zero for genuine dependency waits.

## 9. Execution visibility (`packages/plugin-workflows/src/host/projection.ts`, `packages/plugin-workflows/src/host/api.ts`, `packages/plugin-workflows/src/client/`, `packages/plugin-workflows/test/execution/visibility.test.ts`)

- [ ] 9.1 Project execution status into existing bounded workspace reads. Test complete traversal, redaction, aggregate foreign capacity, missing observations and zero mutations from status or timeline reads.
- [ ] 9.2 Show owners, worktree identities, queue counts, idle reasons, limiting dependencies, remedy outcomes and decision needs on existing surfaces. Verify them in Chromium via the DSH Computer use accessibility tree on a throwaway Web host.

## 10. Guidance and setup delivery (`packages/plugin-working-principles/assets/working-principles/contract.md`, `packages/plugin-working-principles/test/`, `packages/setup/defaults.yml`, `openspec/config.yaml`, `packages/plugin-workflows/test/execution/setup.test.ts`)

- [ ] 10.1 Update working principles and apply guidance for managed capacity waits, early standalone tags, lead-only ticks and manual fallback. Run prompt and budget suites for every policy rendering and verify sequential, Team and unmanaged behavior.
- [ ] 10.2 Run the single-change, multi-change, latency, interruption and stop acceptance fixtures on an isolated candidate before enabling shipped defaults. Verify eight writing slots, unchanged global review autostart, preserved checkpoint settings, disabled behavior and stricter backlog restrictions.
- [ ] 10.3 After the capability and acceptance evidence is available, enable the verified defaults, preserve every other row setting and verify the source configuration with the setup suite.

## 11. Integration checks (serial, `resource:integration-build`, `packages/setup/cordis.patch.yml`, `packages/setup/node_modules/@dsh-studio/`)

- [ ] 11.1 With live reviews settled, regenerate and build the setup using `pnpm gen` and `pnpm build`. Verify the generated configuration and vendored output, commit the generated changes and pin the integration revision.
- [ ] 11.2 In isolated single-change and thirteen-change runs verify full task accounting, six-way fan-out and the eight-plus-one close and refill sequence. Confirm first-call authorization, pre-checkpoint dispatch and two-worktree review through PASS without owner reminders, duplicate writers, lost tasks or post-stop admissions.
- [ ] 11.3 Compare the same workload with existing behavior. Record p95 decision and review admission latencies, maximum reconciliation interval, elapsed delivery time, avoidable idle capacity, waits, retries and model consumption. Check the two-second, five-second and five-second bounds respectively.
- [ ] 11.4 Verify the enabled setup and its off switch in a throwaway profile. Confirm rollback preserves pending work, existing manual workflows and current approvals.
- [ ] 11.5 After live reviews settle, verify generated output through `pnpm gen:check` and `pnpm validate:repo`. Run one `pnpm check` at the pinned integration revision with `VITEST_MAX_WORKERS` unset and confirm `git diff --exit-code` shows no build drift.
- [ ] 11.6 Run `openspec validate add-continuous-parallel-execution --strict` on the final plan. Verify the capability set, retained scenarios and closure of the five intake findings against the current whole-spec review.
