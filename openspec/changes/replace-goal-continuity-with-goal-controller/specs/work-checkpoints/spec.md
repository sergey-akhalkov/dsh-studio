# Spec Delta

## MODIFIED Requirements

### Requirement: Goal rounds

The existing checkpoint trigger and close rules SHALL apply to goal rounds through the same turn-close path. A checkpoint SHALL record progress and remain available through the session log. A `done` outcome SHALL request completion verification. A checkpoint MUST NOT change goal state, determine continuation, validate a blocker, establish completion or initiate a goal round. The Goal Controller SHALL evaluate continuation independently after the turn closes.

#### Scenario: Goal round close

- **WHEN** a goal round reaches turn close and satisfies the substantial-pause trigger
- **THEN** the ordinary checkpoint requirement applies with its existing exemptions and close rules

#### Scenario: Continuation

- **WHEN** a checkpoint is recorded and the goal round closes
- **THEN** the controller independently evaluates the next action, the checkpoint neither starts nor suppresses another round, and any subsequent round can read the checkpoint through the session log

#### Scenario: Block review

- **WHEN** the same goal round records a checkpoint and proposes a blocker
- **THEN** the controller validates the proposed owner-only dependency independently of the checkpoint, whose outcome cannot grant or deny the blocker

#### Scenario: No separate trigger

- **WHEN** a goal round ends
- **THEN** no additional goal-round-specific checkpoint is required

### Requirement: Configuration and off switch

The checkpoint SHALL be enabled by default with `minToolCalls`, `requireWrite`, `maxBlocks`,
`enforceParallel`, `maxMessageChars`, `stepInterval` (default 40), `bottleneckAge` (default 2),
`laneStaleCheckpoints` (default 2), and `periodic` (default false), validated fail-loud; unknown or
out-of-range fields SHALL fail plugin load with a field diagnostic. `checkpoint.enabled: false`
SHALL disable only the checkpoint. In setup controller mode the Goal Controller owns goal
execution and the legacy supervisor and block review MUST NOT run; disabling the checkpoint leaves
Goal Controller execution unchanged. In standalone legacy mode, when the `goal-continuity` package
runs without the Goal Controller and `supervise` is not disabled, `checkpoint.enabled: false`
SHALL leave continuity supervision and block review running. Disabling the plugin row or
`enabled: false` SHALL disable the checkpoint and, in standalone legacy mode, continuity
supervision and block review with it; in setup controller mode it MUST NOT disable the Goal
Controller.

#### Scenario: Default configuration

- **WHEN** a profile mounts the row with default configuration
- **THEN** the checkpoint is enabled with the documented defaults, including `stepInterval: 40`,
  `bottleneckAge: 2`, `laneStaleCheckpoints: 2`, and `periodic: false`

#### Scenario: Configurable interval

- **WHEN** the profile sets `stepInterval` to 25
- **THEN** the mid-turn trigger uses 25 steps

#### Scenario: Configurable thresholds

- **WHEN** the profile sets `bottleneckAge` to 3 and `laneStaleCheckpoints` to 1
- **THEN** the age refusal and the stale-lane evidence use those values

#### Scenario: Invalid step interval

- **WHEN** `stepInterval` is zero, negative, or not an integer
- **THEN** plugin load fails with a field diagnostic

#### Scenario: Invalid threshold

- **WHEN** `bottleneckAge` or `laneStaleCheckpoints` is zero, negative, or not an integer
- **THEN** plugin load fails with a field diagnostic

#### Scenario: Invalid periodic switch

- **WHEN** `periodic` is not a boolean
- **THEN** plugin load fails with a field diagnostic

#### Scenario: Section disabled

- **WHEN** `checkpoint.enabled` is false in the setup with the Goal Controller active
- **THEN** no checkpoint runs, legacy continuity supervision and block review do not run, and the Goal Controller remains the execution owner

#### Scenario: Section disabled in standalone legacy mode

- **WHEN** `checkpoint.enabled` is false in the standalone legacy `goal-continuity` package without the Goal Controller and `supervise` is true or omitted
- **THEN** no checkpoint runs while continuity supervision and block review still run

#### Scenario: Row disabled

- **WHEN** the plugin row is disabled or `enabled` is false
- **THEN** no checkpoint runs; in standalone legacy mode continuity supervision and block review also do not run, while the setup's Goal Controller is unaffected

#### Scenario: Invalid field

- **WHEN** a checkpoint field is unknown, mistyped, or outside its range
- **THEN** plugin load fails with a field diagnostic
