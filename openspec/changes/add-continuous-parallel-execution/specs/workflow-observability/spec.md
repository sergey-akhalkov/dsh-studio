## ADDED Requirements

### Requirement: Managed execution progress

The existing Workflows view and timeline SHALL present bounded, read-only execution progress for the requesting workspace, including scope coverage, lane and worktree ownership, capacity, queues, limiting dependencies, remedy outcomes and pending owner decisions.

#### Scenario: Unused capacity

- **WHEN** the owner opens an execution with spare slots and several dependent lanes
- **THEN** the view explains the limiting dependency, affected lanes and current remedy without triggering scheduling

#### Scenario: Shared repository

- **WHEN** another workspace reserves a slot in the same repository
- **THEN** the view reflects reduced capacity without disclosing the other workspace's execution records
