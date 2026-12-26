# Proposal

## Why

In 149 recorded first steps, the median wait was 3.65 s, the p90 was 235.3 s, and the maximum was 1029.0 s. The session clock gives the user no way to tell whether DSH is preparing a step or waiting for the model, and a delayed host response can hide whether opening a chat or pressing Stop had any effect.

## What Changes

- Show an editable draft on the first frame after opening a blank session. Keep what the user types while the host connects and through a connection retry.
- Show “Stopping…” on the first frame after Stop. Make repeated clicks safe and use the owning turn’s state to determine when it has ended.
- Distinguish step preparation from model wait. Measure the phases before optimizing the one responsible for the reproduced delay.
- Let a stopped turn leave pre-step waits promptly. Preserve pending messages, required cleanup, session event order, and review deduplication.
- Reuse signature-verified workflow history by revision across processes. Keep only the final check and reservation under shared access.
- Expose phase durations and missing measurements in the existing read-only Workflows surface. Compare responsiveness on a controlled bench at two history sizes.

## Capabilities

### New Capabilities

- `session-responsiveness` covers visible feedback when opening a session, preparing a step, and stopping a turn, including draft and pending-message preservation.

### Modified Capabilities

- `workflows` makes pre-step waits cancellable and bounds repeated first-step work against a large, previously verified run history.
- `workflow-observability` exposes measured pre-step durations and identifies missing measurements for the selected session and step.

## Impact

`packages/plugin-workflows` owns workflow recording, run authentication, and review admission. Its `workflow-observability` surface presents the phase breakdown. `packages/plugin-observability` already reads DSH session events for turn and step timing. Both use existing journals.

The client and runtime boundaries were identified in DSH `0.2.2-rc.5`. `dsh-client-ui-workspace` owns opening the editor, `dsh-client-ui-chat` owns running and stopping feedback, `dsh-agent-loop` owns step preparation and phase cancellation, and `dsh-api-session-controller` owns the command acknowledgement. Changes at those boundaries reach setup users through an updated compatible DSH version.
