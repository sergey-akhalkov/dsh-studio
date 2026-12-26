# Spec Delta

## Purpose

Give users immediate feedback when opening a chat or stopping a turn, and show what the session is waiting for while preserving their input.

## ADDED Requirements

### Requirement: Editable draft on opening a session

Opening a blank session SHALL display an editable composer on the first rendered frame after the click. The client SHALL preserve text entered while connecting, including through a connection failure and retry.

#### Scenario: The host takes time to connect

- **WHEN** the user opens a blank session and the host response is delayed
- **THEN** the first frame shows a composer that accepts input, and the connected session retains exactly what the user typed

#### Scenario: Opening fails and is retried

- **WHEN** the connection fails after the user has typed a draft
- **THEN** the editor shows the failure, keeps the draft editable, and retains it when the user retries

### Requirement: Immediate Stop feedback bound to the turn

Pressing Stop on a running turn SHALL display “Stopping…” on the first rendered frame. Repeated clicks while cancellation is pending SHALL be safe. The host acknowledgement means cancellation was requested. Only authoritative session state SHALL establish that the turn ended.

#### Scenario: Acknowledgement precedes completion

- **WHEN** the user presses Stop twice and the host accepts cancellation while an operation is still exiting
- **THEN** the first frame acknowledges the click, the repeated click has no additional effect, and the turn remains visibly stopping until its end is observed

#### Scenario: An earlier turn replies late

- **WHEN** a later turn is active and a cancellation reply or end event arrives for the previous turn
- **THEN** the later turn keeps its own status and Stop control

### Requirement: Preparation and model wait are distinguishable

The running status SHALL distinguish local step preparation from waiting for the model’s first response. The transition to model wait SHALL follow the model request for that step.

#### Scenario: The first step is delayed locally

- **WHEN** a turn has started and its first step is still being prepared
- **THEN** the user can see that DSH is preparing the step, even while the elapsed time increases

#### Scenario: The provider is slow to respond

- **WHEN** DSH has issued the step’s model request and the first response chunk has yet to arrive
- **THEN** the user can distinguish that wait from local preparation

### Requirement: Cancellation preserves user input

Stopping a turn SHALL preserve the editable draft and every message still pending for delivery, in its existing order and delivery state. Cancellation and its acknowledgement MUST NOT consume or duplicate pending messages.

#### Scenario: Messages are waiting when Stop is pressed

- **WHEN** the user stops a turn with an unsent draft and two messages pending
- **THEN** after cancellation the draft is intact and both messages remain pending exactly once in their original order

### Requirement: Controlled-bench responsiveness

On the controlled bench, p95 SHALL be at most 100 ms from each Open or Stop click to its visible response, 1 s from Open to an empty chat ready to send, and 5 s from `turn/start` to the first `step/start`. External model latency SHALL be measured separately.

#### Scenario: Compare two history sizes

- **WHEN** the same bench exercises a small history and a large history under otherwise equivalent conditions
- **THEN** each history size meets each p95 threshold independently, request-to-first-chunk latency is reported separately, and exceeding a threshold in either history size or leaving a target unmeasured excludes successful acceptance
