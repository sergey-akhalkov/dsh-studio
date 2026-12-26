# Spec Delta

## MODIFIED Requirements

### Requirement: Bounded escalation and automatic turn reset

The guard SHALL bound interventions per turn. After the configured number, it SHALL reset the turn without user action at the step-end boundary, after the step's tool calls and results settle: cancel with a hook cause and, for a non-goal turn, start a follow-up turn whose reset notice restates the state and asks for the next concrete action. For a goal-controller-managed round, the guard SHALL cancel or interrupt the repeating turn, MUST preserve settled tool results and pending user input, MUST NOT start an independent follow-up turn, and SHALL report the interruption or reset to the Goal Controller as failure evidence so the controller schedules diagnosis or a changed approach. Non-goal execution SHALL retain the existing follow-up reset behavior unchanged. It MUST stop resetting after the configured budget of resets without a completed tool call and leave a clear stop reason.

#### Scenario: Intervention limit resets the turn

- **WHEN** a non-goal turn reaches the configured intervention limit without recovery
- **THEN** the guard waits for the step-end boundary, cancels the turn, and a follow-up turn starts
  with the reset notice

#### Scenario: Managed goal round does not start a follow-up

- **WHEN** a goal-controller-managed round reaches the configured intervention limit without recovery
- **THEN** the guard cancels or interrupts the turn at the step-end boundary, preserves settled
  tool results and pending user input, starts no follow-up turn, and reports the interruption or
  reset to the Goal Controller as failure evidence, which schedules diagnosis or a changed approach

#### Scenario: Non-goal execution keeps its follow-up

- **WHEN** a non-goal turn reaches the configured intervention or reset limit
- **THEN** the guard keeps its existing recovery notice and follow-up reset behavior unchanged

#### Scenario: A completed tool call survives the reset

- **WHEN** the intervention limit is reached after a tool call completed and its result was committed
- **THEN** the reset does not discard that call or result, and the follow-up turn or the
  controller-scheduled next round starts from the settled history

#### Scenario: Reset limit stops the retries

- **WHEN** the configured number of resets without a completed tool call is reached and the loop
  persists
- **THEN** the guard stops the turn with a reason that names the repeated line, the limits, and the
  absence of a completed tool call

#### Scenario: Zero reset limit stops the turn

- **WHEN** `maxResetsPerSession` is 0, the notice limit is spent, and a repetition follows a completed
  tool call
- **THEN** the guard final-stops the turn with a reason that says turn resets are disabled and starts
  no follow-up

#### Scenario: Recovery ends the escalation

- **WHEN** the model takes a constructive step after a cut and does not repeat the line
- **THEN** the guard does not escalate for that turn

### Requirement: Reset boundary preserves user input

The guard MUST reset only at the step-end boundary, after the step's tool calls and results settle. It MUST NOT cancel from `agent/pre-step`. At that boundary it cancels with `keepInbox`, then defers its inbox writes (its own notice removal and, outside a goal-controller-managed round, the follow-up) until the step-end session-event publication unwinds; it MUST NOT mutate an inbox inside that callback. Completed tool calls and their results and pending user input MUST survive the reset. In a goal-controller-managed round the guard MUST NOT start a follow-up turn; it SHALL report the interruption or reset to the Goal Controller as failure evidence instead. User messages MUST be delivered exactly once.

#### Scenario: Queued user steering survives

- **WHEN** user steering is pending alongside the guard's recovery notice and the intervention limit
  is reached
- **THEN** the guard removes only its own notice, keeps the user message, and the follow-up turn or
  controller-scheduled next round delivers it exactly once

#### Scenario: Every step has a completed tool call

- **WHEN** every response contains a completed non-concluding tool call before repeated reasoning and
  the configured reset limit is positive
- **THEN** the step-end boundary still triggers the reset, and the completed tool call restores the
  reset budget so the unproductive final-stop limit is not reached

#### Scenario: Follow-up starts after publication

- **WHEN** the reset fires at the step-end event on a non-goal turn
- **THEN** the follow-up insertion happens after the session-event publication unwinds and starts
  exactly once

#### Scenario: Managed reset reports without starting a follow-up

- **WHEN** the reset fires at the step-end event in a goal-controller-managed round
- **THEN** the guard starts no follow-up turn, removes only its own notice after publication unwinds,
  keeps pending user input for exactly-once delivery, and reports the reset to the Goal Controller
  as failure evidence

#### Scenario: No pre-step cancellation

- **WHEN** the intervention limit is reached before a step
- **THEN** the guard lets the step run and does not cancel before its messages are admitted
