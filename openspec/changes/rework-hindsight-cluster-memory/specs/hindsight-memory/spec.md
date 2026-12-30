# Spec Delta

## MODIFIED Requirements

### Requirement: Native Hindsight memory is shipped

The setup bundle SHALL mount Hindsight as an active composition row by default. The row MUST load the official native DSH entry point; recall, retention, and the memory tools MUST NOT require an MCP server. A fresh profile installation SHALL compose the row without manual profile edits.

#### Scenario: Fresh installation

- **WHEN** the setup bundle is installed into a profile with no Hindsight configuration
- **THEN** the composed profile contains the active Hindsight row and no MCP adapter row for Hindsight

#### Scenario: Automatic memory lifecycle

- **WHEN** a session runs in a git repository while the effective Hindsight memory service is available
- **THEN** the plugin seeds the repository, injects recalled context on later prompts, and retains the completed session without a manual command

#### Scenario: Native tool surface

- **WHEN** a session starts with the row active and the effective memory service is available
- **THEN** the agent can call the `hindsight_*` tools, including diagnose, sync status, page search, page read, and reflect

### Requirement: Machine-local configuration precedence

The plugin SHALL generate an effective upstream Hindsight configuration before loading the official module. Non-connection preferences from a legacy `~/.hindsight/coding-agent.json` MAY be preserved, but connection fields in the top level, `harnesses.dsh`, `paths`, and `banks` MUST be forced to the local gateway and MUST NOT bypass it. Cluster settings outrank row defaults; no API token or LLM key MUST appear in tracked files.

#### Scenario: Config-file override

- **WHEN** `~/.hindsight/coding-agent.json` sets a server mode or endpoint
- **THEN** its non-connection preferences remain effective but its connection fields are forced to the gateway

#### Scenario: Environment override

- **WHEN** the legacy config omits a non-connection setting and an explicit Hindsight environment variable sets it
- **THEN** the environment value is effective, while connection environment variables cannot bypass the gateway

#### Scenario: Profile row override

- **WHEN** the profile patch restates the Hindsight row configuration
- **THEN** non-secret cluster settings outrank row defaults and the effective endpoint still targets the gateway

#### Scenario: Legacy non-connection preferences are preserved

- **WHEN** a legacy config contains bank routing, opt-outs, or retention preferences
- **THEN** the effective configuration keeps those preferences while routing all requests through the gateway

#### Scenario: Legacy local endpoint cannot bypass the gateway

- **WHEN** the legacy config points at `127.0.0.1:8888` or Cloud
- **THEN** the effective upstream configuration uses the plugin gateway and that legacy endpoint is not contacted

#### Scenario: Path and bank connection overrides are stripped

- **WHEN** a path or bank section contains connection overrides
- **THEN** connection overrides are removed while non-connection opt-outs remain effective

#### Scenario: Cluster settings outrank row defaults

- **WHEN** a configured cluster has replicated Hindsight settings and a local row has different non-secret values
- **THEN** the replicated cluster settings are effective

#### Scenario: No secrets in the repository

- **WHEN** repository validation inspects the setup and plugin files
- **THEN** it finds no Hindsight or LLM credential and documentation uses placeholders only

### Requirement: Server unavailability does not break the Harness

When the effective Hindsight memory service is unavailable, starting, pulling, or unusable, Harness startup and conversation SHALL continue. Memory operations fail open, the failure is observable in plugin diagnostics, and the diagnose tool reports the resolved gateway and writer state.

#### Scenario: Server down at startup

- **WHEN** the Harness starts while the effective memory service is not ready
- **THEN** the Harness starts normally, the session remains usable, and memory operations report a failure without aborting the turn

#### Scenario: Server returns later

- **WHEN** the effective memory service becomes reachable after a failed memory operation
- **THEN** a later memory operation succeeds without reinstalling the setup or restarting the Harness

#### Scenario: Writer failover in progress

- **WHEN** no memory writer is ready while another PC is being selected and restored
- **THEN** sessions continue without memory and report the unavailable state

### Requirement: Live verification before release

Before publication, owner acceptance SHALL pass against the release candidate in an isolated Windows profile: standalone retain/recall, cluster failover and return, full remote backup and restore, and row disable. Automated repository checks MUST NOT require a live Hindsight server, LLM key, or Git remote.

#### Scenario: Owner acceptance

- **WHEN** the owner runs the documented acceptance against the release candidate on a machine with an LLM key
- **THEN** the first session retains a fact, a fresh session recalls it, diagnosis reports the gateway and writer, and disabling the row stops the tools and injection

#### Scenario: Cluster failover acceptance

- **WHEN** the documented cluster acceptance removes and returns a writer or voter
- **THEN** the new writer restores memory after the timeout, the returning node yields, and sessions resume without reinstalling

#### Scenario: Backup restore acceptance

- **WHEN** the documented backup acceptance publishes to a private remote and restores into an empty isolated profile
- **THEN** banks, pages, configuration, history, and attachment bytes validate, and unique new documents merge without a manual conflict queue

#### Scenario: Checks without a server

- **WHEN** the repository checks run on a machine with no Hindsight server, LLM key, or Git remote
- **THEN** they pass without attempting a live memory call

#### Scenario: Failed candidate blocks publication

- **WHEN** the release-candidate acceptance fails
- **THEN** the release tag is not pushed and no new market version is published

## REMOVED Requirements

### Requirement: Local-only connection default

**Reason**: The client connection is now a loopback gateway to the current cluster memory writer, not a direct local daemon endpoint.

**Migration**: Remove the shipped `127.0.0.1:8888` connection default and use the generated gateway configuration.

### Requirement: Local server provisioning

**Reason**: Local daemon provisioning by the installer and machine-local profile is replaced by plugin-managed runtime preparation and activation.

**Migration**: Remove installer provisioning, logon start, and default-profile coupling; preserve old data in an isolated legacy location.

### Requirement: Provisioning trust and credential boundary

**Reason**: Listener identity checks and credential handling move into the plugin-managed runtime and its supervised activation.

**Migration**: Use the plugin runtime manager's verified executable, loopback binding, health checks, and credential store.

### Requirement: One-click local bootstrap

**Reason**: The installer no longer provisions Hindsight; runtime preparation is a plugin responsibility and is separated from activation.

**Migration**: Remove the installer's Hindsight bootstrap phase and direct users to the plugin-managed runtime.

### Requirement: Local daemon autostart

**Reason**: A standalone autostart timer on every PC would create hidden local memory writers and conflict with cluster ownership.

**Migration**: Remove wrapper autostart; the plugin supervisor starts Hindsight only for the active writer or standalone mode.

### Requirement: Autostart scope

**Reason**: Autostart is replaced by explicit capability-ownership rules and the loopback gateway.

**Migration**: Remove autostart scope checks and configure the plugin's standalone or cluster mode.

### Requirement: Exact upstream pin and update path

**Reason**: The official DSH client remains exact-pinned, but the server runtime is now updated independently by the plugin from the latest stable compatible release.

**Migration**: Keep an exact client pin in package metadata and move server version selection, verification, and rollback to the plugin runtime manager.

### Requirement: Default-on durable export

**Reason**: A local per-PC export with machine-local target and remote is replaced by a cluster-configured, writer-owned remote backup.

**Migration**: Configure the backup remote in plugin settings once per cluster and let every PC keep a local mirror.

### Requirement: Native transfer archive as JSON

**Reason**: The backup must be a complete transfer generation by default, including bank data, bank configuration, history, and attachments, not an opt-in subset.

**Migration**: Enable full transfer scope and versioned generation verification.

### Requirement: Git commit and automatic push

**Reason**: Publication must be writer-only, verified, non-force, expected-head checked, and free of automatic snapshot rebase; a local commit alone is not a published generation.

**Migration**: Replace the old exporter's push/rebase behavior with immutable generation publication and retry.

### Requirement: Manual restore from exported JSON

**Reason**: A new writer must restore automatically before opening memory; the manual script is only a fallback.

**Migration**: Move restoration into the plugin's closed-start pull/restore sequence and keep a manual fallback only for operator recovery.

### Requirement: Export privacy and documentation

**Reason**: Full backups now include history and attachments by default, changing the privacy and documentation contract.

**Migration**: Document the full memory, history, and attachment content, private remote requirement, protected credentials, and retention of previous generations.

## ADDED Requirements

### Requirement: Plugin-managed runtime preparation

The plugin SHALL prepare a private versioned Hindsight runtime with its own `uv`, Python, isolated tool environment, and checksums for a compatible latest-stable embed and API pair. It MUST stage runtimes on every potential writer without starting a serving Hindsight and MUST keep the previous working generation until a candidate passes health and schema-safe activation checks.

#### Scenario: Fresh potential writer stages runtime

- **WHEN** a potential writer has no managed Hindsight runtime
- **THEN** the plugin installs and verifies the runtime without starting a serving Hindsight process

#### Scenario: Candidate fails validation

- **WHEN** a newly installed runtime fails verification or health checks
- **THEN** the previous working generation remains available and is not replaced

#### Scenario: Newer stable release is published

- **WHEN** a newer stable compatible embed and API pair is available
- **THEN** the plugin stages and verifies it before the active writer switches versions

#### Scenario: Schema migration is attempted

- **WHEN** activating a candidate may migrate the persistent database schema
- **THEN** the plugin takes a recoverable data backup before switching and can restore runtime and data together on failure

### Requirement: Runtime activation and health supervision

The active memory writer SHALL launch Hindsight with an isolated per-activation home and data directory, `HINDSIGHT_API_HOST=127.0.0.1`, a private port, idle timeout disabled, and upstream daemon auto-update disabled. Health MUST require matching `/version` and healthy `/health` with a connected database; consecutive failures restart with backoff; provider credential or quota errors MUST NOT cause restart loops; foreign listeners MUST NOT be stopped.

#### Scenario: Activation binds loopback and isolates data

- **WHEN** a writer activates Hindsight
- **THEN** the process uses a new isolated instance directory and listens only on `127.0.0.1`

#### Scenario: Health failure triggers bounded restart

- **WHEN** health checks fail consecutively
- **THEN** the supervisor stops only its owned process and restarts with backoff

#### Scenario: Provider credential or quota error

- **WHEN** Hindsight reports an LLM provider credential or quota failure
- **THEN** the plugin reports a problem state without a restart loop

#### Scenario: Foreign listener occupies the port

- **WHEN** a non-Hindsight listener occupies the chosen port
- **THEN** the plugin refuses to reuse or terminate it and reports the conflict

#### Scenario: Lost ownership never reuses stale data

- **WHEN** a writer loses ownership and later becomes a writer again
- **THEN** it uses a fresh isolated instance and never resumes from the stale database

### Requirement: Active memory writer and loopback gateway

Only the active memory writer SHALL run Hindsight. Every PC SHALL run a stable loopback gateway that routes allowlisted memory API requests over authenticated mesh RPC to the current writer. The writer MUST accept only trusted, non-revoked peers with active ownership, check ownership before and after each call, and reject stale generations; Hindsight API MUST NOT listen on LAN.

#### Scenario: Other PCs use shared memory

- **WHEN** a session on a non-writer PC calls memory tools
- **THEN** its gateway sends the request over authenticated mesh RPC to the current writer

#### Scenario: Direct LAN access to Hindsight

- **WHEN** a peer attempts to reach the Hindsight API port on the writer's LAN address
- **THEN** no LAN listener is available

#### Scenario: Ownership is lost during a call

- **WHEN** ownership changes while a memory request is in flight
- **THEN** the writer does not confirm the result and the caller receives an unavailable error

#### Scenario: Revoked or unpaired peer calls memory

- **WHEN** an unpaired, revoked, or identity-mismatched peer calls the gateway RPC
- **THEN** the request is rejected before accessing Hindsight

#### Scenario: Stale writer generation calls

- **WHEN** a request names a superseded ownership generation
- **THEN** the current writer rejects it

### Requirement: Standalone and configured cluster modes

When Remote Agents is absent, disabled, or unconfigured, memory MAY run as a standalone local writer on that PC without requiring a Git remote. Once a cluster is configured, every PC MUST use the shared cluster memory policy and MUST NOT create independent local memory on quorum loss. Standalone MUST NOT be a fallback; a fresh configured cluster needs explicit owner-authorized first initialization before normal serving.

#### Scenario: Fresh profile without Remote Agents

- **WHEN** the setup runs without a configured Remote Agents cluster
- **THEN** memory runs locally as a standalone writer

#### Scenario: Standalone without a backup remote

- **WHEN** memory runs standalone and no backup remote is configured
- **THEN** local Hindsight serves without waiting for Git pull or push

#### Scenario: Cluster is configured

- **WHEN** the PC joins or configures a Remote Agents cluster
- **THEN** memory switches to the cluster writer and gateway policy

#### Scenario: Fresh configured cluster has no generation

- **WHEN** a configured cluster has no initialized memory generation
- **THEN** ordinary and emergency activation do not start empty memory until explicit owner-authorized initialization

#### Scenario: Quorum is lost

- **WHEN** a configured cluster loses quorum
- **THEN** a node that is not permitted by the configured voter policy does not start independent local memory

#### Scenario: Voter policy changes with cluster size

- **WHEN** the configured voter count is one, two, or three
- **THEN** ownership follows the corresponding capability-failover mode

### Requirement: Official client pin and managed runtime updates

The setup SHALL pin the official Hindsight coding-agents client to one exact released version and update it through setup releases with DSH compatibility tests. The Hindsight server runtime MUST be managed independently by the plugin from the latest stable compatible embed and API release and MUST NOT rely on upstream in-profile self-update or installer pins.

#### Scenario: Pinned client version

- **WHEN** the setup is installed
- **THEN** the profile fetches the exact pinned official client version

#### Scenario: Server runtime update

- **WHEN** a newer stable compatible server runtime is published
- **THEN** the plugin stages and verifies it without pinning it in tracked setup files

#### Scenario: Client update release

- **WHEN** the official client version changes
- **THEN** a new setup release updates the pin, regenerates artifacts, and passes compatibility checks before publication

#### Scenario: No client version drift

- **WHEN** repository validation inspects the Hindsight client dependency
- **THEN** it rejects a range, latest tag, or version other than the recorded exact pin

### Requirement: Snapshot versioning and conflict winner

Each snapshot SHALL carry lineage, content hashes, checksums, writer generation, and a logical clock of included memory mutations. On divergence the fresher complete memory wins by data version, not export or Git time; ties MUST resolve deterministically; the losing snapshot MUST be retained durably outside active memory.

#### Scenario: Whole-memory winner

- **WHEN** two writers publish divergent snapshots after a partition
- **THEN** the complete fresher memory version becomes active as a whole

#### Scenario: Older data re-exported later

- **WHEN** an unchanged or older database is exported at a later time
- **THEN** its later export time does not make it fresher than a version with newer included mutations

#### Scenario: Causal continuation wins

- **WHEN** one snapshot causally continues another
- **THEN** the continuation wins regardless of unrelated clock values

#### Scenario: Losing snapshot is retained

- **WHEN** a snapshot loses conflict resolution
- **THEN** it remains in durable quarantine or archive with a record of the comparison and winner

#### Scenario: Clock skew

- **WHEN** writer clocks disagree beyond the configured tolerance
- **THEN** conflict resolution remains deterministic and reports the clock-trust limitation

### Requirement: Automatic unique-document merge

After restoring the winning snapshot, the active writer SHALL automatically merge provably new unique documents from the losing snapshot into the winning memory. Only documents absent from the common ancestor and winner with no deletion marker may be imported through a filtered document-only merge with conflict skip; conflicting content and records remain the winner's. No user action is required to resolve conflicts.

#### Scenario: Unique document is merged automatically

- **WHEN** the losing snapshot contains a new document absent from the common ancestor and winner
- **THEN** the writer imports that document into the active memory and later publishes a new combined snapshot

#### Scenario: Deletion is not resurrected

- **WHEN** a document existed in the common ancestor and was deleted by the winner
- **THEN** the merge does not restore it from the losing snapshot

#### Scenario: Conflicting document stays with winner

- **WHEN** both branches changed the same document
- **THEN** the winner's version remains active and the losing version stays in the archive

#### Scenario: No manual conflict queue

- **WHEN** automatic reconciliation encounters a conflict or unsupported merge case
- **THEN** serving continues from the winner without prompting the user to resolve a queue

#### Scenario: Merge failure is isolated

- **WHEN** the automatic document merge fails
- **THEN** active memory remains available, the losing archive is kept, and the merge failure is reported in diagnostics

### Requirement: Complete transfer backup content

Full backup SHALL include every transferable memory section with data, bank config, and history enabled: documents, facts, observations, entities, links, mental models, pages, directives, webhooks, bank configuration, audit and LLM history, and attachment bytes. Embeddings and database IDs are rebuilt on import; unfinished operations are not resumed. Backup content MUST preserve these sections without silently dropping them.

#### Scenario: Default full scope

- **WHEN** full backup is enabled
- **THEN** every bank export includes data, bank configuration, history, and attachments

#### Scenario: Attachments include bytes

- **WHEN** a bank has attachment rows and blobs
- **THEN** the backup preserves both the rows and their bytes

#### Scenario: Derived data is rebuilt

- **WHEN** the archive is imported
- **THEN** embeddings and database IDs are rebuilt while the archived memory content is preserved

#### Scenario: Unfinished operation is restored as history

- **WHEN** an operation was pending or processing at export time
- **THEN** its history is retained in the archive but it is not resumed automatically

#### Scenario: One bank export fails

- **WHEN** any bank cannot be exported completely
- **THEN** no complete generation is published in place of the previous valid one

### Requirement: Remote backup configuration and local mirrors

The cluster SHALL use one private Git remote and branch for memory, configured once in plugin settings. Every PC SHALL maintain a local clone mirror, while only the active writer exports and publishes; a local commit alone is not a published generation. The remote MUST be independent of any single PC so loss of the writer's PC does not lose the published memory.

#### Scenario: Configure once and join

- **WHEN** the owner configures the backup remote on one PC and a new PC joins
- **THEN** the new PC receives the remote configuration and clones the memory repository

#### Scenario: Every PC keeps a mirror

- **WHEN** a generation is published
- **THEN** every online PC updates its local clone mirror and offline PCs catch up later

#### Scenario: Writer publishes

- **WHEN** an active writer publishes memory
- **THEN** only the active writer pushes; followers do not push

#### Scenario: Private remote credentials

- **WHEN** the plugin authenticates to the remote
- **THEN** credentials come from local protected storage and never appear in tracked files or the memory repository

### Requirement: Verified generation publication and retry

The writer SHALL publish a generation only after all banks export and every section, manifest, and checksum validates. Partial or failed uploads MUST NOT replace the previous valid generation. Push MUST be non-force, expected-head checked, and free of automatic memory rebase; previous generations stay in Git history. The target interval is five minutes; the last complete remote generation is the durability boundary.

#### Scenario: Complete generation is published

- **WHEN** all banks export and validation passes
- **THEN** the writer commits an immutable generation, pushes fast-forward to the configured branch, and records it as the last complete remote generation

#### Scenario: Partial upload does not replace the previous generation

- **WHEN** export or upload fails for any component
- **THEN** the previous complete generation remains the restore source

#### Scenario: Remote outage

- **WHEN** the Git remote is unavailable
- **THEN** the writer keeps serving, retains local generation commits, continues retrying publication, and exposes the growing age and outage duration

#### Scenario: Publication conflict

- **WHEN** a push is rejected because the remote branch moved
- **THEN** the writer checks remote state and ownership instead of automatically rebasing memory snapshots

#### Scenario: Previous generation recovery

- **WHEN** the latest complete generation is damaged in memory content but older generations exist
- **THEN** an operator can select an earlier retained generation for recovery

### Requirement: Explicit first memory initialization

A configured cluster with no published generation SHALL require one explicit owner-authorized initialization action on a chosen bootstrap writer. It MUST start a fresh isolated instance, create and publish a complete verified first generation to the configured remote, and only then open memory; it MUST NOT run during failover, emergency activation, or without owner authority. If the repository already has a valid generation, bootstrap MUST restore it instead of creating empty memory.

#### Scenario: Owner initializes an empty repository

- **WHEN** the owner explicitly initializes an uninitialized cluster with a reachable configured remote
- **THEN** the bootstrap writer creates, validates, and publishes the first complete generation before opening memory

#### Scenario: Automatic activation never bootstraps

- **WHEN** failover or emergency activation finds an empty uninitialized repository
- **THEN** memory remains blocked and reports that explicit initialization is required

#### Scenario: Existing generation during bootstrap

- **WHEN** bootstrap runs and the remote already has a valid generation
- **THEN** it restores that generation instead of creating empty memory

#### Scenario: Remote unavailable during bootstrap

- **WHEN** the configured remote is unreachable during bootstrap
- **THEN** bootstrap does not open local-only memory and reports the failure

#### Scenario: Unauthorized bootstrap request

- **WHEN** initialization is requested without owner authority
- **THEN** no instance or generation is created

### Requirement: Mandatory reconcile and restore before serving

After explicit initialization, the writer MUST fetch the configured remote branch and reconcile any unpublished local generations before selecting and restoring a complete verified generation. It MUST start Hindsight in closed maintenance mode, restore full scope, verify composition before opening the gateway, and only then allow export or push. Missing remote, missing snapshot, checksum or restore failure MUST leave memory unavailable.

#### Scenario: Activation order

- **WHEN** a new writer activates
- **THEN** it performs fetch and divergence reconciliation, closed Hindsight start, restore, verification, gateway opening, and only then allows export and push

#### Scenario: Returning writer has unpublished commits and remote advanced

- **WHEN** a returning writer has local unpublished generations and the remote branch has advanced independently
- **THEN** it retains its local history, fetches both histories, selects the fresher winner, restores that winner into a fresh instance, and follows the conflict publication rule after readiness

#### Scenario: Remote unavailable at activation

- **WHEN** the new writer cannot pull from the configured remote
- **THEN** it waits and does not open memory or push

#### Scenario: Missing or corrupt snapshot

- **WHEN** the expected generation is missing or fails checksum or manifest validation
- **THEN** the writer refuses to serve empty memory and reports the failure

#### Scenario: Restore verification

- **WHEN** restoration completes
- **THEN** banks, pages, configuration, history, and attachment counts are verified before opening service

#### Scenario: Stale database is not reused

- **WHEN** a writer had served an older generation in a prior activation
- **THEN** it restores into a fresh isolated instance instead of serving the stale database

### Requirement: Divergent activation publication

After fetch, if a local unpublished generation wins conflict against remote, the writer SHALL preserve it, restore it into a fresh closed instance, and after readiness publish its complete snapshot as a new commit whose parent is the current remote head. The push MUST be fast-forward and non-force with no Git rebase or automatic JSON merge; if remote wins, local work stays archived and no unpublished generation is published.

#### Scenario: Local unpublished generation wins

- **WHEN** fetch finds that the local unpublished generation is fresher than the remote tip
- **THEN** after restoring and verifying it, the writer creates a new full-snapshot commit on the current remote head and pushes without force

#### Scenario: Remote generation wins

- **WHEN** fetch finds that the remote generation is fresher than local unpublished work
- **THEN** the writer adopts remote, keeps local work in quarantine, and does not publish the local generation

#### Scenario: Remote head moves again before push

- **WHEN** the remote head advances again between conflict resolution and publication
- **THEN** the writer re-fetches and re-compares instead of forcing or rebasing snapshot content

### Requirement: Cluster-wide settings and credentials

Global Hindsight settings, backup remote, schedule, timeout, and provider/model SHALL be configured once per cluster and delivered to new nodes through the cluster plugin settings service. Exportable Git and LLM credentials MUST be delivered through the separate secret channel into each node's protected local store; no secret enters Raft, Git, logs, or configs. Settings, secrets, runtime, and verified repository readiness are required before a node reports ready.

#### Scenario: New PC inherits Hindsight configuration

- **WHEN** a new PC joins a configured cluster
- **THEN** it receives current Hindsight settings and exportable credentials without manual retyping

#### Scenario: Secret update propagates

- **WHEN** the owner updates Git or LLM credentials
- **THEN** trusted nodes receive the new revision and offline nodes catch up when they reconnect

#### Scenario: Revoked node and rotation

- **WHEN** a node is revoked
- **THEN** it receives no new secret revisions, and exported credentials must be rotated

#### Scenario: Non-exportable credential is refused

- **WHEN** a hardware-bound or non-exportable credential is proposed for cluster delivery
- **THEN** it remains local and the node is not ready through automatic provisioning

#### Scenario: Incomplete node is not ready

- **WHEN** a node lacks required settings, credentials, runtime, or repository state
- **THEN** it is not reported ready for memory ownership

### Requirement: Legacy data preservation and migration

Upgrade MUST preserve existing Hindsight data, machine-local configuration, and isolated legacy databases; a new runtime MUST use a separate instance directory and MUST NOT silently merge or delete legacy banks. Migration MUST be explicit, backed up before runtime changes, and documented, including stopping legacy logon start.

#### Scenario: Existing local data is preserved

- **WHEN** the plugin upgrades a PC with legacy Hindsight data
- **THEN** the old database and configuration remain untouched and readable for migration

#### Scenario: Legacy daemon is stopped safely

- **WHEN** migration replaces a legacy local daemon
- **THEN** the old daemon and its logon start are stopped only after a verified backup, and its data remains archived

#### Scenario: Independent PC memory is not auto-merged

- **WHEN** a second PC has its own legacy memory banks
- **THEN** they are not silently merged into the shared repository

#### Scenario: Explicit initialization

- **WHEN** the shared repository has no existing memory
- **THEN** first initialization is explicit and does not happen automatically on failover

### Requirement: Memory ownership and backup diagnostics

The plugin SHALL expose current ownership mode, writer identity, runtime and API versions, health state, last complete remote generation, local mirror state, unpushed changes, remote outage duration, and automatic merge outcome. These statuses and events MUST feed future Observability without sending notifications or performing escalation itself.

#### Scenario: Healthy status

- **WHEN** the writer is healthy and the remote is current
- **THEN** diagnostics report the writer, runtime version, last complete generation, and synchronized mirrors

#### Scenario: Remote outage status

- **WHEN** publication is failing
- **THEN** diagnostics report the last complete generation age, unpushed local work, and outage duration

#### Scenario: Conflict resolution status

- **WHEN** a divergent snapshot is resolved
- **THEN** diagnostics record winner, loser archive, and automatic merge outcome

#### Scenario: Escalation stays external

- **WHEN** a configured remote-outage escalation threshold is exceeded
- **THEN** the plugin exposes the state and event for Observability without sending its own notification
