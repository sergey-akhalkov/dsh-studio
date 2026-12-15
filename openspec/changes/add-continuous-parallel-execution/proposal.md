# Proposal

## Why

Independent implementation work frequently remains undiscovered or idle until the owner reminds the lead agent to delegate, prepare worktrees, start reviews or remove bottlenecks. Existing prompts and checkpoint gates cannot continuously dispatch available work while the lead agent is occupied.

## What Changes

- Add a Host-owned continuous execution scheduler to `@dsh-studio/plugin-workflows`.
- Register the authorized implementation scope before substantive managed writes, without requiring an orchestration prompt or a checkpoint threshold.
- Inventory remaining work across one or multiple changes, perform bounded parallel planning and maintain a unified dependency graph.
- Automatically dispatch compatible independent lanes into isolated sibling Git worktrees and refill available capacity as workers finish.
- Coordinate writing capacity, lane ownership and assignment recovery across participating sessions sharing a repository.
- Detect avoidable idle capacity and material bottlenecks, initiate authorized remedies and verify their effects.
- Submit eligible managed reviews through the existing workflow review authority and return findings to accountable owners.
- Preserve unfinished work through context exhaustion, worker failure and recoverable Host interruptions.
- Expose observed execution progress, resource availability and blocking dependencies through existing workflow and checkpoint surfaces.
- Verify DSH runtime capabilities before enabling unattended execution guarantees.
- Deliver the verified behavior through the portable setup with an initial repository-wide limit of eight concurrent writing lanes.

## Capabilities

### New Capabilities

- `continuous-parallel-execution` — [openspec/specs/continuous-parallel-execution/spec.md](../../specs/continuous-parallel-execution/spec.md) — authorized scope registration, continuous scheduling, resource coordination, dependency management, bottleneck resolution, recovery, cancellation and delivery measurements.

### Modified Capabilities

- `workflows` — [openspec/specs/workflows/spec.md](../../specs/workflows/spec.md) — managed execution configuration, model-facing actions, Host-started worker attribution and execution-owned review requests.
- `work-checkpoints` — [openspec/specs/work-checkpoints/spec.md](../../specs/work-checkpoints/spec.md) — observed managed execution state in existing checkpoint requests.
- `workflow-observability` — [openspec/specs/workflow-observability/spec.md](../../specs/workflow-observability/spec.md) — bounded execution progress and bottleneck visibility in existing workflow surfaces.
- `session-guidance` — [openspec/specs/session-guidance/spec.md](../../specs/session-guidance/spec.md) — working-principles guidance for managed delegation and manual fallback.

## Impact

- **Workflows Host** — `packages/plugin-workflows/src/host/`, including lifecycle observation, tool registration, scheduling, assignments, worktree preparation, review submission and recovery.
- **Workflows Client** — existing Workflows and timeline surfaces under `packages/plugin-workflows/src/client/`.
- **Shared contracts** — typed execution state, planner results, assignment attempts, handoff reports and bounded status projections.
- **Goal continuity** — `packages/plugin-goal-continuity/src/host/index.ts` receives confirmed execution observations for checkpoint requests. Goal supervision and checkpoint ownership boundaries remain unchanged.
- **Working principles** — `packages/plugin-working-principles/assets/working-principles/contract.md` and `openspec/config.yaml` distinguish managed execution from manual delegation.
- **Setup** — `packages/setup/defaults.yml` and generated plugin and setup artifacts deliver the verified defaults.
- **Documentation** — `docs/workflows.md` documents activation, runtime support, guarantees, limits, recovery and rollback.
- **Runtime state** — private repository-local execution coordination shared by linked Git worktrees.
- **Verification** — controlled scheduler tests, isolated DSH capability probes, concurrent ownership tests, failure injection, live acceptance and comparative delivery measurements.

Existing review approval, authenticated evidence, archive authorization, goal supervision and workspace coordinator authority remain unchanged. The change introduces no independent review authority, external scheduling service or additional publication permission.
