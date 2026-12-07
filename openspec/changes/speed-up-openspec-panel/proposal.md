# Proposal

## Why

Every OpenSpec panel view spawns the `openspec` CLI two or three times, and one CLI call costs
0.9-1.8 s on a Windows workspace with 133 archived changes. Opening the panel pays the change-list
read twice (mount plus the observation reconcile), returning to Changes pays it again, and a change
or capability tab runs three CLI calls in sequence. Readers see three to six seconds of shimmer for
work that was already read once in the same session.

## What Changes

- The host answers a repeated read from a bounded per-workspace snapshot: a snapshot younger than
  five seconds is served without a CLI call, a concurrent read joins the in-flight read, and a
  `fresh=1` request bypasses the snapshot and replaces it.
- A completed archive drops the workspace's snapshots, so a change never shows in both segments.
- The client paints the last snapshot it read for a request path before the new read returns, marked
  with the existing refreshing indicator, and replaces it when the read lands.
- `readWorkspaceChange` and `readWorkspaceCapability` start their independent CLI calls together
  instead of one after another.
- The response shapes, the CLI as the source of truth, the file observation, and the review-polling
  boundary stay as they are.

Out of scope: reading rows or counts from the filesystem instead of the CLI, a durable or on-disk
cache, prefetching at session start, a new timer, and any visual change beyond the refreshing mark.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `openspec-panel`: adds the snapshot paint and its freshness rules, and keeps the existing live
  update contract.
