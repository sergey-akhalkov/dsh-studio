# Spec Delta

## ADDED Requirements

### Requirement: Always-on batch review dispatch

The existing `dsh-studio:working-principles` system-prompt section SHALL direct the agent
to issue one `workflows(action: "start", all: true)` call per wave of review units due for
the calling session in its workspace.

The instruction MUST be available with the default installed setup without loading a skill,
starting a workflow, or adding project-local instructions. The contribution SHALL retain
its existing opt-out and suspension behavior and its 1,575 estimated-token budget.

#### Scenario: An unrelated project receives both tactics

- **WHEN** a session starts with the default installed setup in a project without repository-specific review guidance and with no active workflow runs
- **THEN** the assembled working contract contains the batch invocation and the instruction to start a lane's task or section review in its own worktree before merge
- **AND** neither instruction requires a skill invocation

#### Scenario: Several units are due together

- **WHEN** the calling session has several review units due in the same workspace
- **THEN** the contract directs one `workflows(action: "start", all: true)` call for that wave
- **AND** it does not direct a sequence of individually awaited starts

#### Scenario: The working contract is disabled

- **WHEN** the working-principles row has `alwaysOn: false`
- **THEN** the working contract contributes neither instruction to the assembled prompt
- **AND** its on-demand skills remain available under the existing rules

#### Scenario: The registered contribution stays bounded

- **WHEN** the registered section is rendered with the operational, reversible, or disabled assumption policy
- **THEN** each rendering including its footer occupies at most 6,300 UTF-8 bytes
- **AND** the dispatch guidance adds no separate always-on section

### Requirement: Always-on lane worktree review

The same `dsh-studio:working-principles` section SHALL direct the agent to start a lane's
task or section review from that lane's own worktree before merging the lane.

The instruction MUST reach a session with the default installed setup without loading a
skill or adding project-local instructions.

#### Scenario: A lane has its own checkout

- **WHEN** a lane's task or section becomes eligible for review while its changes remain in its own worktree
- **THEN** the contract directs the review start from that worktree before integration
- **AND** it does not wait for the lane to be merged into the integration checkout
