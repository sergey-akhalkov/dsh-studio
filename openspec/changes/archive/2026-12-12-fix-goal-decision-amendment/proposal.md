# Proposal

## Why

A goal can ask a question in one turn, receive the owner's answer, and then refuse the next checkpoint because the answer arrived in the preceding turn. Every subsequent close can report “has no amended checkpoint,” even after the answer has been revoked and can no longer be recorded.

## What Changes

- Allow an explicit `answered` decision to record an outstanding human reply for the first time in a later turn of the same goal epoch. The checkpoint must identify the original ask and match the actual reply.
- Retire the wait for that amendment when the reply is revoked, superseded, or invalidated by a material goal change. Report why the old answer no longer applies. A plan that still depends on the decision continues to require a valid outcome.
- Apply the same distinction when writing a checkpoint, reading its receipt, and reconstructing outstanding asks. A turn boundary alone neither revokes an outstanding reply nor makes a previously recorded decision fresh again.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `goal-continuity` gains a first-amendment rule for an outstanding human answer and a release rule for the hold attached to an obsolete answer.

## Impact

The change affects the goal-continuity host, its tests, the checkpoint description in `docs/plugins.md`, and the generated plugin and setup copies. It requires no new tool arguments or configuration.

`session-guidance` needs no delta. The working contract already directs the agent to use the existing ask and its recorded outcome, checkpoint at a substantial pause, and wait for an unresolved user decision. The change corrects which evidence the host accepts when the agent follows those instructions.

`work-checkpoints` already requires the actual reply, a successful authenticated receipt, and a matching remedy at close. Those rules also apply to a later amendment. The narrower change to the lifetime of a human answer belongs to `goal-continuity`.
