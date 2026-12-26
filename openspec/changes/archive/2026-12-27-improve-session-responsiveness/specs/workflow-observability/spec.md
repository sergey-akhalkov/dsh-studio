# Spec Delta

## ADDED Requirements

### Requirement: Read-only pre-step phase durations

The existing Workflows surface SHALL show measured phase durations for the selected session, turn, and step. It SHALL distinguish time spent waiting from time spent doing work and keep model response latency separate. Timing data SHALL use the existing Workflows and DSH session journals, exclude prompt text, and leave turn execution unchanged.

#### Scenario: Attribute a slow step

- **WHEN** paired measurements are available for a step
- **THEN** the reader can distinguish tool permission and tool resolution, prompt assembly, session queue wait, trigger identity restoration, shared-access wait and hold, intent handling, and each listener’s work before and after delegation with a distinguishable listener identity
- **AND** the reader can locate the recorder’s return relative to `step/start` and inspect request-to-first-chunk latency separately
- **AND** start and end marks from the DSH session journal are paired by execution id within one turn and step, merged with the Workflows journal, and filtered to allow-listed timing fields

#### Scenario: Inspect a running turn

- **WHEN** the user opens or refreshes the phase breakdown during a turn
- **THEN** the view reads existing evidence without starting work, steering the turn, delaying its next step, or creating a separate timing log

### Requirement: Explicitly missing phase measurements

A phase without a matching start and end for the same execution SHALL be labeled “Not measured”, including when an end mark appears for another step or execution. A measured duration of zero SHALL remain distinguishable from a missing measurement.

#### Scenario: An older or interrupted step has incomplete evidence

- **WHEN** a phase has no marks or has only its start mark, even if a later step has an end mark of the same kind
- **THEN** that phase shows “Not measured” and the complete pairs for the selected step still show their measured durations
