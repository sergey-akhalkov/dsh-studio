# Proposal

## Why

The change-intake run dispatched its owned `openspec new change` call while the turn was stopping.
The host aborted the call before it reached the command. The engine recorded a failed command, marked
the run `failed`, and steered nothing: the change was never created and the owner saw a closed turn
with no result. A retry started a second intake run instead of resuming the failed one. The same flow
worked on an earlier build, so the failure grows with the run store and is not a one-off.

## What Changes

- A tool dispatch that never reached its command leaves the step `open` with its attempt count and
  keeps the run alive, so the next turn close retries it. A command that ran and failed stays
  terminal.
- An intake step verifies its own evidence before dispatching, so a command the agent already ran
  settles the step without a second dispatch.
- The pre-execute intake gate allows the agent's own `openspec new change <name>` call while its run
  waits on `create-change`, because that command is the step's action.
- A `failed` intake run is resumable, so a retry resumes it instead of starting a duplicate.

Out of scope: changing step evidence contracts, the definition schema, the review executor, the
archive gate, or the task-review flow.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `workflows`: adds retryable owned dispatches and the intake's own-call allowance.
