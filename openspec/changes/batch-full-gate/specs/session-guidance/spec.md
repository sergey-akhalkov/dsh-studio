# Spec Delta

## MODIFIED Requirements

### Requirement: Verification cost per round

The always-on working contract SHALL direct a narrow check for each intermediate commit and lane
handoff, and one full repository gate per integration batch on its pinned revision. A check SHALL
cover the revision to which its result is attributed. A longer check SHALL be launched once and
observed on the same handle. A configured verification command SHALL take precedence over this
cadence.

#### Scenario: Narrow check per intermediate commit

- **WHEN** a turn commits an intermediate fix inside one lane
- **THEN** the contract directs the check for that lane's touched paths

#### Scenario: Handoff gate matches the handoff

- **WHEN** a shared-code or plugin-only lane is handed to review or integration
- **THEN** the contract directs the scoped check for the touched paths and affected callers on the handoff revision
- **AND** passing scoped evidence for that revision satisfies the handoff

#### Scenario: The gate covers its revision

- **WHEN** code or a shipped asset changes after its applicable check passed
- **THEN** the next lane handoff needs current scoped evidence and the changed integrated revision needs a full batch gate
- **AND** a verdict-only round reuses the result for the revision already checked and runs nothing

#### Scenario: Configured command wins

- **WHEN** a profile requires a specific verification command to complete in the foreground after a code write
- **THEN** the contract directs that command as written and does not substitute a narrow check or a background run for it

#### Scenario: Long check is launched once

- **WHEN** a check is expected to outlast the interactive tool timeout
- **THEN** the contract directs launching it once as a background job and observing that job handle, not a blocking call that times out and is then relaunched

#### Scenario: Background check still running

- **WHEN** the awaited check has not finished at an observation timeout
- **THEN** the contract allows another observation of the same handle and MUST NOT direct a second launch of that check

#### Scenario: A timed-out check is not a failure

- **WHEN** a blocking check reaches the tool timeout and moves to a background job
- **THEN** the contract treats the move as an in-progress check rather than a failed verification

#### Scenario: A configured command moves to the background

- **WHEN** a configured verification command starts in the foreground and the executor moves it to a background job at the tool timeout
- **THEN** the agent observes that job to completion, keeps the gate unsatisfied by the background result, and allows one foreground retry with a sufficient timeout, or reports the gate unmet when no foreground run can complete

#### Scenario: One full gate covers the integration batch

- **WHEN** the integrator closes a batch after one or more changes have merged to `main`
- **THEN** one local `pnpm check` runs on the pinned combined commit and its result names that commit
- **AND** the batch includes every merge through that commit, including merges made by another session

#### Scenario: A merge lands during a batch gate

- **WHEN** another session advances `main` after the batch commit was pinned
- **THEN** the existing run finishes against the pinned commit and the later merge awaits the next batch gate
- **AND** sessions checking the pinned commit use the same running job

#### Scenario: The batch gate fails

- **WHEN** the full gate fails on the pinned combined revision
- **THEN** the batch remains unverified and release is blocked
- **AND** the integrator reports the failing step, uses scoped checks to isolate the cause, and obtains a full pass on the corrected combined revision

#### Scenario: Release validation supplies the full gate

- **WHEN** an authorized release closes the batch and `pnpm validate` runs on the prepared release tree
- **THEN** its included `pnpm check` supplies the full gate for that tree without a separate invocation
- **AND** the remaining release checks still apply
