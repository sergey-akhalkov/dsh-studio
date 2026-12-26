# Proposal

## Why

Independent implementation work frequently remains undiscovered or idle after the initial delegation wave. Existing prompts and checkpoint gates cannot ensure that the entire remaining owner request is reconsidered when work finishes, resources become available, earlier dependencies disappear or a seemingly sequential assignment becomes divisible.

## What Changes

- Add a Host-owned continuous execution scheduler to `@dsh-studio/plugin-workflows`.
- Automatically register the complete authorized implementation outcome before substantive managed writes, independently of model-issued registration, goal adoption and checkpoint thresholds.
- Maintain an authenticated inventory of every requested outcome and its remaining implementation, planning, recovery, verification, review and integration obligations.
- Reassess the entire remaining outcome and bottlenecks immediately at every execution milestone and after each quiet interval of active work (configurable up to the 900-second default), even with an unchanged plan or full writing pool. Use a bounded read-only DeepSeek Flash subagent by default within owner restrictions.
- Challenge existing lane boundaries, dependencies and serial decisions throughout execution. Discover independently assignable subsets within existing OpenSpec sections.
- Automatically dispatch compatible independent work, preferentially reuse suitable subagents and continuously refill available capacity without waiting for a wave boundary.
- Coordinate writing capacity, shared runtime capacity, assignment ownership and recovery across participating sessions sharing a repository.
- Preserve review and assessment capacity under the DSH shared child limit.
- Trigger authorized bottleneck remedies and verify their actual effects.
- Establish a verified continuation path for lead-exclusive decisions, task ticks and review handoffs after an intermediate close.
- Submit eligible managed reviews through the existing Workflows review authority and return findings to accountable owners.
- Preserve outstanding work through context exhaustion, worker failure and recoverable Host interruptions.
- Prevent execution completion, managed `done` checkpoints and linked goal completion while any authorized obligation remains unresolved.
- Expose assessment freshness, coverage gaps, assignment evidence, available capacity and outstanding obligations through existing workflow and checkpoint surfaces.
- Require isolated runtime capability probes and multi-wave acceptance tests that detect regression to sequential execution after successful initial fan-out.
- Deliver verified behavior through the portable setup with an initial repository-wide ceiling of eight concurrent writing lanes.

## Capabilities

### New Capabilities

- `continuous-parallel-execution` — authorized outcome registration, recurring semantic reassessment, continuous scheduling, resource coordination, dependency management, worker reuse, bottleneck resolution, recovery, cancellation and delivery measurements.

### Modified Capabilities

- `workflows` — managed execution configuration, model-facing actions, milestone processing, lead continuation, authenticated assignment evidence, execution-owned review requests and independent completion checks.
- `work-checkpoints` — complete managed execution coverage, authenticated assignment continuity, bounded capacity deferral and completion verification.
- `workflow-observability` — bounded execution progress, assessment freshness, runtime pressure and outstanding lead obligations in existing workflow surfaces.
- `session-guidance` — working-principles guidance for managed execution, recurring decomposition, verified waiting and manual fallback.

## Impact

- **Workflows Host** — lifecycle observation, tool registration, scheduling, assignments, worktree preparation, assessment, review submission and recovery under `packages/plugin-workflows/src/host/`.
- **Workflows Client** — existing Workflows and timeline surfaces under `packages/plugin-workflows/src/client/`.
- **Shared contracts** — typed authorization, inventory, assessment results, execution child identities, assignment attempts, handoff reports, checkpoint coverage and bounded status projections.
- **Goal continuity** — `packages/plugin-goal-continuity/src/host/index.ts` consumes confirmed execution observations and validates managed checkpoint coverage. Existing goal supervision and continuation authority remain unchanged.
- **Working principles** — `packages/plugin-working-principles/assets/working-principles/contract.md` and `openspec/config.yaml` distinguish managed execution from manual delegation within existing prompt budgets.
- **Setup** — `packages/setup/defaults.yml` and generated plugin and setup artifacts deliver the verified configuration.
- **Documentation** — `docs/workflows.md` documents activation, runtime support, guarantees, limits, recovery and rollback.
- **Runtime state** — private repository-local execution coordination shared by linked Git worktrees.
- **Verification** — controlled scheduler tests, isolated DSH capability probes, concurrent ownership tests, failure injection, continuous-concurrency acceptance and comparative delivery measurements, including timer and event assessment counts, token costs and useful splits.

Existing review approval, authenticated evidence, archive authorization, goal supervision and workspace coordinator authority remain unchanged. The change introduces no independent review authority, external scheduling service or additional publication permission.
