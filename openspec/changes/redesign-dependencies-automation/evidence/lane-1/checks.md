# Lane 1 checks

All commands ran in the `redesign-deps-lane-1` worktree with Node 24 on `PATH`. No secrets, tokens,
or absolute machine paths are recorded here.

## RED (tests added before implementation)

```text
pnpm exec vitest run packages/mesh-core/test/cluster-setup-status.test.ts
```

- 1 failed suite, 0 tests: `Cannot find module '../src/cluster-setup-status.js'`.

```text
pnpm exec vitest run packages/plugin-remote-agents/test/host/automation-placement.test.ts
```

- 6 failed, 37 passed (43): missing `occurrenceAt` in the existing parser expectation; missing
  `leadershipSnapshot` / `suppressionObservations` / new `FilteredScheduleMessages` fields.

### Review repair RED (commit after `81477ba71`)

```text
pnpm exec vitest run packages/mesh-core/test/cluster-setup-status.test.ts packages/plugin-remote-agents/test/host/automation-placement.test.ts packages/plugin-remote-agents/test/host/lead.test.ts packages/plugin-remote-agents/test/host/host-network.test.ts
```

- 4 files failed, 10 tests failed / 64 passed: missing Runtime/Lead `leadershipSnapshot()`;
  observation recovery lost records after a temporary read failure; reader accepted disabled
  cluster state with `previouslyConfigured: false`, missing `nodeId`, or invalid key pairs; writer
  accepted contradictory status combinations.

### Review repair round 2 RED (confirmed active-leader contact)

```text
pnpm exec vitest run packages/plugin-remote-agents/test/host/lead.test.ts packages/plugin-remote-agents/test/host/automation-placement.test.ts
```

- 2 files failed, 3 tests failed / 57 passed: follower/worker snapshots trusted `leaderId` without
  confirmed active-leader contact (`quorumConfirmedAt`) and produced `quorum: true` /
  `non-leader-active-leader` instead of failing closed.

## GREEN (focused checks)

Local-only prerequisite per lead approval: `pnpm exec tsc -b packages/mesh-core` so
`@dsh-studio/mesh-core` package exports expose the new module to `plugin-remote-agents` tests.
`packages/mesh-core/lib/**` changes were not committed.

```text
pnpm exec vitest run packages/mesh-core/test/cluster-setup-status.test.ts packages/plugin-remote-agents/test/host/automation-placement.test.ts
```

- 2 files passed, 59 tests passed (14 mesh-core status tests, 45 placement unit tests).

```text
pnpm exec vitest run packages/plugin-remote-agents/test/host/cluster.test.ts
```

- 1 file passed, 25 tests passed.

```text
pnpm exec vitest run packages/plugin-remote-agents/test/host/lead.test.ts packages/plugin-remote-agents/test/host/host-network.test.ts
```

- 2 files passed, 18 tests passed (15 lead replication tests including observed leader/follower/
  lost-quorum snapshots, fail-closed unconfirmed contact and a real worker with stale `leaderId`;
  3 real two-runtime network tests including follower observation `non-leader-active-leader`).

```text
pnpm exec vitest run packages/plugin-remote-agents/test/host/automation-placement-integration.test.ts
```

- 1 file passed, 7 tests passed.

```text
pnpm exec vitest run packages/mesh-core/test packages/plugin-remote-agents/test/host/automation-placement.test.ts packages/plugin-remote-agents/test/host/automation-placement-integration.test.ts packages/plugin-remote-agents/test/host/host-runtime.test.ts
```

- 15 files passed, 172 tests passed.

```text
pnpm exec vitest run packages/plugin-remote-agents/test/host
```

- 21 files passed, 238 tests passed (includes cluster, API, runtime, networking, and LAN
  onboarding suites).

```text
pnpm exec tsc -p tsconfig.check.json
```

- exit 0 (including the new sources and tests).

```text
pnpm exec biome check --write <touched source, test, and README files>
```

- formatted; no errors reported.

## Committed source paths

- `packages/mesh-core/src/cluster-setup-status.ts`, `packages/mesh-core/src/index.ts`
- `packages/mesh-core/test/cluster-setup-status.test.ts`, `packages/mesh-core/README.md`
- `packages/plugin-remote-agents/src/host/cluster.ts`,
  `packages/plugin-remote-agents/src/host/automation-placement.ts`,
  `packages/plugin-remote-agents/src/host/index.ts`,
  `packages/plugin-remote-agents/src/host/lead.ts`,
  `packages/plugin-remote-agents/src/host/runtime.ts`
- `packages/plugin-remote-agents/test/host/cluster.test.ts`,
  `packages/plugin-remote-agents/test/host/automation-placement.test.ts`,
  `packages/plugin-remote-agents/test/host/automation-placement-integration.test.ts`,
  `packages/plugin-remote-agents/test/host/lead.test.ts`,
  `packages/plugin-remote-agents/test/host/host-network.test.ts`
- `packages/plugin-remote-agents/README.md`
