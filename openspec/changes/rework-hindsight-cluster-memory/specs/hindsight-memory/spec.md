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

Before RC or stable publication, owner acceptance SHALL pass against the release candidate in an isolated Windows profile: standalone retain/recall, cluster failover and return, full remote backup and restore, and row disable. Alpha `X.Y.Z-alpha.N` builds MAY publish as interim prereleases for live testing with a recorded failed or blocked acceptance report, but MUST NOT claim a PR-ready PASS and MUST NOT close issues; RC and stable releases and final conformance require the passing acceptance report. Automated repository checks MUST NOT require a live Hindsight server, LLM key, or Git remote.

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

#### Scenario: Failed candidate blocks RC and stable publication

- **WHEN** the release-candidate acceptance fails
- **THEN** no RC or stable release tag is pushed and no new market version is published for an RC or stable candidate; only an alpha interim prerelease with the recorded failed or blocked report may remain published

#### Scenario: Live runtime and full archive round-trip

- **WHEN** the isolated Windows acceptance runs with the managed latest stable compatible Hindsight runtime and a real LLM key
- **THEN** a session retains memory, a stopped/restarted Harness reopens the durable standalone store and a fresh session recalls it, and the published full generation restores into an empty profile with data, bank configuration, history, pages, and attachment bytes verified, embeddings rebuild, unfinished operations are not replayed, and unique documents merge without a manual queue

#### Scenario: Missing live prerequisite blocks RC and stable release

- **WHEN** a real Hindsight server, LLM key, owner test remote, or required test PC is unavailable for acceptance
- **THEN** the acceptance task remains open or blocked with recorded evidence; no PR-ready PASS, RC or stable release tag, or final conformance PASS is claimed, while an alpha interim prerelease with the recorded blocked report may be published for live testing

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

Cluster writers SHALL launch Hindsight in a fresh isolated per-activation home/data directory. Standalone SHALL use one durable local store and reopen it after crash, Harness restart, or reboot without a Git remote. Every mode MUST bind loopback on a private port, disable idle timeout/upstream auto-update, require matching `/version` and healthy `/health` with connected database, and restart its own process with backoff; provider errors MUST NOT loop and foreign listeners MUST stay untouched.

#### Scenario: Cluster activation binds loopback and isolates data

- **WHEN** a cluster writer activates Hindsight
- **THEN** the process uses a new isolated instance directory and listens only on `127.0.0.1`

#### Scenario: Standalone memory survives restart and crash

- **WHEN** a standalone PC retains memory, its Harness or Hindsight process stops abruptly or is restarted, and the PC starts again without a Git remote
- **THEN** Hindsight reopens and verifies the same durable standalone store before opening the gateway, and a fresh session recalls the retained memory

#### Scenario: Standalone store is corrupt or unreadable

- **WHEN** the durable standalone store is corrupt, locked, or unreadable at startup
- **THEN** memory reports unavailable with cause and recovery guidance and does not silently create an empty replacement

#### Scenario: Cluster activation never opens standalone data

- **WHEN** a PC with an existing standalone store is configured as a cluster node
- **THEN** cluster activation uses only its isolated activation directory and remote generation, the standalone store is preserved untouched and never merged or opened, and no quorum loss opens it as fallback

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

When Remote Agents is absent, disabled, or unconfigured, memory MAY run standalone on that PC against its durable local store without requiring a Git remote. Once a cluster is configured, every PC MUST use shared cluster memory policy, MUST NOT create independent local memory on quorum loss, and MUST NOT open or merge the standalone store. Standalone MUST NOT be a fallback; a fresh configured cluster requires explicit owner-authorized first initialization.

#### Scenario: Fresh profile without Remote Agents

- **WHEN** the setup runs without a configured Remote Agents cluster
- **THEN** memory initializes the dedicated standalone store once and runs locally as a standalone writer

#### Scenario: Standalone without a backup remote

- **WHEN** memory runs standalone and no backup remote is configured
- **THEN** local Hindsight serves without waiting for Git pull or push

#### Scenario: Cluster is configured

- **WHEN** the PC joins or configures a Remote Agents cluster
- **THEN** memory switches to the cluster writer and gateway policy, leaves the standalone store preserved but detached, and never merges or automatically reopens it

#### Scenario: Standalone restart and fresh session recall

- **WHEN** a standalone writer stops and starts again without a Git remote
- **THEN** it reopens the same durable store, reports local memory ready only after verification, and a fresh session recalls previously retained information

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

Full backup SHALL include every transferable memory section with data, bank config, and history enabled: documents, facts, observations, entities, links, mental models, pages, directives, webhook definitions and delivery configuration, bank configuration, audit and LLM history, and attachment bytes. Embeddings and database IDs are rebuilt on import; unfinished operations are not resumed. No section may be silently dropped; webhook credential fields follow the protected-sidecar requirements.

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
- **THEN** its original status and safe redacted summary are retained in the plugin-owned operation-history artifact and durable local history store, Hindsight import receives no live queue row for it, and it is not resumed, executed, or allowed to schedule delivery automatically

#### Scenario: One bank export fails

- **WHEN** any bank cannot be exported completely
- **THEN** no complete generation is published in place of the previous valid one

### Requirement: Webhook secret extraction before publication

Before a transfer archive enters a generation, Git history, mirror, retained archive, log, or report, a fail-closed schema-aware sanitizer SHALL extract every webhook signing secret, target URL, and HTTP delivery config into the plugin-owned DSH credential sidecar keyed by opaque delivery refs. Git and snapshots and logs MUST retain only allowlisted non-sensitive webhook metadata; unknown webhook fields MUST block publication and secret values MUST NOT appear there.

#### Scenario: Complete webhook export is split before Git

- **WHEN** a bank contains an enabled webhook with a signing secret, HTTP headers/params, and a target URL
- **THEN** non-sensitive webhook metadata is preserved in the generation manifest, sensitive delivery configuration is stored only in the DSH credential sidecar under an opaque delivery reference, and the sanitized transfer archive contains no webhook rows

#### Scenario: Secret values are absent from shared and retained artifacts

- **WHEN** the sanitized generation is inspected across its archive, manifest, Git objects and history, mirror, retained quarantine archive, logs, snapshots, and reports
- **THEN** synthetic signing-secret, header, query-token, and URL-userinfo sentinel values are absent, and checksums and manifest validation cover only the sanitized archive

#### Scenario: Unknown webhook field fails closed

- **WHEN** a webhook record contains a field not classified by the sanitizer allowlist for the pinned Hindsight schema
- **THEN** publication is blocked, the previous valid generation remains, and diagnostics name only the field path and webhook reference, never a value

#### Scenario: Changed delivery configuration gets a new reference

- **WHEN** a webhook URL, secret, or HTTP delivery configuration changes
- **THEN** a new random delivery reference is stored, the new generation references it, and older referenced entries remain until no retained generation needs them

#### Scenario: Sidecar never enters shared state

- **WHEN** the protected sidecar record is compared with Git, Raft state, snapshots, join-admission files, logs, reports, archives, and UI payloads
- **THEN** the record is absent from all of them and reaches trusted nodes only through the authenticated encrypted secret channel

### Requirement: Redaction of webhook copies in operation history

Every transfer export SHALL recursively sanitize async-operation payloads, results, errors, and other JSON history for webhook credentials regardless of any current webhook row, including nested and JSON-encoded fields. Safe history MUST remain and unfinished operations MUST NOT resume. A local protected registry of current and retired webhook secret values MUST drive whole-archive sentinel checks, so export after delivery, rotation, or deletion succeeds with old and new secrets absent.

#### Scenario: Delivery payload after webhook rotation or deletion

- **WHEN** Hindsight stored a webhook delivery URL, secret, or HTTP config in an async-operation task payload and the webhook was then rotated or deleted before export
- **THEN** the full export still succeeds, operation rows remain as safe inert history, current webhook state is represented only by its manifest metadata/ref or absence, and both old and new secret values are absent from archive, manifest, Git, mirror, quarantine, logs, and reports

#### Scenario: Nested operation fields are sanitized recursively

- **WHEN** a webhook-delivery task payload, result, or error contains nested objects, arrays, or JSON-encoded copies of the URL, secret, headers, or parameters
- **THEN** those credential-bearing fields are removed or exact occurrences in safe text are replaced with an opaque marker while non-sensitive operation metadata is preserved

#### Scenario: Unknown or unclassifiable operation data fails closed

- **WHEN** a webhook-delivery operation contains an unknown task type, unclassified field, or binary hit that the sanitizer cannot classify safely
- **THEN** publication is blocked, the previous valid generation stays current, and diagnostics name only the record/path and opaque reference, never a secret

#### Scenario: Retired sentinels are still detected after rotation

- **WHEN** a webhook secret, URL, or header value was replaced or removed
- **THEN** its value stays only in the local protected redaction registry and still drives whole-archive checks, catching copies in other history/error fields while never entering UI, Raft, Git, delivery to other nodes, logs, or reports

#### Scenario: Restored operation history remains inert and secret-free

- **WHEN** a sanitized archive containing completed, pending, or processing webhook operation history is restored
- **THEN** finished rows remain Hindsight history, original pending/processing statuses and safe summaries are present in the plugin history store, Hindsight has no restored live queue row, old and new delivery credentials are absent, unfinished operations start no delivery attempt, and only current webhooks with a matching delivery sidecar may be registered

### Requirement: Inert operation history preservation

The plugin SHALL preserve every pending or processing operation that Hindsight import would omit in a non-secret plugin-owned `operation-history.json` generation artifact with original status, ids, timestamps, attempts, and safe summary. Restore SHALL load it atomically into a durable local history store, create no Hindsight queue row, worker task, retry, or delivery, and retain original statuses and summaries across process/Harness/PC restarts and repeated export/restore without duplicates.

#### Scenario: In-flight operations are split before import

- **WHEN** the export contains pending or processing webhook operations that Hindsight import would filter out
- **THEN** those rows are removed from the sanitized Hindsight archive, preserved with original status and safe redacted summary in the plugin operation-history artifact, and finished operations remain in Hindsight history

#### Scenario: Restore never enqueues converted history

- **WHEN** the sanitized generation is restored
- **THEN** the plugin history store contains the converted records with original statuses and summaries, Hindsight has no restored queue row for those operation ids, and no worker task, retry, or delivery is created

#### Scenario: Converted history survives process and PC restarts

- **WHEN** Harness, the plugin process, or the PC restarts after restoring in-flight history
- **THEN** the durable local history store returns the same original statuses and summaries and still starts no execution or delivery

#### Scenario: Repeated export and restore remain idempotent

- **WHEN** the restored profile is exported and imported again
- **THEN** converted history entries remain present with the same original statuses and summaries, are deduplicated by operation id instead of duplicated, and no restored live operation appears in Hindsight's queue

#### Scenario: Missing or corrupt history artifact blocks activation

- **WHEN** the operation-history artifact is missing, fails checksum, or cannot be loaded atomically
- **THEN** restore fails before memory opens, the previous valid generation remains the recovery source, and no partial history is written

#### Scenario: Finished operation history stays native

- **WHEN** completed, failed, or otherwise terminal webhook operations are exported and restored
- **THEN** their safe history remains in the Hindsight archive and restored history, payload credentials are stripped or redacted, and they are not duplicated into the converted in-flight store

### Requirement: Restore with protected webhook delivery

On restore, the plugin SHALL import the sanitized archive and reattach delivery fields only when a protected sidecar entry matches cluster, bank, webhook id and delivery reference. A match restores original config, events, and saved enabled state; a missing or mismatched entry SHALL register no live webhook, attempt no delivery, and leave it disabled with a missing-reference diagnostic. Core memory MAY open when required checks pass; later matching credentials or owner re-entry MAY enable it.

#### Scenario: Matching sidecar restores the webhook

- **WHEN** restore finds the protected sidecar entry matching the manifest webhook reference and ids
- **THEN** the plugin registers the webhook through Hindsight with the original URL, signing secret, HTTP config, event types, and saved enabled state, and logs no secret value

#### Scenario: Missing sidecar disables the webhook

- **WHEN** the matching sidecar entry is absent during restore
- **THEN** no live webhook is registered, no placeholder delivery is attempted, a missing-reference diagnostic is shown, and core memory may open when its required checks pass

#### Scenario: Mismatched or stale sidecar is refused

- **WHEN** a sidecar entry has a different cluster, bank, webhook id, or delivery reference
- **THEN** it is not attached to the restored webhook, no delivery is attempted, and the webhook stays disabled with diagnostics

#### Scenario: Later delivery or owner re-entry enables the saved webhook

- **WHEN** matching delivery configuration is later delivered over the secret channel or entered by the owner without rewriting memory
- **THEN** the plugin attaches it and applies the saved event types and enabled state, while a webhook saved as disabled stays disabled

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

Global Hindsight settings, remote, schedule, timeout, and provider/model SHALL be configured once per cluster and delivered to new nodes via cluster plugin settings. Exportable Git/LLM credentials and webhook sidecar entries MUST travel through the separate secret channel into each node's protected store; no secret enters Raft, Git, logs, or configs. When no delivered or dedicated Hindsight credential is available, a node MAY satisfy LLM readiness and runtime with the DEEPSEEK_API_KEY already configured in DSH Settings only when the effective `llm.provider` is exactly `deepseek` (case-insensitive), and Git readiness with a verified local Git helper/SSH, the GitHub CLI token for the matching GitHub host, or the OneDev CLI token from the plugin-owned DSH credentials record `dsh-studio-onedev-cli/access-token` when the remote origin matches the OneDev server URL saved in the profile's `cordis.patch.yml` row (the separate `tod-config` file is not consulted); such node-local sources are never replicated. Credential resolution MUST use one precedence shared by readiness and runtime: a delivered cluster secret, then the dedicated Hindsight credential, then the eligible node-local fallback. A present but unreadable credential fails closed instead of falling through, and a newly delivered secret revision overrides a node-local key at the next resolution. Required settings, credentials, runtime, and verified repository readiness gate readiness; missing webhook secrets only disable webhooks.

#### Scenario: New PC inherits Hindsight configuration

- **WHEN** a new PC joins a configured cluster
- **THEN** it receives current Hindsight settings, exportable LLM/Git credentials, and matching webhook delivery sidecar entries without manual retyping

#### Scenario: Existing node-local credentials are reused

- **WHEN** a node has no delivered or dedicated Hindsight LLM or Git credential, has the DSH DEEPSEEK_API_KEY configured, uses the `deepseek` provider, and the backup remote is reachable through a local Git helper/SSH, the matching GitHub CLI token, or the OneDev CLI token for the configured OneDev origin
- **THEN** readiness and runtime use those node-local credentials without asking the owner to retype them, they are not replicated through the secret channel, and a delivered cluster secret takes precedence at the next resolution

#### Scenario: Ineligible provider does not use the DSH DeepSeek key

- **WHEN** the effective LLM provider is not `deepseek` and no delivered or dedicated Hindsight LLM credential exists
- **THEN** the node does not use the DSH `DEEPSEEK_API_KEY` as an LLM fallback and reports LLM readiness missing with a cause

#### Scenario: Eligible provider keeps a dedicated credential

- **WHEN** the effective LLM provider is not `deepseek` but a delivered or dedicated Hindsight LLM credential exists and is readable
- **THEN** that credential remains configured for the provider; only the shared DSH DeepSeek fallback is withheld from non-DeepSeek providers

#### Scenario: Unreadable credential fails closed for its own field

- **WHEN** a selected LLM or Git credential source exists but cannot be read
- **THEN** the corresponding LLM or Git credential is reported missing with a cause and readiness does not fall through to the next source for that field; the other field's independently readable credential is evaluated normally

#### Scenario: Secret update propagates

- **WHEN** the owner updates Git/LLM credentials or a webhook delivery sidecar record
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

#### Scenario: Missing webhook delivery secret degrades only webhooks

- **WHEN** a node has required settings, LLM/Git credentials, runtime, and verified repository state but lacks a referenced webhook sidecar entry
- **THEN** it may be ready for memory ownership while the affected webhook stays disabled with a missing-reference diagnostic and makes no delivery attempt

### Requirement: Hindsight settings contract

Hindsight SHALL replicate non-secret settings in namespace `hindsight-memory` version 1: `remote.url`, `remote.branch`, `backup.scheduleMinutes` (`5|15|60`), `llm.provider`, `llm.model`, `failover.absenceTimeoutMs`, and `outage.escalationThresholdMs`. Owner-authorized changes MUST validate the complete object and create a new revision. Unknown fields, secrets, local paths, invalid URLs/branches, unsupported schedules, or non-positive timeouts MUST be rejected without changing effective settings.

#### Scenario: Valid Hindsight revision reaches new nodes

- **WHEN** the owner saves a valid Hindsight settings object
- **THEN** a new revision is recorded and later-joined nodes receive that same effective object

#### Scenario: Invalid settings are rejected atomically

- **WHEN** an update has an invalid remote URL, invalid branch, unsupported schedule, or non-positive timeout
- **THEN** no field of the effective settings changes and no new revision is recorded

#### Scenario: Credential-bearing remote URL is rejected without exposure

- **WHEN** a remote URL contains a password or other userinfo (except literal `ssh://git@`), query such as a token, or fragment
- **THEN** validation rejects it before any owner request or storage, and no credential part appears in owner confirmation, settings, Raft state, snapshots, or logs

#### Scenario: Secret field is submitted as setting

- **WHEN** an update includes an API key, Git token, or credential record in the Hindsight settings object
- **THEN** the update is rejected and the value is absent from cluster state and snapshots

#### Scenario: Machine-local values remain outside cluster state

- **WHEN** runtime paths, cluster activation home, durable standalone store, mirror path, or private port are reported for a node
- **THEN** they stay local and are not present in the replicated Hindsight settings object

#### Scenario: Stale revision does not overwrite newer settings

- **WHEN** a save carries an older settings revision
- **THEN** the write is rejected, newer settings are returned, and the local draft is retained for review

#### Scenario: Standalone keeps an equivalent local shape

- **WHEN** no Remote Agents cluster is configured
- **THEN** Hindsight may run standalone with machine-local non-secret settings and no Git remote or owner proof, and once a cluster is configured cluster policy applies with no standalone fallback

### Requirement: Hindsight Settings section states

The plugin SHALL register a DSH Settings section labeled “Hindsight memory” independently of Remote Agents. It MUST show loading, standalone, first-run, ready, remote-outage, restore-blocked, and read-only states from Host status and MUST NOT show Ready before the Host verifies readiness. Standalone MUST show local memory without requiring a Git remote; non-owners MUST see read-only settings with the reason.

#### Scenario: Section is available without Remote Agents

- **WHEN** the Hindsight plugin is enabled on a standalone PC
- **THEN** Settings shows Hindsight memory with local memory health and no Git-remote setup blocker

#### Scenario: Status is loading or unavailable

- **WHEN** Host status has not arrived or the status request fails
- **THEN** the page shows a checking or unavailable state with retry and never an optimistic Ready or write-enabled controls

#### Scenario: Configured cluster is not initialized

- **WHEN** the configured cluster has no published generation
- **THEN** the page shows Not set up with Set up cluster memory, Open credentials, how setup works, and that existing memory on other PCs is not merged automatically

#### Scenario: Ready page describes durability and ownership

- **WHEN** the Host reports a healthy writer and current remote generation
- **THEN** the page shows Ready, writer, last complete backup, mirror state, full backed-up contents, the two-voter failover note, and Back up now, Reconfigure, and Open credentials

#### Scenario: Non-owner sees read-only status

- **WHEN** a non-owner opens Hindsight memory for a configured cluster
- **THEN** status is visible, mutations and initialization are unavailable, and the page explains that the owner must change cluster settings

### Requirement: Three-step cluster memory wizard

For a configured cluster, setup and reconfiguration SHALL use a three-step Repository → Credentials → Initialize/Save wizard over a separate draft. First-run setup with no saved repository branch MUST prefill `main` while keeping the branch editable and validated. URL MUST be only `https://host[:port]/path`, `ssh://git@host[:port]/path`, or `git@host:path` without embedded credentials, query, or fragment; branch and schedule MUST validate. Errors MUST keep displayed input, Back and credential detours MUST retain the draft, Cancel MUST restore saved values, and Continue MUST require both credentials Configured.

#### Scenario: First-run branch defaults to main

- **WHEN** first-run setup opens without a saved repository branch
- **THEN** the Repository branch is prefilled with `main`, remains editable and validated like any other branch, and the owner can continue without retyping it

#### Scenario: Invalid repository values stay in step one

- **WHEN** the owner continues with an empty URL, `http://`, `file://`, embedded credentials, query/fragment, a local path, an empty or invalid Git branch, or an unsupported schedule
- **THEN** an inline error names the cause, the wizard stays on Repository, and the displayed value is retained rather than reverting to an older value

#### Scenario: Credential-bearing URL never creates owner confirmation

- **WHEN** the Repository URL contains a password, other forbidden userinfo, a query token, or a fragment
- **THEN** validation fails before any owner ceremony or save begins, and the credential-bearing value is absent from owner summaries, stored settings, Raft, and logs

#### Scenario: Back retains the draft while Cancel restores saved values

- **WHEN** the owner edits the schedule or branch during Reconfigure, advances, goes Back, and then selects Cancel
- **THEN** Back retains the edited draft, Cancel restores the last saved values unchanged, and reopening shows only those saved values

#### Scenario: Missing credentials block Continue

- **WHEN** either required credential is Not configured or unreadable
- **THEN** the Credentials step disables Continue, identifies what is missing, and keeps the repository details while the credential dialog is used

#### Scenario: Summary requires verified inputs

- **WHEN** both credentials are Configured and the repository values are valid
- **THEN** Continue opens the summary with repository, branch, schedule, full backup contents, and credential readiness, and Back returns without losing values

#### Scenario: Reconfigure keeps memory available

- **WHEN** the owner opens Reconfigure, reviews prefilled values, selects Save changes, and approves the owner confirmation
- **THEN** the Host verifies and commits the new revision while current memory stays available, and Cancel before saving returns to the unchanged status page

#### Scenario: Save failure preserves the draft

- **WHEN** verification or the settings write fails or conflicts after approval
- **THEN** the wizard remains open with the draft preserved, shows the cause and next action, requires a fresh owner confirmation for retry, and effective settings and memory remain unchanged

### Requirement: Owner confirmation for Hindsight mutations

Cluster settings save, explicit initialization, and credential writes MUST require a single-use owner-device proof from the Remote Agents owner-approval ceremony for the exact operation before any mutation. The UI MUST show the operation, waiting, system-browser handoff, Cancel, and denial/expiry recovery. After approval the UI MUST show a distinct approved/applying state, hide the two-minute request-expiry note and verification link, and explain that the first start can take several minutes while the runtime is prepared and backed-up memory is restored. Cancel, denial, expiry, mismatch, tamper, or replay MUST make no change, and every retry MUST start a fresh ceremony.

#### Scenario: Owner confirmation waits before any mutation

- **WHEN** the owner activates Initialize memory, Save changes, or credential Save/Replace in a configured cluster
- **THEN** the UI summarizes the exact target PC, settings revision or credential kind/mode, repository, branch and schedule, shows waiting, and performs no write or initialization before approval

#### Scenario: Owner approval applies the bound operation once

- **WHEN** the enrolled owner device approves the system-browser verification page
- **THEN** the Host verifies the single-use proof bound to action, target node, cluster, payload hash, revision or nonce and expiry, consumes it with the operation, then shows the normal busy and result states

#### Scenario: Approved operation shows applying progress

- **WHEN** the owner has approved and the bound operation is applying
- **THEN** the dialog shows an Approved badge, states that memory is starting, hides the request-expiry note and verification link, explains that first start can take several minutes while the runtime is prepared and backed-up memory is restored, and keeps Cancel disabled until Host verification completes or reports an error

#### Scenario: Cancel during waiting leaves everything unchanged

- **WHEN** the owner selects Cancel while owner confirmation is waiting
- **THEN** the pending ceremony is failed or cancelled, nothing is saved or initialized, the wizard summary or credential dialog returns, non-secret drafts remain, and a credential draft is cleared

#### Scenario: Owner denial leaves everything unchanged

- **WHEN** the owner denies the request on the verification page
- **THEN** the UI shows the denied state and that nothing was saved, no mutation occurs, the non-secret draft remains for retry, and a credential must be re-entered

#### Scenario: Owner request expiry requires a new ceremony

- **WHEN** the 120-second confirmation request expires without approval
- **THEN** the UI shows the expired state, no mutation occurs, no automatic retry starts, non-secret drafts remain, a credential must be re-entered, and Try again starts a fresh ceremony and proof

#### Scenario: Tampered, mismatched, or replayed proof is refused

- **WHEN** a proof has the wrong signature, action, target, cluster, payload hash, revision, nonce, or expiry, or its proof id was already consumed
- **THEN** the Host rejects it without mutation and a consumed proof can never authorize another operation

#### Scenario: Owner verification is unavailable

- **WHEN** no enrolled owner device exists on PC-1, the owner-verification service is unavailable, or the system browser cannot be opened
- **THEN** the UI names the cause and next action, starts no operation, and preserves the non-secret draft

#### Scenario: Credential secret stays out of owner confirmation

- **WHEN** owner confirmation is requested for a credential Save or Replace
- **THEN** the approval page, proof, logs, and cluster state contain the credential kind and mode but no secret value or secret-derived hash, and the value stays only in the masked input until the single-use approval allows its one-time Host write

#### Scenario: Non-owner and standalone authority boundaries

- **WHEN** a non-owner attempts a cluster mutation or a standalone owner edits local settings
- **THEN** the non-owner cannot start owner confirmation or mutate cluster state, while standalone local settings require no cluster owner ceremony

### Requirement: Explicit initialization from Settings

The Initialize memory action SHALL submit one explicit owner-authorized bootstrap request and show progress until Host verification completes. Memory MUST open only after the first complete generation is published and verified; failure MUST report cause and next action without opening an empty database. If the remote already has a valid generation, the action MUST restore it; no page load, retry, or automatic activation may initialize.

#### Scenario: Viewing the wizard does not initialize

- **WHEN** the owner opens first-run setup or reaches the summary without activating Initialize memory
- **THEN** no bootstrap request, instance, or generation is created

#### Scenario: Successful initialization shows verified result

- **WHEN** the owner approves Initialize memory on an empty reachable cluster repository
- **THEN** the button and wizard actions are busy and disabled, the first complete generation is published and verified, and only then does the page report Ready

#### Scenario: Initialization failure leaves memory closed

- **WHEN** initialization cannot reach or verify the remote, credentials, runtime, or first generation
- **THEN** the page reports the cause with a retry path, no empty database is opened, and the repository draft is retained

#### Scenario: Existing generation is restored

- **WHEN** the owner activates Initialize memory for a repository that already has a valid generation
- **THEN** Hindsight restores that generation after verification instead of creating empty memory

#### Scenario: Unauthorized initialization is refused

- **WHEN** initialization is requested from a non-owner or without owner authority
- **THEN** no instance or generation is started and the page states that owner authorization is required

### Requirement: Write-only credentials dialog

Open DSH Credentials SHALL report DeepSeek API key and Git access as Configured or Not configured with cause and no secret values. It MUST accept masked write-only entry/replacement in DSH Credentials, reject blank input inline, require owner approval for cluster writes, clear successful input, update status, and preserve the wizard draft. Store failure MUST keep the masked draft only in the open dialog and announce recovery; close MUST discard it.

#### Scenario: Configured credentials expose no values

- **WHEN** the owner opens the dialog with both credentials Configured
- **THEN** both rows show Configured with their source, Replace actions, and no secret value, and Replace opens an empty masked input with Cancel

#### Scenario: Missing credentials are enterable

- **WHEN** one or both credentials are Not configured or unreadable
- **THEN** each missing or unreadable row shows its cause and a masked write-only input with Save; any other readable row independently keeps its Configured status and source, and no secret value appears

#### Scenario: Blank credential submission is rejected inline

- **WHEN** Save is activated with an empty or whitespace-only credential
- **THEN** an inline error appears, focus stays with that field, no credential write occurs, and status is unchanged

#### Scenario: Successful save clears the secret input

- **WHEN** a non-empty credential is saved through the dialog and, in cluster mode, the owner approves the write
- **THEN** only Configured status remains, the input value is cleared and absent from DOM text, responses, logs, and backups, completion is announced, and closing returns to the same wizard step with repository values intact

#### Scenario: Credential store write fails

- **WHEN** the local credential store refuses or fails a write after owner approval
- **THEN** the proof is consumed, the stored credential and status stay unchanged, the cause and new-confirmation guidance are shown, the masked draft stays only in the open input, and closing discards it

#### Scenario: Git helper or SSH provides node-local access

- **WHEN** a verified Git credential helper or SSH setup grants remote access
- **THEN** Git access reports Configured for that node, is treated as non-exportable and local-only, and a new node needs its own helper or a delivered DSH-stored Git token before becoming ready

### Requirement: Status recovery actions and feedback

The page SHALL provide safe recovery actions: Check remote now and Back up locally now for backup outage; Retry restore and Review settings when restore is blocked. Each action MUST expose a busy state, prevent duplicate submission, announce success or failure, update only from Host verification, and MUST NOT open unverified or empty memory. Local backup during outage MUST queue publication rather than claim remote durability.

#### Scenario: Remote check recovers publication

- **WHEN** the owner selects Check remote now during a backup outage and the Host verifies the remote again
- **THEN** the action shows busy, duplicate actions are disabled, queued publication resumes, and success is announced before the page reports Ready

#### Scenario: Local backup does not claim remote durability

- **WHEN** the owner selects Back up locally now while the remote is unreachable
- **THEN** the Host queues a local generation, the page announces it will publish later, and the status remains Backup delayed with the last complete remote age

#### Scenario: Restore retry succeeds or remains blocked

- **WHEN** the owner selects Retry restore and verification succeeds
- **THEN** the page reports memory restored and Ready; if verification fails, it stays Restore blocked, preserves retry and Review settings, and opens no empty database

#### Scenario: Duplicate recovery action is ignored while busy

- **WHEN** a recovery action is already running
- **THEN** its controls are disabled and repeated activation cannot start a second operation

### Requirement: Settings accessibility and narrow layout

The Settings section and credential dialog MUST use labelled controls, keyboard operation, visible focus, modal dialog title and focus restoration, polite live announcements, and text alongside color for status. At narrow viewport widths forms MUST stack, wizard steps wrap, and actions and inputs MUST remain fully reachable without horizontal clipping. Reduced-motion preference MUST disable animation.

#### Scenario: Keyboard completes the credential handoff

- **WHEN** a keyboard user opens the credential dialog, edits a masked field, presses Enter to save, and closes the dialog
- **THEN** the operation succeeds with visible focus, completion is announced, and focus returns to the invoking control

#### Scenario: Validation error is announced and preserved

- **WHEN** a field validation or action failure occurs
- **THEN** inline text plus a live announcement states the cause and next action, and entered non-secret values remain

#### Scenario: Narrow layout keeps primary controls visible

- **WHEN** the Settings section, wizard, or credential dialog is shown at a narrow width
- **THEN** forms use one column, wizard steps wrap, and no primary action or credential input is clipped horizontally

#### Scenario: Status does not rely on color alone

- **WHEN** a state is Ready, Not configured, Backup delayed, or Restore blocked
- **THEN** its badge or icon uses text in addition to color

#### Scenario: Reduced motion is respected

- **WHEN** the user prefers reduced motion
- **THEN** spinners and transitions are suppressed without hiding status text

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
