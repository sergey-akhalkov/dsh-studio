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
