# Proposal

## Why

Hindsight is currently provisioned by the installer as a separate local daemon on every PC, with pinned server versions, machine-local connection files, and export defaults that omit history and attachments. This duplicates memory across clustered PCs and gives the cluster neither one authoritative memory nor a complete remote backup. Telegram Bridge has the same quorum availability gap: when a Raft majority or leader is unavailable, including when only one PC remains online, its Hub stops even though the bridge must remain fully usable on the selected leader.

## What Changes

- Replace installer-managed local Hindsight with a plugin-managed runtime that installs and verifies the latest stable Hindsight server, stages it on potential leaders, runs it only for the active memory writer, checks health, and restarts it with backoff.
- Route all memory traffic through a stable loopback gateway on every PC and allowlisted authenticated mesh RPC to the active writer. Generated connection configuration MUST override legacy local Hindsight endpoints while preserving non-connection preferences.
- Add a shared cluster-capability ownership policy for arbitrary voter counts. A single voter works directly; while quorum exists capability ownership follows the active Raft leader; each capability declares whether timeout-based emergency ownership is enabled. Telegram Hub enables emergency ownership for every voter count, while Hindsight memory keeps its approved rule: one voter direct, two-voter timeout emergency, three or more voters strict Raft majority. Reachable permitted voters select one emergency owner per connected component by fixed priority; a single available voter selects itself. A PC returning after a long absence MUST check for and yield to a newer owner before serving. Control-plane Raft quorum and owner authority MUST NOT change.
- Apply full emergency ownership to Telegram Bridge at every voter count: polling, updates and offset, commands, questions, approvals, topics, history, notifications, and `telegram_send_file` run on the emergency Hub through capability-aware Hub interfaces and a durable local journal. Connector events and delivery receipts are copied asynchronously to trusted peers, merged by stable identifiers, and the guarantee covers only copies that reached an available peer. Commands execute once at their target PC; notification retries may duplicate. Emergency state reconciles into Raft before normal ownership resumes. The documented network-partition limitation allows concurrent emergency owners in isolated components; the system MUST expose it and MUST NOT claim strict single-owner safety without an external arbiter or gateway, neither of which is added.
- Add Remote Agents plugin services for leadership state, capability ownership discovery, allowlisted peer RPC, replicated non-secret plugin settings, and delivery of exportable secrets to trusted nodes. A cluster is configured once; new PCs inherit Hindsight settings and credentials. Machine-local paths stay local, and non-exportable credentials are excluded.
- Add a product-native Hindsight Settings section with a status-first page, a three-step Repository → Credentials → Initialize workflow over a separate draft, strict URL/branch validation, write-only credential entry and replacement, reconfigure, and recovery actions. Cluster settings saves, explicit initialization, and credential writes require single-use owner-device confirmation through the existing DSH verification ceremony; standalone PCs still run local memory without a Git remote. The approved interface reference and journey record are in `design.md` and `design/approved/`.
- Replace local default-on export with leader-only full backup to one remote Git repository configured in plugin settings. Every PC keeps a local clone; the writer pulls and validates before serving, publishes immutable verified generations while keeping previous generations, and retries publication when the remote is unavailable. Full transfer archives include all bank data, bank configuration, history, and attachments; embeddings are rebuilt and unfinished operations are not replayed.
- Resolve memory divergence by selecting the fresher complete memory snapshot. After the winner is restored, new unique documents from the losing snapshot are merged automatically into the winner; conflicting changes and deletions remain the winner's and require no manual queue. The losing snapshot is retained as an archive.
- Remove the standalone Hindsight provisioning phase and logon task from the installer. The plugin owns runtime preparation and activation; existing local data is preserved and documented migration stops legacy auto-start.
- **BREAKING**: local Hindsight daemon provisioning and installer phases are removed; backup scope changes from opt-in history/attachments to full memory; clustered memory is temporarily unavailable while a new writer is elected, pulled, and restored.

## Capabilities

### New Capabilities

- `cluster-capability-failover`: shared capability ownership across arbitrary voter counts, per-capability timeout-based emergency activation, fixed-priority emergency selection, returning-node checks, durable capability state, and explicit partition limitations.

### Modified Capabilities

- `hindsight-memory`: plugin-managed runtime, leader-only memory service, loopback gateway, full backup and restore, automatic conflict reconciliation, cluster settings, and the graphical settings/first-run/credentials flow.
- `cluster-mesh`: limited capability-ownership exception for the Telegram emergency Hub at any voter count while Raft control-plane election, quorum, and lease fencing remain unchanged.
- `remote-agents`: public cluster plugin services for leadership, capability-owner discovery, allowlisted peer RPC, replicated settings, and secret provisioning; capability ownership remains separate from Raft orchestration authority.
- `telegram-bridge`: emergency Hub activation and return protocol at every voter count, full emergency Bridge behavior including file sharing, durable local Hub journal, event and receipt recovery, and partition risk disclosure.
- `portable-setup`: installer no longer provisions or starts a local Hindsight runtime, prompts for its key, or registers its logon task.

## Impact

Affected packages are `plugin-hindsight`, `plugin-remote-agents`, `plugin-telegram`, and the shared cluster service surface used by `mesh-core`; `install.ps1`, `setup-hindsight.ps1`, `restore-hindsight.ps1`, `packages/setup/defaults.yml`, generated setup artifacts, plugin locales, dependency inventory, tests, and documentation change accordingly. Existing local Hindsight databases remain untouched; the new runtime uses isolated instance data. No secrets or machine paths enter tracked files, Raft snapshots, logs, or Git backups. Network partitions may allow one emergency owner per isolated connected component, including concurrent Telegram Hubs with `getUpdates` contention and duplicate notifications; this is an explicit limitation without an external arbiter or gateway. Remote-outage backup staleness remains documented rather than hidden.
