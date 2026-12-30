# Proposal

## Why

Hindsight is currently provisioned by the installer as a separate local daemon on every PC, with pinned server versions, machine-local connection files, and export defaults that omit history and attachments. This duplicates memory across clustered PCs and gives the cluster neither one authoritative memory nor a complete remote backup. Telegram Bridge has the same two-voter availability gap: when one of two PCs remains online, its Hub stops because Raft has no quorum.

## What Changes

- Replace installer-managed local Hindsight with a plugin-managed runtime that installs and verifies the latest stable Hindsight server, stages it on potential leaders, runs it only for the active memory writer, checks health, and restarts it with backoff.
- Route all memory traffic through a stable loopback gateway on every PC and allowlisted authenticated mesh RPC to the active writer. Generated connection configuration MUST override legacy local Hindsight endpoints while preserving non-connection preferences.
- Add a shared cluster-capability ownership policy for 1, 2, and 3 voter clusters. A single voter works directly; three voters keep strict Raft; in a two-voter cluster the remaining PC may activate an emergency writer or Hub after a configurable timeout. A PC returning after a long absence MUST check for and yield to a new leader before serving. Control-plane Raft quorum and owner authority MUST NOT change.
- Apply that policy to Telegram Bridge as well as Hindsight, including durable local Hub state, offsets, outbox, and reconciliation when quorum returns. The existing risk of two Hubs polling the same bot during a network partition MUST be stated and observable.
- Add Remote Agents plugin services for leadership state, allowlisted peer RPC, replicated non-secret plugin settings, and delivery of exportable secrets to trusted nodes. A cluster is configured once; new PCs inherit Hindsight settings and credentials. Machine-local paths stay local, and non-exportable credentials are excluded.
- Add a product-native Hindsight Settings section with a status-first page, a three-step Repository → Credentials → Initialize workflow over a separate draft, strict URL/branch validation, write-only credential entry and replacement, reconfigure, and recovery actions. Cluster settings saves, explicit initialization, and credential writes require single-use owner-device confirmation through the existing DSH verification ceremony; standalone PCs still run local memory without a Git remote. The approved interface reference and journey record are in `design.md` and `design/approved/`.
- Replace local default-on export with leader-only full backup to one remote Git repository configured in plugin settings. Every PC keeps a local clone; the writer pulls and validates before serving, publishes immutable verified generations while keeping previous generations, and retries publication when the remote is unavailable. Full transfer archives include all bank data, bank configuration, history, and attachments; embeddings are rebuilt and unfinished operations are not replayed.
- Resolve memory divergence by selecting the fresher complete memory snapshot. After the winner is restored, new unique documents from the losing snapshot are merged automatically into the winner; conflicting changes and deletions remain the winner's and require no manual queue. The losing snapshot is retained as an archive.
- Remove the standalone Hindsight provisioning phase and logon task from the installer. The plugin owns runtime preparation and activation; existing local data is preserved and documented migration stops legacy auto-start.
- **BREAKING**: local Hindsight daemon provisioning and installer phases are removed; backup scope changes from opt-in history/attachments to full memory; clustered memory is temporarily unavailable while a new writer is elected, pulled, and restored.

## Capabilities

### New Capabilities

- `cluster-capability-failover`: shared 1/2/3-voter ownership, timeout-based emergency activation for memory and Telegram, returning-node checks, durable capability state, and explicit partition limitations.

### Modified Capabilities

- `hindsight-memory`: plugin-managed runtime, leader-only memory service, loopback gateway, full backup and restore, automatic conflict reconciliation, cluster settings, and the graphical settings/first-run/credentials flow.
- `cluster-mesh`: limited capability-ownership exception for the Telegram two-voter emergency Hub while Raft control-plane election, quorum and lease fencing remain unchanged.
- `remote-agents`: public cluster plugin services for leadership, allowlisted peer RPC, replicated settings, and secret provisioning; capability ownership remains separate from Raft orchestration authority.
- `telegram-bridge`: emergency Hub activation and return protocol for two-voter clusters, durable local Hub journal and offset handling, and partition risk disclosure.
- `portable-setup`: installer no longer provisions or starts a local Hindsight runtime, prompts for its key, or registers its logon task.

## Impact

Affected packages are `plugin-hindsight`, `plugin-remote-agents`, `plugin-telegram`, and the shared cluster service surface used by `mesh-core`; `install.ps1`, `setup-hindsight.ps1`, `restore-hindsight.ps1`, `packages/setup/defaults.yml`, generated setup artifacts, plugin locales, dependency inventory, tests, and documentation change accordingly. Existing local Hindsight databases remain untouched; the new runtime uses isolated instance data. No secrets or machine paths enter tracked files, Raft snapshots, logs, or Git backups. Two-voter network partitions, Telegram `getUpdates` contention, and remote-outage backup staleness are accepted risks documented by the design rather than hidden.
