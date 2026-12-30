# @dsh-studio/mesh-core

Shared internal library for DSH cluster plugins: authenticated encrypted peer transport and peer
identity binding, LAN discovery hints, independent per-PC pairing and revocation, pluggable
authorization policies, owner-device trust/proof primitives, Raft leadership with lease fencing,
snapshots and log compaction, durable file storage with verified legacy backup/restore, a
generalized DSH node adapter, a bounded durable event queue and the worker question/approval
authority.

The package is imported directly by `@dsh-studio/plugin-telegram` and
`@dsh-studio/plugin-remote-agents`. It is not a DSH bundle row, profile bundle selection or Cordis
service, and it has no Telegram dependency. The compiled `dsh-mesh-restore` entry point verifies and
atomically restores a pre-compaction legacy Raft backup without a source checkout.

## Cluster setup status

`clusterSetupStatusPath(stateDir)` points at `<stateDir>/placement-setup.json`. Remote agents writes
the schema-1 record `{schema, status, previouslyConfigured, clusterId?, removalId?, updatedAt}`
atomically through `writeClusterSetupStatus(stateDir, value)`. `readClusterSetupStatus(stateDir)`
does not activate Remote agents and returns `configured`, `unconfigured` (with
`previouslyConfigured`, `clusterId?`, `removalId?`), or `unknown` with `reason`.

A `configured` record requires matching valid `cluster.json` (`schema: 1`, `setupEnabled: true`,
same `clusterId`, valid `nodeId`/`rpId`/`origin`/`role`, optional string `label`) and
`identity.json` (`schema: 1`, valid `nodeId`, non-empty key pair whose public key matches the
private key). Without a record, valid matching cluster configuration and identity derive
`configured`, missing cluster state derives fresh `unconfigured`, valid `setupEnabled: false`
derives `unconfigured` with `previouslyConfigured: true` and `removalId: "legacy:<clusterId>"`, and
corrupt or inconsistent state derives `unknown`. Contradictory writes are rejected, and the reader
fails closed on contradictory records (for example fresh `previouslyConfigured: false` alongside
cluster or identity state, or a configured record without matching valid cluster state).

See [`remote-agents.md`](../../remote-agents.md) for cluster and restore documentation.
