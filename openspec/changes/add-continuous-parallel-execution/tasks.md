# Tasks

Run `openspec validate add-continuous-parallel-execution --strict` and obtain current whole-spec PASS before implementation. Use a throwaway DSH home, isolated Git repository and fake changes for all runtime tests. No live profiles, home cleanup or live-host reloads.

Complete group 1 first. Commit the change and tested contracts before dispatch. Start independent portions of groups 2–10 in sibling worktrees as soon as their inputs are committed. Group 2 owns Host wiring throughout. Group 10 gates enablement on candidate evidence. Only group 11 owns generated integration output.

Use narrow checks per handoff, lead-only ticks and immediate scoped Workflows reviews for every due checked section. Require committed current task PASS records, spec PASS and applicable integration PASS. Before archive synchronize accepted deltas and run `pnpm reviews:check --change add-continuous-parallel-execution`. Archive and merge retain separate authorization.

## 1. Stage 0 and shared contracts (`packages/plugin-workflows/test/execution/probe.test.ts`, `packages/plugin-workflows/test/execution/fixtures.ts`, `packages/plugin-workflows/src/host/execution/contracts.ts`, `docs/workflows.md`)

- [ ] 1.1 Assert isolation and record actual Host, runtime, configuration and available enforcement primitives. Test structured, plain prompt and goal provenance, including user-role settlement notices and missed model registration. Verify zero pre-registration mutation through edit, write, shell, run_code, delegated and other reachable tools or fail the route.
- [ ] 1.2 Probe sibling activation, actual cwd, parent, child, run, start, exit and failure. Demonstrate successor admission while busy, waiting and between turns without a lead call or root wake. Contrast parent and caller delivery, offline parents, drain, restart and cancellation.
- [ ] 1.3 Prove actual authorized lead return after close and restart for goal and goal-less requests. Drive handoff, lead tick, named review, findings, fix, PASS and next wave without reminders. Verify blocked fallback on denied continuation, exhausted budget, missing context and stop.
- [ ] 1.4 Exercise default eight-child saturation, six writers plus assessment and review, multiple trees and an isolated twelve-slot tree. Measure limits, transient retry, resident occupancy and cleanup through actual start. Probe resident reuse, cold resume, incompatible replacement, legal names, exact tags and lost delivery.
- [ ] 1.5 Race linked reservations, crash during submission and stop during preparation. Verify exclusive handoff, both assignment resolvers before and after checkpoints and actual review context. Document positive and negative evidence, unsupported routes, deployment limits, recovery, controls and rollback. In `docs/workflows.md` document the 1–900 second interval, default and rationale, event triggers, suspended waits, Flash route and cost accounting.
- [ ] 1.6 Freeze authorization, inventory, assessment, child, reservation, attempt, continuation, snapshot, handoff, action, failure and status contracts with clock, Git, provider and hidden-opportunity fixtures. Compile a Host import of `./execution/contracts.js` in an isolated fixture using `packages/plugin-workflows/tsconfig.json` without widening the project. Commit and verify sibling loading. Record the capability decision before proceeding.

## 2. Scope and Host wiring (`packages/plugin-workflows/package.json`, `packages/plugin-workflows/src/host/index.ts`, `packages/plugin-workflows/src/host/tools.ts`, `packages/plugin-workflows/src/host/execution/scope.ts`, `packages/plugin-workflows/test/tools.test.ts`, `packages/plugin-workflows/test/execution/scope.test.ts`)

- [ ] 2.1 Bind automatic intake to complete owner outcomes before any managed write. Test one or several changes, pinned active inventory, standalone paths, goals, clarification, partial A of A+B+C, expansion, stale plans, replay and opaque tool denial with no unauthorized effects.
- [ ] 2.2 Implement begin, status and stop with bounded contracts. Test idempotence, invalid selectors, foreign callers, redaction, restrictions, missing capabilities and disabled settings. Implement Host configuration validation, including omitted, valid and invalid `continuousExecution.assessmentIntervalSeconds` values and field diagnostics.
- [ ] 2.3 Wire every milestone, deadline, teardown, direct stop, lead return and both independent completion checks. Assert no missing triggers on idle closes, no execution on exploration, no overlapping root turns and no admissions after stop.
- [ ] 2.4 Add `lib/execution/*.js` and `lib/execution/*.d.ts` to Workflows manifest `files`. Verify both patterns cover nested Host output.

## 3. Repository reservations (`packages/plugin-workflows/src/host/execution/registry.ts`, `packages/plugin-workflows/src/host/execution/worktrees.ts`, `packages/plugin-workflows/src/host/lane-roots.ts`, `packages/plugin-workflows/test/execution/ownership.test.ts`)

- [ ] 3.1 Implement authenticated atomic coordination under the Git common directory. Race sessions and verify one winner, one charge, durable stops and safe recovery from missing, corrupt, stale and unauthenticated records.
- [ ] 3.2 Verify canonical containment, directory ancestry, aliases, sibling prefixes, branches, roots and base revisions. Reject collisions and preserve foreign or dirty worktrees.
- [ ] 3.3 Test root reservation before activation, failed preparation, safe reuse and atomic transfer from a broad owner to disjoint subsets without double charging or lost work.

## 4. Scheduling and activation (`packages/plugin-workflows/src/host/execution/scheduler.ts`, `packages/plugin-workflows/src/host/execution/dispatch.ts`, `packages/plugin-workflows/src/host/subagent-adapter.ts`, `packages/plugin-workflows/src/host/lanes.ts`, `packages/plugin-workflows/test/execution/dispatch.test.ts`)

- [ ] 4.1 Implement immediate refill and five-second reconciliation. Prove six starts in one pass, no wave barrier, fairness, stricter job limits and correct behavior on lost, duplicate or concurrent events.
- [ ] 4.2 Account for actual tree and repository occupancy, headroom and compatible reuse. Test eight-plus-one across trees, six-plus-one at stock capacity, foreign children, shrinking limits, cleanup, review bursts, transient failures and immediate invalidation of stale waits.
- [ ] 4.3 Bind exact tags and child identities before submission. Test resident claim, cold run, new activation, wrong root or parent, duplicate or stale attempts, lost acknowledgment, exited worker and reservation transfer. Exercise both start resolvers on ordinary, pre-checkpoint, overflow and late lanes.

## 5. Whole-scope planning (`packages/plugin-workflows/src/host/execution/planning.ts`, `packages/plugin-workflows/src/host/execution/dependencies.ts`, `packages/plugin-workflows/test/execution/planning.test.ts`, `packages/plugin-workflows/test/execution/continuous.test.ts`)

- [ ] 5.1 Implement bounded read-only whole-scope assessment and independent coverage checks. Test coarse plans, all-busy and unchanged inputs, partial and stale results, evidence-free serial claims, missing work, slow planners and the proven empty remainder. Verify the actual Flash route and no silent fallback. Cover lead-only implementation with permitted review and a full child ban with lead assessment and blocked mandatory review until authenticated resolution.
- [ ] 5.2 Verify child partitions, shared outputs, overlap and cycle handling, contract versus behavior dependencies and actual worker revision. Release two interface consumers early while holding a behavior consumer and any consumer missing the commit.
- [ ] 5.3 Build the mandatory multi-wave acceptance test in D6 against an independent oracle. Assert exact trigger coverage, two later hidden splits, safe handoff, actual concurrent starts and completion coverage. Show that each specified negative control fails.
- [ ] 5.4 With a controlled clock verify four expiries per quiet default hour, a shorter configured interval, immediate and coincident events, persistent deadlines, overdue coverage, suspension during sole verified waits, immediate assessment on release and no timer after stop or completion.

## 6. Recovery and cancellation (`packages/plugin-workflows/src/host/execution/recovery.ts`, `packages/plugin-workflows/src/host/execution/stop.ts`, `packages/plugin-workflows/test/execution/recovery.test.ts`)

- [ ] 6.1 Reconcile durable attempts, deadlines, parent context, Git, review and authorization across crashes before and after acceptance. Verify no lost work, duplicated writers, repeated lead turns or repeated integrations.
- [ ] 6.2 Resume or replace released workers and drive eligible lead obligations. Test context exhaustion, missing reports, absent parent, restoration, expired budget, uncertain liveness and bounded failure.
- [ ] 6.3 Race stop against assessments, wake delivery, preparation, retry, handoff, review, integration and restart. Assert zero post-stop admissions and preserved dirty work, reviews and pending obligations.

## 7. Review and integration (`packages/plugin-workflows/src/host/execution/reviews.ts`, `packages/plugin-workflows/src/host/execution/integration.ts`, `packages/plugin-workflows/test/execution/reviews.test.ts`, `packages/plugin-workflows/test/execution/integration.test.ts`)

- [ ] 7.1 Verify exclusive sibling handoff, serialized lead ticks, two independent sections through portable PASS and two subsets of one section through one current review unit. Reject missing local ticks, mismatched code, conflicting plans and live owners.
- [ ] 7.2 Verify immediate named starts with passive autostart off, unrelated units untouched, manual deduplication, restricted definitions, bounded retries, corrected eligibility, unchanged findings and no invented approvals. With task text and ticks unchanged, prove a verified code-only fix after FINDINGS starts exactly one independent round through PASS despite replay or restart. Expect no new round without a fix or with unrelated edits.
- [ ] 7.3 Serialize shared targets and verify combined evidence at each boundary. Test snapshot independence, live review exclusion, archive and exact-pair merge authority, missing approvals and invalidation on revision change.

## 8. Bottlenecks and gates (`packages/plugin-workflows/src/host/execution/bottlenecks.ts`, `packages/plugin-workflows/src/host/execution/metrics.ts`, `packages/plugin-workflows/src/host/gates.ts`, `packages/plugin-workflows/src/host/engine-gates.ts`, `packages/plugin-workflows/src/host/parity.ts`, `packages/plugin-workflows/test/execution/bottlenecks.test.ts`, `packages/plugin-goal-continuity/src/host/index.ts`, `packages/plugin-goal-continuity/test/managed-checkpoint.test.ts`)

- [ ] 8.1 Test bottleneck assessment at every milestone, confirmed progress versus stalls, released contracts, ineffective remedies retaining age, owner decisions and bounded investigations. Verify thirty avoidable slot-seconds for three eligible slots over ten seconds and zero for genuine waits. Measure D15 trigger counts, actual tokens including retries, missing usage, useful splits and drift without double charging.
- [ ] 8.2 Bind deterministic checkpoint coverage to both gates and resolvers. Test eight live plus one waiting, live overflow, blocked and newly discovered lanes, omitted workers, mismatched fingerprints, stale digests, membership races and no checkpoint wake.
- [ ] 8.3 Test deferred close without fabricated remedy, refusal charge or age reset, expiry, subsequent start with both IDs, reuse without start credit, ordinary decisions, caps and stale evidence. Verify retro ownership and legacy silence. Exercise six live plus one waiting, release before close, confirmed start and membership refresh at sequences 10–12. Verify both gates accept once and reject changed actions or forged lineage. Capacity expiry alone makes no model call.
- [ ] 8.4 Refuse done before persistence and linked goal completion from intake through final evidence. Test incomplete scope without task review, unchecked tasks, recovery, planning, handoff and integration gaps, unrelated goals, normal guard parity and successful zero-remainder close.

## 9. Execution visibility (`packages/plugin-workflows/src/host/projection.ts`, `packages/plugin-workflows/src/host/api.ts`, `packages/plugin-workflows/src/client/`, `packages/plugin-workflows/test/execution/visibility.test.ts`)

- [ ] 9.1 Test bounded complete traversal, assessment coverage, missing observations, redaction, aggregate foreign pressure and mutation-free status and timeline reads. Verify interval, suspension, route and separate timer and event usage.
- [ ] 9.2 Show owners, worktree identities, actual capacity, queues, reasons, deadlines, remedy outcomes, review stages and lead obligations. Verify accessibility in Chromium through DSH Computer use on a throwaway Web host.

## 10. Guidance and rollout (`packages/plugin-working-principles/assets/working-principles/contract.md`, `packages/plugin-working-principles/test/`, `packages/setup/defaults.yml`, `openspec/config.yaml`, `packages/plugin-workflows/test/execution/setup.test.ts`)

- [ ] 10.1 Update managed and manual guidance for reassessment, assignment, waiting, lead ticks and fallback. Run prompt tests for all policy renderings, Team, sequential and unmanaged work within budget.
- [ ] 10.2 Build and generate an isolated candidate fixture in that order after live reviews settle. Run `pnpm gen:check` and candidate acceptance before enablement for single and multiple changes, hidden splits, provider pressure, lead return, interruption, stop and stricter backlog limits. Assert negative controls fail and unsupported configurations stay disabled.
- [ ] 10.3 Only after positive capability and acceptance evidence enable the verified setup defaults. Assert `assessmentIntervalSeconds: 900`, ceiling eight, `reviewers.flash` using `spawn`, `deepseek-flash` and `reasoningEffort: max`, unchanged pool policy, passive autostart, reviewer, checkpoint and continuity settings and preservation of every unrelated field.

## 11. Integration checks (serial, `resource:integration-build`, `packages/plugin-workflows/lib/`, `packages/plugin-goal-continuity/lib/`, `packages/setup/cordis.patch.yml`, `packages/setup/node_modules/@dsh-studio/`)

- [ ] 11.1 With live reviews settled run `pnpm build`, then `pnpm gen` and `pnpm gen:check`. Verify current Host and Client bytes and nested JS and declarations. Load Workflows and exercise scheduler initialization directly from the isolated generated setup without workspace fallback. Commit generated output and pin only after these checks pass.
- [ ] 11.2 Repeat isolated single-change and thirteen-change acceptance on the generated candidate. Verify automatic full intake, pre-checkpoint assignment, six-way fan-out, eight-plus-one refill, both late splits and sibling review through PASS without reminders, duplicates, omissions or post-stop admissions.
- [ ] 11.3 Compare identical inputs with existing behavior. Enforce two-second p95 decisions, five-second maximum reconciliation gaps, five-second p95 review admission and reserved activation within five seconds, immediate events, a 900-second default quiet ceiling and coverage or visible overdue status within 60 seconds. Record D15 drift, waits, elapsed delivery, retries, avoidable idle time, timer versus event counts, tokens and useful splits per 1,000 tokens. Fail on missed bounds.
- [ ] 11.4 Verify enabled and disabled behavior, capability loss and rollback in an isolated profile. Confirm manual workflow parity, preserved approvals and recoverable pending work.
- [ ] 11.5 After live reviews settle run `pnpm gen:check`, `pnpm validate:repo` and one `pnpm check` at the pinned revision with `VITEST_MAX_WORKERS` unset. Confirm `git diff --exit-code` shows no build drift.
- [ ] 11.6 Run `openspec validate add-continuous-parallel-execution --strict` on the final plan. Verify all five deltas, retained scenarios and current whole-spec review coverage. Check IF-1 through IF-9 in `design.md` under `Intake findings` against their named requirements and mapped test evidence.

The planning review establishes the required behavior. Runtime capability, the actual assessment route, uninterrupted lead return, pre-write enforcement, drift timing and net token savings remain unverified until implementation and acceptance.
