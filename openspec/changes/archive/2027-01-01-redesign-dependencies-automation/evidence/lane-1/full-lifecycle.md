# Lane 1 full-lifecycle placement scenario

Integration test:
`packages/plugin-remote-agents/test/host/automation-placement-integration.test.ts` —
`runs the full two-session lifecycle across leader, follower, unload/reload, and lease regain`.

## Scenario coverage

- Two live Sessions (`lifecycle-a`, `lifecycle-b`) on one real Host with DSH Agent, Session, and
  Schedule, using the memory-backed test storage and test LLM adapter.
- Busy turn on Session A held by the adapter, with queued next-turn ordinary input
  (`A_QUEUED_ORDINARY`) continuing after the suppressed leader-only delivery.
- One-shot leader-only task, recurring leader-only task, and a mixed Schedule batch containing one
  leader-only task and one ordinary task.
- External `schedule.submit()` source observations on leader-only tasks.
- Leader → follower → lease loss (no quorum, no active leader) → snapshot getter failure →
  unload/reload → leader/lease regain.
- A later `agent/pre-step` listener appends a context Message that survives on allowed ordinary
  reminders and mixed batches.

## Assertions

- Only leader-only reminders are suppressed on non-leaders; ordinary tasks, user Messages, the
  ordinary reminder from a mixed batch, and later-listener context remain delivered.
- Queued ordinary input after a suppressed reminder continues to a real model step; a fully
  suppressed follower delivery creates no user Message, step, or model call.
- Schedule receipts and next occurrences are unchanged by suppression: lastDelivery is recorded on
  the follower, `scheduledAt` advances by the recurring interval on both leader and follower, and
  submit advances receipts without changing `scheduledAt`.
- Suppression observations identify the cause without blocking the step:
  - follower with an active leader: `non-leader-active-leader`, leadership snapshot
    `{activeLeader: false, quorum: true, leaderNodeId: 'pc-leader', term: 2, epoch: 2}`;
  - lease loss without quorum: `no-quorum`, snapshot with `quorum: false`, null leader, term 3;
  - quorum without active leader: `no-active-leader`, snapshot with `quorum: true`, null leader,
    term 4;
  - failing leadership snapshot getter: `unknown` with fallback snapshot `{activeLeader: false}`,
    while the follower step remains suppressed and does not block;
  - leader/lease regain: no new suppression observations are recorded while leader steps execute.
- Observations are persisted and replayed after plugin unload/reload; observations recorded before
  unload equal the records returned by the remounted service, and new follower suppressions after
  reload append to the retained records.
- Suppressed task ids never include the ordinary batch task id.

## Command and result

```text
pnpm exec vitest run packages/plugin-remote-agents/test/host/automation-placement-integration.test.ts
```

- 1 file passed, 7 tests passed (including the full lifecycle scenario).

```text
pnpm exec vitest run packages/mesh-core/test packages/plugin-remote-agents/test/host/automation-placement.test.ts packages/plugin-remote-agents/test/host/automation-placement-integration.test.ts packages/plugin-remote-agents/test/host/host-runtime.test.ts
```

- 15 files passed, 172 tests passed.
